import { db } from "../config/db.js";
import {
  fail, paginatedResponse, pagination, parseObjectId, serialize, sortOption,
} from "../lib/helpers.js";
import { escapeRegex, normalizeDate, validateRequestInput } from "../lib/validate.js";
import {
  CANCELLABLE_STATUSES, REQUEST_STATUSES, calculateEstimatedFee,
  canViewRequest, generateRequestNumber, round2,
} from "../lib/workflow.js";
import { notifyAdmins, safeNotify } from "../lib/notify.js";

export const findRequest = async (id) => {
  const objectId = parseObjectId(id);
  if (!objectId) return null;
  return db.collection("requests").findOne({ _id: objectId });
};

// POST /api/requests (customer only)
export const createRequest = async (req, res) => {
  const errors = validateRequestInput(req.body || {});
  if (errors.length) return fail(res, 400, errors[0]);
  const { items, pickupAddress, areaId, preferredDate, timeSlot, instructions } = req.body;

  const areaObjectId = parseObjectId(areaId);
  const area = areaObjectId
    ? await db.collection("areas").findOne({ _id: areaObjectId })
    : null;
  if (!area) return fail(res, 400, "Selected service area does not exist");
  if (!area.isActive) return fail(res, 400, "Selected service area is not active");

  const snapshotItems = [];
  for (const item of items) {
    const categoryId = parseObjectId(item.categoryId);
    const category = categoryId
      ? await db.collection("categories").findOne({ _id: categoryId })
      : null;
    if (!category) return fail(res, 400, "One of the selected categories does not exist");
    if (!category.isActive)
      return fail(res, 400, `Category "${category.name}" is not active`);
    snapshotItems.push({
      categoryId: String(category._id),
      categoryName: category.name,
      // Category snapshot image; the customer's own waste photo (if
      // any) is kept separately in `image`.
      categoryImage: category.image,
      image: item.image ? item.image.trim() : category.image,
      pricePerKg: Number(category.pricePerKg),
      estimatedKg: round2(item.estimatedKg),
      description: item.description?.trim() || "",
      actualKg: null,
      recyclableKg: null,
      nonRecyclableKg: null,
      processingStatus: "PENDING",
    });
  }

  const now = new Date();
  const base = {
    customerId: req.user.id,
    customerEmail: req.user.email,
    customerName: req.user.name,
    customerPhone: req.user.phone || null,
    items: snapshotItems,
    pickupAddress: pickupAddress.trim(),
    areaId: String(area._id),
    areaName: area.name,
    city: area.city,
    preferredDate: normalizeDate(preferredDate),
    timeSlot: timeSlot.trim(),
    instructions: instructions?.trim() || "",
    estimatedFee: calculateEstimatedFee(snapshotItems),
    totalEstimatedKg: round2(snapshotItems.reduce((s, i) => s + i.estimatedKg, 0)),
    finalFee: null,
    totalActualKg: null,
    status: "REQUESTED",
    paymentStatus: "UNPAID",
    operatorId: null,
    operatorName: null,
    operatorEmail: null,
    operatorPhone: null,
    scheduledDate: null,
    scheduledTimeSlot: null,
    collectedAt: null,
    collectionNotes: "",
    proofImage: null,
    recyclingCenterId: null,
    recyclingCenterName: null,
    processingNotes: "",
    rejectionReason: null,
    statusHistory: [{ status: "REQUESTED", at: now, note: "Request submitted" }],
    createdAt: now,
    updatedAt: now,
  };

  // Unique index on requestNumber; retry on the rare collision.
  let inserted = null;
  for (let attempt = 0; attempt < 5 && !inserted; attempt++) {
    try {
      const doc = { ...base, requestNumber: generateRequestNumber(now) };
      const result = await db.collection("requests").insertOne(doc);
      inserted = { ...doc, _id: result.insertedId };
    } catch (error) {
      if (error?.code !== 11000) throw error;
    }
  }
  if (!inserted) return fail(res, 500, "Could not generate a unique request number");

  await safeNotify(() =>
    notifyAdmins({
      title: "New collection request",
      message: `${req.user.name} submitted request ${inserted.requestNumber} from ${area.name}.`,
      type: "NEW_REQUEST",
      requestId: inserted._id,
    })
  );

  res.status(201).json({
    success: true,
    message: "Collection request submitted successfully",
    data: serialize(inserted),
  });
};

// Shared list builder for customer/operator/admin request lists.
export const listRequests = async (req, res, baseFilter, { searchFields = ["requestNumber"] } = {}) => {
  const filter = { ...baseFilter };
  const { search, status, paymentStatus } = req.query;
  if (status && REQUEST_STATUSES.includes(String(status).toUpperCase())) {
    filter.status = String(status).toUpperCase();
  } else if (status && status !== "all") {
    return fail(res, 400, `Status must be one of: ${REQUEST_STATUSES.join(", ")}`);
  }
  if (paymentStatus && paymentStatus !== "all") {
    filter.paymentStatus = String(paymentStatus).toUpperCase();
  }
  if (search) {
    const regex = { $regex: escapeRegex(search), $options: "i" };
    filter.$or = searchFields.map((field) => ({ [field]: regex }));
  }
  const { page, limit, skip } = pagination(req.query);
  const [data, total] = await Promise.all([
    db.collection("requests").find(filter).sort(sortOption(req.query)).skip(skip).limit(limit).toArray(),
    db.collection("requests").countDocuments(filter),
  ]);
  paginatedResponse(res, { data: data.map(serialize), total, page, limit });
};

// GET /api/requests/my (customer)
export const getMyRequests = (req, res) =>
  listRequests(req, res, { customerId: req.user.id });

// GET /api/requests/:id (owner customer OR assigned operator OR admin)
export const getRequestById = async (req, res) => {
  const request = await findRequest(req.params.id);
  if (!request) return fail(res, 404, "Request not found");
  if (!canViewRequest(req.user, request)) {
    return fail(res, 403, "Forbidden: you do not have permission to view this request");
  }
  res.json({ success: true, data: serialize(request) });
};

// PATCH /api/requests/:id/cancel (customer, own, before collection)
export const cancelRequest = async (req, res) => {
  const request = await findRequest(req.params.id);
  if (!request) return fail(res, 404, "Request not found");
  if (String(request.customerId) !== req.user.id) {
    return fail(res, 403, "Forbidden: you can only cancel your own requests");
  }
  if (!CANCELLABLE_STATUSES.includes(request.status)) {
    return fail(
      res, 400,
      `A request in ${request.status} status cannot be cancelled. Cancellation is only possible before collection.`
    );
  }
  const now = new Date();
  const updated = await db.collection("requests").findOneAndUpdate(
    { _id: request._id, status: request.status },
    {
      $set: { status: "CANCELLED", updatedAt: now },
      $push: { statusHistory: { status: "CANCELLED", at: now, note: "Cancelled by customer" } },
    },
    { returnDocument: "after" }
  );
  if (!updated) return fail(res, 409, "Request status changed; please refresh and try again");
  res.json({ success: true, message: "Request cancelled", data: serialize(updated) });
};

// GET /api/payments/my (customer)
export const getMyPayments = async (req, res) => {
  const { page, limit, skip } = pagination(req.query);
  const filter = { customerId: req.user.id };
  const [data, total] = await Promise.all([
    db.collection("transactions").find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    db.collection("transactions").countDocuments(filter),
  ]);
  paginatedResponse(res, { data: data.map(serialize), total, page, limit });
};
