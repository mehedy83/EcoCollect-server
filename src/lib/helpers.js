import { ObjectId } from "mongodb";

export const parseObjectId = (id) => {
  if (typeof id !== "string" || !ObjectId.isValid(id)) return null;
  return new ObjectId(id);
};

// Plain JSON-friendly doc with string `id` alongside `_id`.
export const serialize = (doc) => {
  if (!doc) return doc;
  const { _id, ...rest } = doc;
  return { _id: String(_id), id: String(_id), ...rest };
};
export const serializeMany = (docs) => docs.map(serialize);

// Public user shape — never leak auth internals.
export const serializeUser = (user) => {
  if (!user) return user;
  return {
    _id: String(user._id),
    id: String(user._id),
    name: user.name,
    email: user.email,
    image: user.image || null,
    role: user.role || "customer",
    phone: user.phone || null,
    isActive: user.isActive !== false,
    createdAt: user.createdAt || null,
    updatedAt: user.updatedAt || null,
  };
};

export const frontendOrigins = () =>
  (process.env.FRONTEND_URL || "")
    .split(",")
    .map((o) => o.trim().replace(/\/$/, ""))
    .filter(Boolean);

export const firstFrontendOrigin = () =>
  frontendOrigins()[0] || "http://localhost:3000";

// Public base URL of this server (for SSLCommerz IPN). Falls back to
// BETTER_AUTH_URL, which points at the client origin when the client
// proxies /api — set SERVER_URL explicitly in production.
export const serverOrigin = () =>
  (process.env.SERVER_URL || process.env.BETTER_AUTH_URL || "http://localhost:5000").replace(/\/$/, "");

export const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

export const fail = (res, status, message) =>
  res.status(status).json({ success: false, message });

// Pagination from ?page&limit (limit capped at 100).
export const pagination = (query = {}) => {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 10));
  return { page, limit, skip: (page - 1) * limit };
};

export const paginatedResponse = (res, { data, total, page, limit }) =>
  res.json({
    success: true,
    data,
    total,
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  });

// ?sort=oldest|newest|dateAsc|dateDesc (default newest first)
export const sortOption = (query = {}, field = "createdAt") => {
  const sort = String(query.sort || "").toLowerCase();
  if (["oldest", "dateasc", "asc"].includes(sort)) return { [field]: 1 };
  return { [field]: -1 };
};

// Normalizes isActive/status inputs from admin forms.
export const activeFlag = (input, fallback = true) => {
  if (typeof input?.isActive === "boolean") return input.isActive;
  if (input?.status === "active") return true;
  if (input?.status === "inactive") return false;
  return fallback;
};

// Status filter for admin lists: ?status=active|inactive|all
export const activeFilter = (query = {}) => {
  const s = String(query.status || "").toLowerCase();
  if (s === "active" || s === "true") return { isActive: true };
  if (s === "inactive" || s === "false") return { isActive: false };
  return {};
};
