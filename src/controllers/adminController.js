import { db } from "../config/db.js";
import { auth } from "../config/auth.js";
import {
  activeFilter, activeFlag, fail, paginatedResponse, pagination,
  parseObjectId, serialize, serializeMany, serializeUser, sortOption,
} from "../lib/helpers.js";
import {
  escapeRegex, validateAreaInput, validateCategoryInput,
  validateCenterInput, validateOperatorInput,
} from "../lib/validate.js";
import {
  REASSIGNABLE_STATUSES, REJECTABLE_STATUSES, round2,
} from "../lib/workflow.js";
import { notifyUser, notifyUsers, safeNotify } from "../lib/notify.js";
import { findRequest, listRequests } from "./requestController.js";

// ---------- Generic CRUD for categories / areas / recycling centers ----------
const crud = ({ collection, label, validate, build, usedCheck }) => ({
  list: async (req, res) => {
    const filter = { ...activeFilter(req.query) };
    if (req.query.search) {
      filter.$or = [
        { name: { $regex: escapeRegex(req.query.search), $options: "i" } },
        { description: { $regex: escapeRegex(req.query.search), $options: "i" } },
      ];
    }
    const { page, limit, skip } = pagination(req.query);
    const [data, total] = await Promise.all([
      db.collection(collection).find(filter).sort(sortOption(req.query)).skip(skip).limit(limit).toArray(),
      db.collection(collection).countDocuments(filter),
    ]);
    paginatedResponse(res, { data: serializeMany(data), total, page, limit });
  },
  create: async (req, res) => {
    const errors = validate(req.body || {});
    if (errors.length) return fail(res, 400, errors[0]);
    const now = new Date();
    const doc = { ...build(req.body), createdAt: now, updatedAt: now };
    const result = await db.collection(collection).insertOne(doc);
    res.status(201).json({ success: true, message: `${label} created`, data: serialize({ ...doc, _id: result.insertedId }) });
  },
  getById: async (req, res) => {
    const id = parseObjectId(req.params.id);
    const doc = id ? await db.collection(collection).findOne({ _id: id }) : null;
    if (!doc) return fail(res, 404, `${label} not found`);
    res.json({ success: true, data: serialize(doc) });
  },
  update: async (req, res) => {
    const id = parseObjectId(req.params.id);
    if (!id) return fail(res, 404, `${label} not found`);
    const errors = validate(req.body || {}, { partial: true });
    if (errors.length) return fail(res, 400, errors[0]);
    const existing = await db.collection(collection).findOne({ _id: id });
    if (!existing) return fail(res, 404, `${label} not found`);
    const update = { ...build({ ...existing, ...req.body }), updatedAt: new Date() };
    const updated = await db.collection(collection).findOneAndUpdate(
      { _id: id }, { $set: update }, { returnDocument: "after" }
    );
    res.json({ success: true, message: `${label} updated`, data: serialize(updated) });
  },
  remove: async (req, res) => {
    const id = parseObjectId(req.params.id);
    if (!id) return fail(res, 404, `${label} not found`);
    const existing = await db.collection(collection).findOne({ _id: id });
    if (!existing) return fail(res, 404, `${label} not found`);
    if (await usedCheck(String(id))) {
      return fail(res, 409,
        `This ${label.toLowerCase()} is already used in collection records and cannot be deleted. Deactivate it instead.`);
    }
    await db.collection(collection).deleteOne({ _id: id });
    res.json({ success: true, message: `${label} deleted` });
  },
});

const examples = (value) => {
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  if (typeof value === "string") return value.split(",").map((v) => v.trim()).filter(Boolean);
  return [];
};

export const adminCategories = crud({
  collection: "categories",
  label: "Category",
  validate: validateCategoryInput,
  build: (b) => ({
    name: b.name.trim(),
    description: b.description.trim(),
    image: b.image.trim(),
    pricePerKg: round2(b.pricePerKg),
    acceptedExamples: examples(b.acceptedExamples),
    isActive: activeFlag(b, true),
  }),
  usedCheck: async (id) =>
    (await db.collection("requests").countDocuments({ "items.categoryId": id })) > 0,
});

