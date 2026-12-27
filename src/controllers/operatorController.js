import { db } from "../config/db.js";
import { fail, parseObjectId, serialize } from "../lib/helpers.js";
import { isValidUrl, normalizeDate, positiveNumber } from "../lib/validate.js";
import {
  allItemsProcessed, calculateFinalFee, round2, validateRecyclingSplit,
} from "../lib/workflow.js";
import { notifyUser, safeNotify } from "../lib/notify.js";
import { findRequest, listRequests } from "./requestController.js";

// Loads a request and enforces operator ownership.
const assignedRequest = async (req, res) => {
  const request = await findRequest(req.params.id);
  if (!request) {
    fail(res, 404, "Request not found");
    return null;
  }
  if (String(request.operatorId) !== req.user.id) {
    fail(res, 403, "Forbidden: this request is not assigned to you");
    return null;
  }
  return request;
};

// GET /api/operator/requests (assigned only)
export const getOperatorRequests = (req, res) =>
  listRequests(req, res, { operatorId: req.user.id },
    { searchFields: ["requestNumber", "customerName"] });

// GET /api/operator/recycling (PAID requests assigned to operator)
export const getOperatorRecycling = (req, res) =>
  listRequests({ ...req, query: { ...req.query, status: "PAID" } }, res,
    { operatorId: req.user.id }, { searchFields: ["requestNumber", "customerName"] });

// PATCH /api/operator/requests/:id/schedule  APPROVED -> SCHEDULED
export const scheduleRequest = async (req, res) => {
  const request = await assignedRequest(req, res);
  if (!request) return;
  const { scheduledDate, timeSlot } = req.body || {};
  const date = normalizeDate(scheduledDate);
  if (!date) return fail(res, 400, "Scheduled date must be a valid date (YYYY-MM-DD)");
  if (typeof timeSlot !== "string" || !timeSlot.trim())
    return fail(res, 400, "Time slot is required");
  if (request.status !== "APPROVED") {
    return fail(res, 400, `Only an APPROVED request can be scheduled (current: ${request.status})`);
  }
  const now = new Date();
  const updated = await db.collection("requests").findOneAndUpdate(
    { _id: request._id, status: "APPROVED" },
    {
      $set: {
        status: "SCHEDULED",
        scheduledDate: date,
        scheduledTimeSlot: timeSlot.trim(),
        updatedAt: now,
      },
      $push: { statusHistory: { status: "SCHEDULED", at: now, note: `Pickup scheduled for ${date} ${timeSlot.trim()}` } },
    },
    { returnDocument: "after" }
  );
  if (!updated) return fail(res, 409, "Request status changed; please refresh");
  await safeNotify(() =>
    notifyUser(request.customerId, {
      title: "Pickup scheduled",
      message: `Your pickup for request ${request.requestNumber} is scheduled on ${date} (${timeSlot.trim()}).`,
      type: "SCHEDULED",
      requestId: request._id,
    })
  );
  res.json({ success: true, message: "Pickup scheduled", data: serialize(updated) });
};

// PATCH /api/operator/requests/:id/collect
// SCHEDULED -> COLLECTED -> AWAITING_PAYMENT (backend final fee)
export const collectRequest = async (req, res) => {
  const request = await assignedRequest(req, res);
  if (!request) return;
  const { items, proofImage, collectionNotes } = req.body || {};
  if (!Array.isArray(items) || items.length === 0)
    return fail(res, 400, "Actual weight for each category is required");
  if (proofImage && !isValidUrl(proofImage))
    return fail(res, 400, "Proof image must be a valid URL");
  if (request.status !== "SCHEDULED") {
    return fail(res, 400, `Only a SCHEDULED request can be collected (current: ${request.status})`);
  }
  const actualByCategory = new Map();
  for (const item of items) {
    if (!item?.categoryId) return fail(res, 400, "Each item needs a categoryId");
    if (!positiveNumber(item.actualKg))
      return fail(res, 400, "Actual weight must be greater than 0 kg for every category");
    actualByCategory.set(String(item.categoryId), round2(item.actualKg));
  }
  const updatedItems = [];
  for (const item of request.items) {
    if (!actualByCategory.has(String(item.categoryId))) {
      return fail(res, 400, `Actual weight is missing for ${item.categoryName}`);
    }
    updatedItems.push({ ...item, actualKg: actualByCategory.get(String(item.categoryId)) });
  }
  // Final fee is calculated on the backend from actual weights and the
  // price snapshot saved at request creation — never from client input.
  const finalFee = calculateFinalFee(updatedItems);
  const totalActualKg = round2(updatedItems.reduce((s, i) => s + i.actualKg, 0));
  const now = new Date();
  const updated = await db.collection("requests").findOneAndUpdate(
    { _id: request._id, status: "SCHEDULED" },
    {
      $set: {
        items: updatedItems,
        status: "AWAITING_PAYMENT",
        finalFee,
        totalActualKg,
        collectedAt: now,
        proofImage: proofImage || null,
        collectionNotes: collectionNotes?.trim() || "",
        updatedAt: now,
      },
      $push: {
        statusHistory: {
          $each: [
            { status: "COLLECTED", at: now, note: `Collected ${totalActualKg} kg` },
            { status: "AWAITING_PAYMENT", at: now, note: `Final fee ৳${finalFee}` },
          ],
        },
      },
    },
    { returnDocument: "after" }
  );
  if (!updated) return fail(res, 409, "Request status changed; please refresh");
  await safeNotify(() =>
    notifyUser(request.customerId, {
      title: "Waste collected — payment due",
      message: `We collected ${totalActualKg} kg for request ${request.requestNumber}. Your final fee is ৳${finalFee}. Please pay online to complete.`,
      type: "COLLECTED",
      requestId: request._id,
    })
  );
  res.json({
    success: true,
    message: "Collection recorded. Final fee calculated and payment is now due.",
    data: serialize(updated),
  });
};

