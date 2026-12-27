import { db } from "../config/db.js";
import {
  fail, firstFrontendOrigin, parseObjectId, serialize, serverOrigin,
} from "../lib/helpers.js";
import { decidePaymentOutcome, generateTranId } from "../lib/workflow.js";
import {
  createSslSession, isSslConfigured, validateByTranId, validateByValId,
} from "../lib/sslcommerz.js";
import { notifyAdmins, notifyUser, safeNotify } from "../lib/notify.js";
import { findRequest } from "./requestController.js";

const notConfigured = (res) =>
  fail(res, 503, "Online payment is not configured on the server yet. Please contact support.");

// Marks a verified transaction + request as PAID. Idempotent: a
// transaction already SUCCESS, or a request already PAID/COMPLETED,
// is returned unchanged and never processed twice.
const markPaid = async (transaction, validation) => {
  const fresh = await db.collection("transactions").findOne({ _id: transaction._id });
  if (!fresh || fresh.status === "SUCCESS") return { already: true, transaction: fresh };

  const existingSuccess = await db.collection("transactions").findOne({
    requestId: fresh.requestId,
    status: "SUCCESS",
  });
  if (existingSuccess) return { already: true, transaction: existingSuccess };

  const now = new Date();
  const updatedTx = await db.collection("transactions").findOneAndUpdate(
    { _id: fresh._id, status: { $ne: "SUCCESS" } },
    {
      $set: {
        status: "SUCCESS",
        method: validation?.card_type || validation?.card_brand || "SSLCommerz",
        valId: validation?.val_id || fresh.valId || null,
        bankTranId: validation?.bank_tran_id || null,
        gatewayResponse: {
          status: validation?.status,
          tran_id: validation?.tran_id,
          amount: validation?.amount,
          card_type: validation?.card_type,
          bank_tran_id: validation?.bank_tran_id,
        },
        paidAt: now,
        updatedAt: now,
      },
    },
    { returnDocument: "after" }
  );
  if (!updatedTx) return { already: true, transaction: fresh };

  const request = await db.collection("requests").findOneAndUpdate(
    { _id: parseObjectId(fresh.requestId), status: "AWAITING_PAYMENT" },
    {
      $set: { status: "PAID", paymentStatus: "PAID", paidAt: now, updatedAt: now },
      $push: { statusHistory: { status: "PAID", at: now, note: `Paid ৳${fresh.amount} via SSLCommerz (${fresh.tranId})` } },
    },
    { returnDocument: "after" }
  );

  await safeNotify(async () => {
    const reqDoc = request || (await findRequest(fresh.requestId));
    await notifyUser(fresh.customerId, {
      title: "Payment completed",
      message: `Your payment of ৳${fresh.amount} for request ${fresh.requestNumber || reqDoc?.requestNumber || ""} was successful.`,
      type: "PAYMENT",
      requestId: fresh.requestId,
    });
    if (reqDoc?.operatorId) {
      await notifyUser(reqDoc.operatorId, {
        title: "Payment received",
        message: `Request ${reqDoc.requestNumber} is paid and ready for recycling.`,
        type: "PAYMENT",
        requestId: fresh.requestId,
      });
    }
    await notifyAdmins({
      title: "Payment received",
      message: `৳${fresh.amount} received for request ${fresh.requestNumber || reqDoc?.requestNumber || ""}.`,
      type: "PAYMENT",
      requestId: fresh.requestId,
    });
  });

  return { already: false, transaction: updatedTx };
};

// Failed/cancelled: transaction FAILED/CANCELLED, request stays
// AWAITING_PAYMENT so the customer can retry. Never touches SUCCESS.
const markFailed = async (transaction, status) => {
  if (!transaction || transaction.status === "SUCCESS") return transaction;
  const now = new Date();
  const updated = await db.collection("transactions").findOneAndUpdate(
    { _id: transaction._id, status: { $ne: "SUCCESS" } },
    { $set: { status, updatedAt: now } },
    { returnDocument: "after" }
  );
  await db.collection("requests").updateOne(
    { _id: parseObjectId(transaction.requestId), status: "AWAITING_PAYMENT" },
    { $set: { paymentStatus: "FAILED", updatedAt: now } }
  );
  return updated;
};

