// Pure business logic: statuses, transitions, fees, recycling and
// payment-idempotency decisions. Kept dependency-free so unit tests
// can cover the rules without a database or gateway.

export const ROLES = ["customer", "operator", "admin"];

// Public registration may ONLY create customers; operators/admins are
// promoted in the DB by an admin / seed script after sign-up.
export const sanitizeSignupRole = () => "customer";

export const REQUEST_STATUSES = [
  "REQUESTED",
  "APPROVED",
  "REJECTED",
  "SCHEDULED",
  "COLLECTED",
  "AWAITING_PAYMENT",
  "PAID",
  "COMPLETED",
  "CANCELLED",
];

export const PAYMENT_STATUSES = ["UNPAID", "PENDING", "PAID", "FAILED"];

// Allowed forward transitions. COLLECTED is recorded in statusHistory
// during collection, then the request immediately moves to
// AWAITING_PAYMENT once the backend final fee is calculated.
export const TRANSITIONS = {
  REQUESTED: ["APPROVED", "REJECTED", "CANCELLED"],
  APPROVED: ["SCHEDULED", "REJECTED", "CANCELLED"],
  SCHEDULED: ["COLLECTED", "REJECTED", "CANCELLED"],
  COLLECTED: ["AWAITING_PAYMENT"],
  AWAITING_PAYMENT: ["PAID"],
  PAID: ["COMPLETED"],
  REJECTED: [],
  COMPLETED: [],
  CANCELLED: [],
};

export const canTransition = (from, to) =>
  Array.isArray(TRANSITIONS[from]) && TRANSITIONS[from].includes(to);

export const CANCELLABLE_STATUSES = ["REQUESTED", "APPROVED", "SCHEDULED"];
export const REJECTABLE_STATUSES = ["REQUESTED", "APPROVED", "SCHEDULED"];
export const REASSIGNABLE_STATUSES = ["REQUESTED", "APPROVED", "SCHEDULED"];

export const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

// Estimated fee: sum(estimatedKg x pricePerKg). Final fee uses the
// operator-recorded actualKg with the price snapshot saved at request
// creation, so later admin price changes never rewrite old requests.
export const calculateFee = (items = [], kgField = "estimatedKg") =>
  round2(
    items.reduce((sum, item) => {
      const kg = Number(item?.[kgField]);
      const price = Number(item?.pricePerKg);
      if (!Number.isFinite(kg) || !Number.isFinite(price)) return sum;
      return sum + kg * price;
    }, 0)
  );

export const calculateEstimatedFee = (items) => calculateFee(items, "estimatedKg");
export const calculateFinalFee = (items) => calculateFee(items, "actualKg");

// Recycling validation: recyclable + nonRecyclable must equal the
// actual collected weight (tolerance 0.01 kg for scale rounding).
export const validateRecyclingSplit = (actualKg, recyclableKg, nonRecyclableKg) => {
  const actual = Number(actualKg);
  const recyclable = Number(recyclableKg);
  const nonRecyclable = Number(nonRecyclableKg);
  if (![actual, recyclable, nonRecyclable].every(Number.isFinite)) {
    return "Recyclable and non-recyclable weights must be numbers";
  }
  if (recyclable < 0 || nonRecyclable < 0) {
    return "Recyclable and non-recyclable weights cannot be negative";
  }
  if (Math.abs(round2(recyclable + nonRecyclable) - round2(actual)) > 0.01) {
    return `Recyclable + non-recyclable (${round2(recyclable + nonRecyclable)} kg) must equal actual collected weight (${round2(actual)} kg)`;
  }
  return null;
};

export const allItemsProcessed = (items = []) =>
  items.length > 0 && items.every((i) => i.processingStatus === "PROCESSED");

// Unique human-readable request number, e.g. EC-2026-483920.
// A unique Mongo index on requestNumber is the real guarantee; the
// controller retries on duplicate-key errors.
export const generateRequestNumber = (date = new Date(), random = Math.random) => {
  const suffix = Math.floor(100000 + random() * 900000);
  return `EC-${date.getFullYear()}-${suffix}`;
};

export const generateTranId = (date = new Date(), random = Math.random) =>
  `EC${date.getTime()}${Math.floor(1000 + random() * 9000)}`;

// Payment idempotency decision (pure): given the stored transaction
// status and the gateway validation result, decide what to do.
// A SUCCESS transaction is never processed again, and only a gateway
// status of VALID/VALIDATED with matching tran_id and amount may
// mark a request PAID. The frontend success page is never trusted.
export const decidePaymentOutcome = ({
  transactionStatus,
  gatewayStatus,
  gatewayTranId,
  expectedTranId,
  gatewayAmount,
  expectedAmount,
} = {}) => {
  if (transactionStatus === "SUCCESS") return { action: "already-success" };
  const status = String(gatewayStatus || "").toUpperCase();
  if (status !== "VALID" && status !== "VALIDATED") {
    return { action: "not-valid", reason: `Gateway status is ${status || "unknown"}` };
  }
  if (expectedTranId && gatewayTranId && String(gatewayTranId) !== String(expectedTranId)) {
    return { action: "not-valid", reason: "Transaction id mismatch" };
  }
  const paid = Number(gatewayAmount);
  const expected = Number(expectedAmount);
  if (Number.isFinite(paid) && Number.isFinite(expected) && Math.abs(paid - expected) > 0.01) {
    return { action: "not-valid", reason: "Paid amount does not match the final fee" };
  }
  return { action: "mark-paid" };
};

// Role-guard decision (pure part of requireRole middleware).
export const isRoleAllowed = (role, allowedRoles = []) => allowedRoles.includes(role);

// Ownership: who may view a request.
export const canViewRequest = (user, request) => {
  if (!user || !request) return false;
  if (user.role === "admin") return true;
  if (user.role === "customer") return String(request.customerId) === String(user.id);
  if (user.role === "operator") return String(request.operatorId) === String(user.id);
  return false;
};