// PATCH /api/operator/requests/:id/recycling (PAID only)
export const recordRecycling = async (req, res) => {
  const request = await assignedRequest(req, res);
  if (!request) return;
  const { items, recyclingCenterId, processingNotes } = req.body || {};
  if (!Array.isArray(items) || items.length === 0)
    return fail(res, 400, "Recycling weights for each category are required");
  if (request.status !== "PAID") {
    return fail(res, 400, `Recycling can only be recorded after payment (current: ${request.status})`);
  }
  let center = null;
  if (recyclingCenterId) {
    const centerId = parseObjectId(recyclingCenterId);
    center = centerId
      ? await db.collection("recyclingCenters").findOne({ _id: centerId })
      : null;
    if (!center) return fail(res, 400, "Selected recycling center does not exist");
    if (!center.isActive) return fail(res, 400, "Selected recycling center is not active");
  }
  const splitByCategory = new Map();
  for (const item of items) {
    if (!item?.categoryId) return fail(res, 400, "Each item needs a categoryId");
    splitByCategory.set(String(item.categoryId), item);
  }
  const updatedItems = [];
  for (const item of request.items) {
    const split = splitByCategory.get(String(item.categoryId));
    if (!split) {
      // Allow partial processing: untouched items stay as they are.
      updatedItems.push(item);
      continue;
    }
    const error = validateRecyclingSplit(item.actualKg, split.recyclableKg, split.nonRecyclableKg);
    if (error) return fail(res, 400, `${item.categoryName}: ${error}`);
    updatedItems.push({
      ...item,
      recyclableKg: round2(split.recyclableKg),
      nonRecyclableKg: round2(split.nonRecyclableKg),
      processingStatus: "PROCESSED",
    });
  }
  const now = new Date();
  const update = {
    items: updatedItems,
    processingNotes: processingNotes?.trim() ?? request.processingNotes ?? "",
    updatedAt: now,
  };
  if (center) {
    update.recyclingCenterId = String(center._id);
    update.recyclingCenterName = center.name;
  }
  const updated = await db.collection("requests").findOneAndUpdate(
    { _id: request._id, status: "PAID" },
    { $set: update },
    { returnDocument: "after" }
  );
  if (!updated) return fail(res, 409, "Request status changed; please refresh");
  res.json({
    success: true,
    message: allItemsProcessed(updatedItems)
      ? "Recycling recorded for all categories. You can now complete the request."
      : "Recycling recorded",
    data: serialize(updated),
  });
};

// PATCH /api/operator/requests/:id/complete  PAID -> COMPLETED
export const completeRequest = async (req, res) => {
  const request = await assignedRequest(req, res);
  if (!request) return;
  if (request.status !== "PAID") {
    return fail(res, 400, `Only a PAID request can be completed (current: ${request.status})`);
  }
  if (!allItemsProcessed(request.items)) {
    return fail(res, 400, "All waste categories must be processed before completing the request");
  }
  const now = new Date();
  const updated = await db.collection("requests").findOneAndUpdate(
    { _id: request._id, status: "PAID" },
    {
      $set: { status: "COMPLETED", completedAt: now, updatedAt: now },
      $push: { statusHistory: { status: "COMPLETED", at: now, note: "Recycling completed" } },
    },
    { returnDocument: "after" }
  );
  if (!updated) return fail(res, 409, "Request status changed; please refresh");
  await safeNotify(() =>
    notifyUser(request.customerId, {
      title: "Recycling completed",
      message: `Your waste from request ${request.requestNumber} has been sorted and recycled. Thank you for keeping Dhaka clean!`,
      type: "COMPLETED",
      requestId: request._id,
    })
  );
  res.json({ success: true, message: "Request completed", data: serialize(updated) });
};