// Verifies a transaction with the gateway server-side, then applies
// the pure idempotency decision. `validation` may be pre-fetched.
const verifyAndApply = async (transaction, validation) => {
  if (transaction.status === "SUCCESS") return { outcome: "already-success", transaction };
  const decision = decidePaymentOutcome({
    transactionStatus: transaction.status,
    gatewayStatus: validation?.status,
    gatewayTranId: validation?.tran_id,
    expectedTranId: transaction.tranId,
    gatewayAmount: validation?.amount,
    expectedAmount: transaction.amount,
  });
  if (decision.action === "mark-paid") {
    const { transaction: tx } = await markPaid(transaction, validation);
    return { outcome: "paid", transaction: tx };
  }
  if (decision.action === "already-success") {
    return { outcome: "already-success", transaction };
  }
  return { outcome: "not-valid", reason: decision.reason, transaction };
};

// POST /api/payments/initiate (customer, own, AWAITING_PAYMENT)
export const initiatePayment = async (req, res) => {
  if (!isSslConfigured()) return notConfigured(res);
  const { requestId } = req.body || {};
  if (!requestId) return fail(res, 400, "requestId is required");
  const request = await findRequest(requestId);
  if (!request) return fail(res, 404, "Request not found");
  if (String(request.customerId) !== req.user.id) {
    return fail(res, 403, "Forbidden: you can only pay for your own requests");
  }
  if (request.status !== "AWAITING_PAYMENT") {
    return fail(res, 400, `Payment is only possible when the request is AWAITING_PAYMENT (current: ${request.status})`);
  }
  if (!request.finalFee || request.finalFee <= 0) {
    return fail(res, 400, "Final fee has not been calculated for this request yet");
  }
  const existingSuccess = await db.collection("transactions").findOne({
    requestId: String(request._id),
    status: "SUCCESS",
  });
  if (existingSuccess) return fail(res, 409, "This request has already been paid");

  const now = new Date();
  const tranId = generateTranId(now);
  const transaction = {
    requestId: String(request._id),
    requestNumber: request.requestNumber,
    customerId: req.user.id,
    customerEmail: req.user.email,
    customerName: req.user.name,
    amount: request.finalFee,
    currency: "BDT",
    tranId,
    status: "PENDING",
    method: null,
    valId: null,
    createdAt: now,
    updatedAt: now,
  };
  const inserted = await db.collection("transactions").insertOne(transaction);
  await db.collection("requests").updateOne(
    { _id: request._id },
    { $set: { paymentStatus: "PENDING", updatedAt: now } }
  );

  const frontend = firstFrontendOrigin();
  const server = serverOrigin();
  try {
    const session = await createSslSession({
      total_amount: String(request.finalFee),
      currency: "BDT",
      tran_id: tranId,
      // Browser returns to the client; IPN + verify endpoint do the
      // server-side confirmation. The success page alone never marks
      // anything paid.
      success_url: `${frontend}/payment/success?tranId=${tranId}`,
      fail_url: `${frontend}/payment/fail?tranId=${tranId}`,
      cancel_url: `${frontend}/payment/cancel?tranId=${tranId}`,
      ipn_url: `${server}/api/payments/ipn`,
      cus_name: req.user.name || "EcoCollect Customer",
      cus_email: req.user.email,
      cus_add1: request.pickupAddress || "Dhaka",
      cus_city: request.city || "Dhaka",
      cus_country: "Bangladesh",
      cus_phone: req.user.phone || request.customerPhone || "01700000000",
      shipping_method: "NO",
      product_name: `Waste collection ${request.requestNumber}`,
      product_category: "Waste Collection",
      product_profile: "general",
      value_a: String(request._id),
    });
    res.json({
      success: true,
      gatewayUrl: session.GatewayPageURL,
      tranId,
      data: { gatewayUrl: session.GatewayPageURL, tranId, transactionId: String(inserted.insertedId) },
    });
  } catch (error) {
    await db.collection("transactions").updateOne(
      { _id: inserted.insertedId },
      { $set: { status: "FAILED", updatedAt: new Date() } }
    );
    await db.collection("requests").updateOne(
      { _id: request._id, status: "AWAITING_PAYMENT" },
      { $set: { paymentStatus: "FAILED", updatedAt: new Date() } }
    );
    return fail(res, 502, `Payment gateway error: ${error.message}. Please try again.`);
  }
};

