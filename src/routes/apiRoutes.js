import express from "express";

import jwtMiddleware, { requireActive, requireRole } from "../middleware/jwtMiddleware.js";
import { asyncHandler } from "../lib/helpers.js";
import {
  getPublicAreas, getPublicCategories, getPublicCategoryById, getPublicCenters,
} from "../controllers/publicController.js";
import {
  cancelRequest, createRequest, getMyPayments, getMyRequests, getRequestById,
} from "../controllers/requestController.js";
import {
  collectRequest, completeRequest, getOperatorRecycling, getOperatorRequests,
  recordRecycling, scheduleRequest,
} from "../controllers/operatorController.js";
import {
  initiatePayment, paymentCancelCallback, paymentFailCallback, paymentIpn,
  paymentSuccessCallback, verifyPayment,
} from "../controllers/paymentController.js";
import {
  adminAreas, adminCategories, adminCenters, approveRequest, createOperator,
  deleteOperator, getOperatorById, listAdminRequests, listAdminTransactions,
  listOperators, reassignRequest, rejectRequest, updateOperator,
} from "../controllers/adminController.js";
import {
  adminDashboard, customerDashboard, operatorDashboard,
} from "../controllers/dashboardController.js";
import {
  aiChat, cloudinarySignature, getNotifications, getProfile,
  markAllNotificationsRead, markNotificationRead, updateProfile,
} from "../controllers/miscController.js";

const router = express.Router();

// Every protected route: verified JWT + active account + role gate.
// GET /api/profile is the one exception to the active check.
const auth = [jwtMiddleware, requireActive];
const customerOnly = [...auth, requireRole("customer")];
const operatorOnly = [...auth, requireRole("operator")];
const adminOnly = [...auth, requireRole("admin")];

// Public
router.get("/categories", asyncHandler(getPublicCategories));
router.get("/categories/:id", asyncHandler(getPublicCategoryById));
router.get("/areas", asyncHandler(getPublicAreas));
router.get("/recycling-centers", asyncHandler(getPublicCenters));
router.post("/ai/chat", asyncHandler(aiChat));

// SSLCommerz callbacks (gateway POSTs; verified server-side)
router.post("/payments/success", asyncHandler(paymentSuccessCallback));
router.post("/payments/fail", asyncHandler(paymentFailCallback));
router.post("/payments/cancel", asyncHandler(paymentCancelCallback));
router.post("/payments/ipn", asyncHandler(paymentIpn));

// Customer
router.post("/requests", customerOnly, asyncHandler(createRequest));
router.get("/requests/my", customerOnly, asyncHandler(getMyRequests));
router.get("/requests/:id", auth, asyncHandler(getRequestById)); // owner/assigned/admin checked inside
router.patch("/requests/:id/cancel", customerOnly, asyncHandler(cancelRequest));
router.get("/payments/my", customerOnly, asyncHandler(getMyPayments));
router.post("/payments/initiate", customerOnly, asyncHandler(initiatePayment));
router.get("/payments/verify/:tranId", auth, asyncHandler(verifyPayment));
router.get("/dashboard/customer", customerOnly, asyncHandler(customerDashboard));

// Operator
router.get("/dashboard/operator", operatorOnly, asyncHandler(operatorDashboard));
router.get("/operator/requests", operatorOnly, asyncHandler(getOperatorRequests));
router.get("/operator/recycling", operatorOnly, asyncHandler(getOperatorRecycling));
router.patch("/operator/requests/:id/schedule", operatorOnly, asyncHandler(scheduleRequest));
router.patch("/operator/requests/:id/collect", operatorOnly, asyncHandler(collectRequest));
router.patch("/operator/requests/:id/recycling", operatorOnly, asyncHandler(recordRecycling));
router.patch("/operator/requests/:id/complete", operatorOnly, asyncHandler(completeRequest));

// Admin
router.get("/dashboard/admin", adminOnly, asyncHandler(adminDashboard));
router.get("/admin/categories", adminOnly, asyncHandler(adminCategories.list));
router.post("/admin/categories", adminOnly, asyncHandler(adminCategories.create));
router.get("/admin/categories/:id", adminOnly, asyncHandler(adminCategories.getById));
router.patch("/admin/categories/:id", adminOnly, asyncHandler(adminCategories.update));
router.delete("/admin/categories/:id", adminOnly, asyncHandler(adminCategories.remove));
router.get("/admin/areas", adminOnly, asyncHandler(adminAreas.list));
router.post("/admin/areas", adminOnly, asyncHandler(adminAreas.create));
router.get("/admin/areas/:id", adminOnly, asyncHandler(adminAreas.getById));
router.patch("/admin/areas/:id", adminOnly, asyncHandler(adminAreas.update));
router.delete("/admin/areas/:id", adminOnly, asyncHandler(adminAreas.remove));
router.get("/admin/recycling-centers", adminOnly, asyncHandler(adminCenters.list));
router.post("/admin/recycling-centers", adminOnly, asyncHandler(adminCenters.create));
router.get("/admin/recycling-centers/:id", adminOnly, asyncHandler(adminCenters.getById));
router.patch("/admin/recycling-centers/:id", adminOnly, asyncHandler(adminCenters.update));
router.delete("/admin/recycling-centers/:id", adminOnly, asyncHandler(adminCenters.remove));
router.get("/admin/operators", adminOnly, asyncHandler(listOperators));
router.post("/admin/operators", adminOnly, asyncHandler(createOperator));
router.get("/admin/operators/:id", adminOnly, asyncHandler(getOperatorById));
router.patch("/admin/operators/:id", adminOnly, asyncHandler(updateOperator));
router.delete("/admin/operators/:id", adminOnly, asyncHandler(deleteOperator));
router.get("/admin/requests", adminOnly, asyncHandler(listAdminRequests));
router.patch("/admin/requests/:id/approve", adminOnly, asyncHandler(approveRequest));
router.patch("/admin/requests/:id/reject", adminOnly, asyncHandler(rejectRequest));
router.patch("/admin/requests/:id/reassign", adminOnly, asyncHandler(reassignRequest));
router.get("/admin/transactions", adminOnly, asyncHandler(listAdminTransactions));

// Shared (any role)
router.get("/profile", jwtMiddleware, asyncHandler(getProfile));
router.patch("/profile", auth, asyncHandler(updateProfile));
router.get("/notifications", auth, asyncHandler(getNotifications));
router.patch("/notifications/read-all", auth, asyncHandler(markAllNotificationsRead));
router.patch("/notifications/:id/read", auth, asyncHandler(markNotificationRead));
router.post("/uploads/signature", auth, asyncHandler(cloudinarySignature));

export default router;
