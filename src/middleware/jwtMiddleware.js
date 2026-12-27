import { jwtVerify, createRemoteJWKSet } from "jose";

import { db } from "../config/db.js";
import { isRoleAllowed } from "../lib/workflow.js";

// Verifies the BetterAuth JWT sent as Authorization: Bearer <token>
// against the JWKS endpoint, then loads the user fresh from the
// database by email — role and isActive always come from the server.
let jwks = null;
const getJWKS = () => {
  if (!process.env.BETTER_AUTH_URL) return null;
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${process.env.BETTER_AUTH_URL}/api/auth/jwks`));
  }
  return jwks;
};

const defaultVerifyToken = async (token) => {
  const JWKS = getJWKS();
  if (!JWKS) {
    const error = new Error("Server auth is not configured");
    error.code = "AUTH_NOT_CONFIGURED";
    throw error;
  }
  const { payload } = await jwtVerify(token, JWKS, {
    issuer: process.env.BETTER_AUTH_URL,
    audience: process.env.BETTER_AUTH_URL,
  });
  return payload;
};

const defaultFindUserByEmail = (email) => db.collection("users").findOne({ email });

// Factory form lets unit tests inject a fake verifier / user lookup.
export const createJwtMiddleware = ({
  verifyToken = defaultVerifyToken,
  findUserByEmail = defaultFindUserByEmail,
} = {}) => async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ success: false, message: "Access token is required" });
    }
    const token = authHeader.split(" ")[1];
    if (!token) {
      return res.status(401).json({ success: false, message: "Access token is required" });
    }
    const payload = await verifyToken(token);
    if (!payload?.email) {
      return res.status(401).json({ success: false, message: "Invalid token: email claim is missing" });
    }
    const user = await findUserByEmail(payload.email);
    if (!user) {
      return res.status(401).json({ success: false, message: "User for this token no longer exists" });
    }
    req.user = {
      id: String(user._id),
      email: user.email,
      name: user.name,
      image: user.image || null,
      phone: user.phone || null,
      role: user.role || "customer",
      isActive: user.isActive !== false,
    };
    return next();
  } catch (error) {
    if (error?.code === "AUTH_NOT_CONFIGURED") {
      return res.status(500).json({ success: false, message: "Server auth is not configured" });
    }
    return res.status(401).json({ success: false, message: "Invalid or expired token" });
  }
};

const jwtMiddleware = createJwtMiddleware();

// Deactivated accounts cannot use protected features. Applied to every
// protected route except GET /api/profile, so a deactivated user can
// still see their profile and the client can explain why.
export const requireActive = (req, res, next) => {
  if (req.user && req.user.isActive === false) {
    return res.status(403).json({
      success: false,
      message: "Your account has been deactivated. Please contact support.",
    });
  }
  return next();
};

// Role gate factory. Must run after jwtMiddleware.
export const requireRole = (...roles) => (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({ success: false, message: "Access token is required" });
  }
  if (!isRoleAllowed(req.user.role, roles)) {
    return res.status(403).json({
      success: false,
      message: "Forbidden: you do not have permission to perform this action",
    });
  }
  return next();
};

export default jwtMiddleware;