// SSLCommerz POST callbacks. Success/fail/cancel normally land on the
// client pages (see initiate), but these endpoints handle the same
// callbacks server-side if the gateway is pointed here, verifying
// with the validation API before anything becomes PAID, then
// redirecting the browser to the client result page.
const callbackHandler = (kind) => async (req, res) => {
  const frontend = firstFrontendOrigin();
  const body = { ...(req.query || {}), ...(req.body || {}) };
  const tranId = body.tran_id || body.tranId;
  const redirect = (page) =>
    res.redirect(303, `${frontend}/payment/${page}${tranId ? `?tranId=${encodeURIComponent(tranId)}` : ""}`);

  if (!tranId) return redirect(kind === "success" ? "fail" : kind);
  const transaction = await db.collection("transactions").findOne({ tranId });
  if (!transaction) return redirect("fail");
  if (transaction.status === "SUCCESS") return redirect("success");

  if (kind === "success") {
    if (!isSslConfigured() || !body.val_id) return redirect("fail");
    const validation = await validateByValId(body.val_id).catch(() => null);
    const { outcome } = await verifyAndApply(transaction, validation);
    return redirect(outcome === "paid" || outcome === "already-success" ? "success" : "fail");
  }
  await markFailed(transaction, kind === "cancel" ? "CANCELLED" : "FAILED");
  return redirect(kind);
};

export const paymentSuccessCallback = callbackHandler("success");
export const paymentFailCallback = callbackHandler("fail");
export const paymentCancelCallback = callbackHandler("cancel");

// POST /api/payments/ipn — gateway server-to-server notification.
export const paymentIpn = async (req, res) => {
  const body = { ...(req.query || {}), ...(req.body || {}) };
  const tranId = body.tran_id || body.tranId;
  if (!tranId) return res.status(400).json({ success: false, message: "tran_id is required" });
  const transaction = await db.collection("transactions").findOne({ tranId });
  if (!transaction) return res.status(404).json({ success: false, message: "Transaction not found" });
  if (transaction.status === "SUCCESS") {
    return res.json({ success: true, message: "Already processed" });
  }
  const gatewayStatus = String(body.status || "").toUpperCase();
  if (gatewayStatus === "FAILED" || gatewayStatus === "CANCELLED") {
    await markFailed(transaction, gatewayStatus);
    return res.json({ success: true, message: "Failure recorded" });
  }
  if (!isSslConfigured()) return notConfigured(res);
  const validation = body.val_id
    ? await validateByValId(body.val_id).catch(() => null)
    : await validateByTranId(tranId).catch(() => null);
  const { outcome, reason } = await verifyAndApply(transaction, validation);
  if (outcome === "paid" || outcome === "already-success") {
    return res.json({ success: true, message: "Payment verified" });
  }
  return res.json({ success: false, message: `Payment not verified: ${reason || "unknown"}` });
};

// GET /api/payments/verify/:tranId (customer, own) — re-validates
// with the gateway when still PENDING. This is what the client
// success page calls; it never trusts the redirect alone.
export const verifyPayment = async (req, res) => {
  const transaction = await db.collection("transactions").findOne({ tranId: req.params.tranId });
  if (!transaction) return fail(res, 404, "Transaction not found");
  if (String(transaction.customerId) !== req.user.id && req.user.role !== "admin") {
    return fail(res, 403, "Forbidden: this transaction does not belong to you");
  }
  let current = transaction;
  if (current.status === "PENDING") {
    if (!isSslConfigured()) return notConfigured(res);
    const validation = current.valId
      ? await validateByValId(current.valId).catch(() => null)
      : await validateByTranId(current.tranId).catch(() => null);
    const gatewayStatus = String(validation?.status || "").toUpperCase();
    if (gatewayStatus === "FAILED" || gatewayStatus === "CANCELLED") {
      current = (await markFailed(current, gatewayStatus)) || current;
    } else {
      const { transaction: tx } = await verifyAndApply(current, validation);
      current = tx || current;
    }
  }
  const request = await findRequest(current.requestId);
  res.json({
    success: true,
    data: {
      transaction: serialize(current),
      request: request ? serialize(request) : null,
      paid: current.status === "SUCCESS",
    },
  });
};