export const adminAreas = crud({
  collection: "areas",
  label: "Area",
  validate: validateAreaInput,
  build: (b) => ({
    name: b.name.trim(),
    city: b.city.trim(),
    description: b.description?.trim() || "",
    isActive: activeFlag(b, true),
  }),
  usedCheck: async (id) =>
    (await db.collection("requests").countDocuments({ areaId: id })) > 0,
});

export const adminCenters = crud({
  collection: "recyclingCenters",
  label: "Recycling center",
  validate: validateCenterInput,
  build: (b) => ({
    name: b.name.trim(),
    address: b.address.trim(),
    city: b.city?.trim() || "Dhaka",
    description: b.description?.trim() || "",
    image: b.image?.trim() || null,
    phone: b.phone?.trim() || null,
    isActive: activeFlag(b, true),
  }),
  usedCheck: async (id) =>
    (await db.collection("requests").countDocuments({ recyclingCenterId: id })) > 0,
});

// ---------- Operators ----------
const operatorStats = async (operatorId) => {
  const [row] = await db.collection("requests").aggregate([
    { $match: { operatorId: String(operatorId) } },
    {
      $group: {
        _id: null,
        assigned: { $sum: 1 },
        scheduled: { $sum: { $cond: [{ $eq: ["$status", "SCHEDULED"] }, 1, 0] } },
        collected: { $sum: { $cond: [{ $in: ["$status", ["COLLECTED", "AWAITING_PAYMENT", "PAID", "COMPLETED"]] }, 1, 0] } },
        completed: { $sum: { $cond: [{ $eq: ["$status", "COMPLETED"] }, 1, 0] } },
        totalCollectedKg: { $sum: { $ifNull: ["$totalActualKg", 0] } },
      },
    },
  ]).toArray();
  return {
    assigned: row?.assigned || 0,
    scheduled: row?.scheduled || 0,
    collected: row?.collected || 0,
    completed: row?.completed || 0,
    totalCollectedKg: round2(row?.totalCollectedKg || 0),
  };
};

export const listOperators = async (req, res) => {
  const filter = { role: "operator" };
  const status = String(req.query.status || "").toLowerCase();
  if (status === "active") filter.isActive = { $ne: false };
  if (status === "inactive") filter.isActive = false;
  if (req.query.search) {
    const regex = { $regex: escapeRegex(req.query.search), $options: "i" };
    filter.$or = [{ name: regex }, { email: regex }, { phone: regex }];
  }
  const { page, limit, skip } = pagination(req.query);
  const [operators, total] = await Promise.all([
    db.collection("users").find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    db.collection("users").countDocuments(filter),
  ]);
  const data = await Promise.all(
    operators.map(async (op) => ({ ...serializeUser(op), stats: await operatorStats(op._id) }))
  );
  paginatedResponse(res, { data, total, page, limit });
};

export const createOperator = async (req, res) => {
  const errors = validateOperatorInput(req.body || {});
  if (errors.length) return fail(res, 400, errors[0]);
  const { name, email, phone, password } = req.body;
  const existing = await db.collection("users").findOne({ email: email.trim().toLowerCase() });
  if (existing) return fail(res, 409, "A user with this email already exists");
  try {
    await auth.api.signUpEmail({
      body: { name: name.trim(), email: email.trim().toLowerCase(), password, phone: phone?.trim() || undefined },
    });
  } catch (error) {
    return fail(res, 400, error?.message || "Could not create operator account");
  }
  // Public sign-up is forced to customer; admin creation promotes here.
  const operator = await db.collection("users").findOneAndUpdate(
    { email: email.trim().toLowerCase() },
    { $set: { role: "operator", phone: phone?.trim() || null, isActive: true, updatedAt: new Date() } },
    { returnDocument: "after" }
  );
  res.status(201).json({ success: true, message: "Operator created", data: serializeUser(operator) });
};

