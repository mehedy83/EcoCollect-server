import test from "node:test";
import assert from "node:assert/strict";

import {
  allItemsProcessed, calculateEstimatedFee, calculateFinalFee,
  canTransition, canViewRequest, decidePaymentOutcome,
  generateRequestNumber, generateTranId, isRoleAllowed, sanitizeSignupRole,
  validateRecyclingSplit,
} from "../src/lib/workflow.js";
import {
  isValidPassword, validateCategoryInput, validateOperatorInput,
  validateRequestInput,
} from "../src/lib/validate.js";
import {
  createJwtMiddleware, requireActive, requireRole,
} from "../src/middleware/jwtMiddleware.js";

// ---------- fee calculation ----------
test("estimated fee = sum(estimatedKg x pricePerKg)", () => {
  const items = [
    { estimatedKg: 12, pricePerKg: 30 },
    { estimatedKg: 8, pricePerKg: 20 },
  ];
  assert.equal(calculateEstimatedFee(items), 520);
});

test("final fee uses actualKg with saved snapshot prices", () => {
  const items = [
    { estimatedKg: 4, actualKg: 4.5, pricePerKg: 80 },
    { estimatedKg: 6, actualKg: 5.5, pricePerKg: 60 },
  ];
  assert.equal(calculateFinalFee(items), 690);
  assert.equal(calculateEstimatedFee(items), 680);
});

test("fee rounds to 2 decimals and ignores garbage", () => {
  assert.equal(calculateEstimatedFee([{ estimatedKg: 1.005, pricePerKg: 10 }]), 10.05);
  assert.equal(calculateEstimatedFee([]), 0);
  assert.equal(calculateEstimatedFee([{ estimatedKg: "x", pricePerKg: 10 }]), 0);
});

// ---------- recycling validation ----------
test("recyclable + non-recyclable must equal actual (assignment example)", () => {
  assert.equal(validateRecyclingSplit(20, 15, 5), null);
  assert.ok(validateRecyclingSplit(20, 15, 4));
  assert.ok(validateRecyclingSplit(20, 21, 0));
  assert.equal(validateRecyclingSplit(20, 20, 0), null);
  assert.equal(validateRecyclingSplit(10, 6.66, 3.34), null);
  assert.ok(validateRecyclingSplit(10, -1, 11));
  assert.ok(validateRecyclingSplit(10, "x", 5));
});

test("allItemsProcessed requires every item PROCESSED", () => {
  assert.ok(allItemsProcessed([{ processingStatus: "PROCESSED" }]));
  assert.ok(!allItemsProcessed([
    { processingStatus: "PROCESSED" }, { processingStatus: "PENDING" },
  ]));
  assert.ok(!allItemsProcessed([]));
});

// ---------- status transitions ----------
test("workflow transitions follow REQUESTED -> ... -> COMPLETED", () => {
  assert.ok(canTransition("REQUESTED", "APPROVED"));
  assert.ok(canTransition("APPROVED", "SCHEDULED"));
  assert.ok(canTransition("SCHEDULED", "COLLECTED"));
  assert.ok(canTransition("COLLECTED", "AWAITING_PAYMENT"));
  assert.ok(canTransition("AWAITING_PAYMENT", "PAID"));
  assert.ok(canTransition("PAID", "COMPLETED"));
  assert.ok(canTransition("REQUESTED", "REJECTED"));
  assert.ok(canTransition("SCHEDULED", "CANCELLED"));
});

test("illegal transitions are rejected", () => {
  assert.ok(!canTransition("REQUESTED", "PAID"));
  assert.ok(!canTransition("REQUESTED", "SCHEDULED"));
  assert.ok(!canTransition("AWAITING_PAYMENT", "COMPLETED"));
  assert.ok(!canTransition("AWAITING_PAYMENT", "CANCELLED"));
  assert.ok(!canTransition("COMPLETED", "PAID"));
  assert.ok(!canTransition("REJECTED", "APPROVED"));
  assert.ok(!canTransition("PAID", "CANCELLED"));
});

// ---------- payment idempotency ----------
test("already-SUCCESS transaction is never processed again", () => {
  const decision = decidePaymentOutcome({
    transactionStatus: "SUCCESS",
    gatewayStatus: "VALID",
    gatewayTranId: "T1", expectedTranId: "T1",
    gatewayAmount: 690, expectedAmount: 690,
  });
  assert.equal(decision.action, "already-success");
});

test("only VALID/VALIDATED gateway status can mark paid", () => {
  const base = {
    transactionStatus: "PENDING",
    gatewayTranId: "T1", expectedTranId: "T1",
    gatewayAmount: 690, expectedAmount: 690,
  };
  assert.equal(decidePaymentOutcome({ ...base, gatewayStatus: "VALID" }).action, "mark-paid");
  assert.equal(decidePaymentOutcome({ ...base, gatewayStatus: "VALIDATED" }).action, "mark-paid");
  assert.equal(decidePaymentOutcome({ ...base, gatewayStatus: "FAILED" }).action, "not-valid");
  assert.equal(decidePaymentOutcome({ ...base, gatewayStatus: "CANCELLED" }).action, "not-valid");
  assert.equal(decidePaymentOutcome({ ...base, gatewayStatus: undefined }).action, "not-valid");
});

test("amount or tran_id mismatch cannot mark paid", () => {
  assert.equal(decidePaymentOutcome({
    transactionStatus: "PENDING", gatewayStatus: "VALID",
    gatewayTranId: "T1", expectedTranId: "T1",
    gatewayAmount: 100, expectedAmount: 690,
  }).action, "not-valid");
  assert.equal(decidePaymentOutcome({
    transactionStatus: "PENDING", gatewayStatus: "VALID",
    gatewayTranId: "OTHER", expectedTranId: "T1",
    gatewayAmount: 690, expectedAmount: 690,
  }).action, "not-valid");
});

// ---------- request number / tran id ----------
test("request number format EC-YYYY-XXXXXX", () => {
  const number = generateRequestNumber(new Date("2026-12-28"), () => 0.5);
  assert.match(number, /^EC-2026-\d{6}$/);
  assert.notEqual(
    generateRequestNumber(new Date(), () => 0.1),
    generateRequestNumber(new Date(), () => 0.9)
  );
  assert.match(generateTranId(new Date(), () => 0.5), /^EC\d+$/);
});

// ---------- roles & ownership ----------
test("public signup role is always forced to customer", () => {
  assert.equal(sanitizeSignupRole("admin"), "customer");
  assert.equal(sanitizeSignupRole("operator"), "customer");
  assert.equal(sanitizeSignupRole("customer"), "customer");
  assert.equal(sanitizeSignupRole(undefined), "customer");
});

test("role guard helper", () => {
  assert.ok(isRoleAllowed("admin", ["admin"]));
  assert.ok(!isRoleAllowed("customer", ["admin", "operator"]));
  assert.ok(isRoleAllowed("operator", ["operator", "admin"]));
});

test("request ownership: owner, assigned operator, admin only", () => {
  const request = { customerId: "c1", operatorId: "o1" };
  assert.ok(canViewRequest({ id: "c1", role: "customer" }, request));
  assert.ok(!canViewRequest({ id: "c2", role: "customer" }, request));
  assert.ok(canViewRequest({ id: "o1", role: "operator" }, request));
  assert.ok(!canViewRequest({ id: "o2", role: "operator" }, request));
  assert.ok(canViewRequest({ id: "a1", role: "admin" }, request));
  assert.ok(!canViewRequest(null, request));
});

// ---------- validation ----------
test("password rule", () => {
  assert.ok(isValidPassword("Operator123"));
  assert.ok(!isValidPassword("operator123"));
  assert.ok(!isValidPassword("OPERATOR123"));
  assert.ok(!isValidPassword("Op1"));
});