const findOperator = async (id) => {
  const objectId = parseObjectId(id);
  if (!objectId) return null;
  return db.collection("users").findOne({ _id: objectId, role: "operator" });
};

export const getOperatorById = async (req, res) => {
  const operator = await findOperator(req.params.id);
  if (!operator) return fail(res, 404, "Operator not found");
  const assignedRequests = await db.collection("requests")
    .find({ operatorId: String(operator._id) })
    .sort({ createdAt: -1 })
    .limit(50)
    .toArray();
  res.json({
    success: true,
    data: {
      ...serializeUser(operator),
      stats: await operatorStats(operator._id),
      assignedRequests: serializeMany(assignedRequests),
    },
  });
};

export const updateOperator = async (req, res) => {
  const operator = await findOperator(req.params.id);
  if (!operator) return fail(res, 404, "Operator not found");
  const errors = validateOperatorInput(req.body || {}, { partial: true });
  if (errors.length) return fail(res, 400, errors[0]);
  const update = { updatedAt: new Date() };
  if (req.body.name !== undefined) update.name = req.body.name.trim();
  if (req.body.phone !== undefined) update.phone = req.body.phone?.trim() || null;
  if (req.body.isActive !== undefined) update.isActive = req.body.isActive;
  if (req.body.status !== undefined) update.isActive = activeFlag(req.body, operator.isActive !== false);
  const updated = await db.collection("users").findOneAndUpdate(
    { _id: operator._id }, { $set: update }, { returnDocument: "after" }
  );
  res.json({ success: true, message: "Operator updated", data: serializeUser(updated) });
};

export const deleteOperator = async (req, res) => {
  const operator = await findOperator(req.params.id);
  if (!operator) return fail(res, 404, "Operator not found");
  const assigned = await db.collection("requests").countDocuments({ operatorId: String(operator._id) });
  if (assigned > 0) {
    return fail(res, 409,
      "This operator has collection records and cannot be deleted. Deactivate the account instead.");
  }
  await db.collection("users").deleteOne({ _id: operator._id });
  await Promise.all([
    db.collection("account").deleteMany({ userId: { $in: [String(operator._id), operator._id] } }).catch(() => {}),
    db.collection("session").deleteMany({ userId: { $in: [String(operator._id), operator._id] } }).catch(() => {}),
  ]);
  res.json({ success: true, message: "Operator deleted" });
};

// ---------- Admin requests ----------
export const listAdminRequests = (req, res) =>
  listRequests(req, res, {}, { searchFields: ["requestNumber", "customerName", "customerEmail"] });

const findActiveOperator = async (operatorId) => {
  const operator = await findOperator(operatorId);
  if (!operator) return { error: "Selected operator does not exist" };
  if (operator.isActive === false) return { error: "Selected operator is deactivated" };
  return { operator };
};

const operatorSnapshot = (operator) => ({
  operatorId: String(operator._id),
  operatorName: operator.name,
  operatorEmail: operator.email,
  operatorPhone: operator.phone || null,
});

// PATCH /api/admin/requests/:id/approve {operatorId} REQUESTED -> APPROVED
export const approveRequest = async (req, res) => {
  const request = await findRequest(req.params.id);
  if (!request) return fail(res, 404, "Request not found");
  if (!req.body?.operatorId) return fail(res, 400, "operatorId is required to approve a request");
  if (request.status !== "REQUESTED") {
    return fail(res, 400, `Only a REQUESTED request can be approved (current: ${request.status})`);
  }
  const { operator, error } = await findActiveOperator(req.body.operatorId);
  if (error) return fail(res, 400, error);
  const now = new Date();
  const updated = await db.collection("requests").findOneAndUpdate(
    { _id: request._id, status: "REQUESTED" },
    {
      $set: { status: "APPROVED", ...operatorSnapshot(operator), updatedAt: now },
      $push: { statusHistory: { status: "APPROVED", at: now, note: `Approved and assigned to ${operator.name}` } },
    },
    { returnDocument: "after" }
  );
  if (!updated) return fail(res, 409, "Request status changed; please refresh");
  await safeNotify(() =>
    notifyUsers([request.customerId, operator._id], {
      title: "Request approved",
      message: `Request ${request.requestNumber} was approved and assigned to operator ${operator.name}.`,
      type: "APPROVED",
      requestId: request._id,
    })
  );
  res.json({ success: true, message: "Request approved and operator assigned", data: serialize(updated) });
};

// PATCH /api/admin/requests/:id/reject {reason} (before collection)
export const rejectRequest = async (req, res) => {
  const request = await findRequest(req.params.id);
  if (!request) return fail(res, 404, "Request not found");
  const reason = req.body?.reason?.trim();
  if (!reason) return fail(res, 400, "A rejection reason is required");
  if (!REJECTABLE_STATUSES.includes(request.status)) {
    return fail(res, 400, `A request in ${request.status} status cannot be rejected`);
  }
  const now = new Date();
  const updated = await db.collection("requests").findOneAndUpdate(
    { _id: request._id, status: request.status },
    {
      $set: { status: "REJECTED", rejectionReason: reason, updatedAt: now },
      $push: { statusHistory: { status: "REJECTED", at: now, note: reason } },
    },
    { returnDocument: "after" }
  );
  if (!updated) return fail(res, 409, "Request status changed; please refresh");
  await safeNotify(() =>
    notifyUser(request.customerId, {
      title: "Request rejected",
      message: `Your request ${request.requestNumber} was rejected: ${reason}`,
      type: "REJECTED",
      requestId: request._id,
    })
  );
  res.json({ success: true, message: "Request rejected", data: serialize(updated) });
};

// PATCH /api/admin/requests/:id/reassign {operatorId} (before collection)
export const reassignRequest = async (req, res) => {
  const request = await findRequest(req.params.id);
  if (!request) return fail(res, 404, "Request not found");
  if (!req.body?.operatorId) return fail(res, 400, "operatorId is required");
  if (!REASSIGNABLE_STATUSES.includes(request.status)) {
    return fail(res, 400, `Operator cannot be changed once collection has started (current: ${request.status})`);
  }
  const { operator, error } = await findActiveOperator(req.body.operatorId);
  if (error) return fail(res, 400, error);
  const now = new Date();
  const nextStatus = request.status === "REQUESTED" ? "APPROVED" : request.status;
  const updated = await db.collection("requests").findOneAndUpdate(
    { _id: request._id, status: request.status },
    {
      $set: { status: nextStatus, ...operatorSnapshot(operator), updatedAt: now },
      $push: { statusHistory: { status: nextStatus, at: now, note: `Assigned to operator ${operator.name}` } },
    },
    { returnDocument: "after" }
  );
  if (!updated) return fail(res, 409, "Request status changed; please refresh");
  await safeNotify(() =>
    notifyUsers([request.customerId, operator._id], {
      title: "Operator assigned",
      message: `Request ${request.requestNumber} is now assigned to operator ${operator.name}.`,
      type: "APPROVED",
      requestId: request._id,
    })
  );
  res.json({ success: true, message: "Operator reassigned", data: serialize(updated) });
};

// GET /api/admin/transactions
export const listAdminTransactions = async (req, res) => {
  const filter = {};
  if (req.query.status && req.query.status !== "all") {
    filter.status = String(req.query.status).toUpperCase();
  }
  if (req.query.search) {
    const regex = { $regex: escapeRegex(req.query.search), $options: "i" };
    filter.$or = [{ tranId: regex }, { requestNumber: regex }, { customerName: regex }, { customerEmail: regex }];
  }
  const { page, limit, skip } = pagination(req.query);
  const [data, total] = await Promise.all([
    db.collection("transactions").find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    db.collection("transactions").countDocuments(filter),
  ]);
  paginatedResponse(res, { data: serializeMany(data), total, page, limit });
};