test("request input validation", () => {
  const valid = {
    items: [{ categoryId: "abc", estimatedKg: 5 }],
    pickupAddress: "House 1, Dhanmondi",
    areaId: "area1",
    preferredDate: "2027-01-10",
    timeSlot: "9 AM - 12 PM",
  };
  assert.deepEqual(validateRequestInput(valid), []);
  assert.ok(validateRequestInput({ ...valid, items: [] }).length > 0);
  assert.ok(validateRequestInput({
    ...valid, items: [{ categoryId: "a", estimatedKg: 0 }],
  }).length > 0);
  assert.ok(validateRequestInput({
    ...valid,
    items: [
      { categoryId: "a", estimatedKg: 1 },
      { categoryId: "a", estimatedKg: 2 },
    ],
  }).length > 0);
  assert.ok(validateRequestInput({ ...valid, preferredDate: "not-a-date" }).length > 0);
  assert.ok(validateRequestInput({ ...valid, pickupAddress: " " }).length > 0);
});

test("category and operator input validation", () => {
  assert.deepEqual(validateCategoryInput({
    name: "Plastic", description: "d", image: "https://example.com/a.jpg", pricePerKg: 30,
  }), []);
  assert.ok(validateCategoryInput({
    name: "Plastic", description: "d", image: "not-a-url", pricePerKg: -1,
  }).length >= 2);
  assert.deepEqual(validateCategoryInput({ pricePerKg: 25 }, { partial: true }), []);
  assert.ok(validateOperatorInput({
    name: "Op", email: "bad", password: "weak",
  }).length >= 2);
  assert.deepEqual(validateOperatorInput({
    name: "Op", email: "op@example.com", password: "Operator123",
  }), []);
});

// ---------- middleware (injected fakes) ----------
const mockRes = () => {
  const res = { statusCode: null, body: null };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  return res;
};

test("jwt middleware: missing token -> 401", async () => {
  const middleware = createJwtMiddleware({
    verifyToken: async () => ({ email: "a@example.com" }),
    findUserByEmail: async () => null,
  });
  const res = mockRes();
  await middleware({ headers: {} }, res, () => assert.fail("next should not run"));
  assert.equal(res.statusCode, 401);
});

test("jwt middleware: loads fresh role/isActive from DB, not token", async () => {
  const middleware = createJwtMiddleware({
    verifyToken: async () => ({ email: "op@example.com", role: "admin" }),
    findUserByEmail: async () => ({
      _id: "u1", email: "op@example.com", name: "Op", role: "operator", isActive: true,
    }),
  });
  const req = { headers: { authorization: "Bearer token" } };
  let nextCalled = false;
  await middleware(req, mockRes(), () => { nextCalled = true; });
  assert.ok(nextCalled);
  assert.equal(req.user.role, "operator"); // DB role wins over token claim
  assert.equal(req.user.id, "u1");
});

test("jwt middleware: invalid token -> 401, unknown user -> 401", async () => {
  const bad = createJwtMiddleware({
    verifyToken: async () => { throw new Error("expired"); },
    findUserByEmail: async () => null,
  });
  const res1 = mockRes();
  await bad({ headers: { authorization: "Bearer x" } }, res1, () => assert.fail());
  assert.equal(res1.statusCode, 401);

  const ghost = createJwtMiddleware({
    verifyToken: async () => ({ email: "ghost@example.com" }),
    findUserByEmail: async () => null,
  });
  const res2 = mockRes();
  await ghost({ headers: { authorization: "Bearer x" } }, res2, () => assert.fail());
  assert.equal(res2.statusCode, 401);
});

test("requireRole and requireActive guards", () => {
  const res = mockRes();
  requireRole("admin")({ user: { role: "customer" } }, res, () => assert.fail());
  assert.equal(res.statusCode, 403);

  let ok = false;
  requireRole("admin")({ user: { role: "admin" } }, mockRes(), () => { ok = true; });
  assert.ok(ok);

  const res2 = mockRes();
  requireActive({ user: { isActive: false } }, res2, () => assert.fail());
  assert.equal(res2.statusCode, 403);
});
