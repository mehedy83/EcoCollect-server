import { db } from "../config/db.js";

// In-app notifications. userId is always the user's _id as a string.
export const notifyUser = async (userId, { title, message, type, requestId = null }) => {
  if (!userId) return;
  await db.collection("notifications").insertOne({
    userId: String(userId),
    title,
    message,
    type,
    requestId: requestId ? String(requestId) : null,
    isRead: false,
    createdAt: new Date(),
  });
};

export const notifyUsers = async (userIds, payload) => {
  const unique = [...new Set((userIds || []).filter(Boolean).map(String))];
  await Promise.all(unique.map((id) => notifyUser(id, payload)));
};

export const notifyAdmins = async (payload) => {
  const admins = await db
    .collection("users")
    .find({ role: "admin", isActive: { $ne: false } }, { projection: { _id: 1 } })
    .toArray();
  await notifyUsers(admins.map((a) => a._id), payload);
};

// Notification failures must never break the main workflow.
export const safeNotify = async (fn) => {
  try {
    await fn();
  } catch (error) {
    console.error("Notification failed:", error.message);
  }
};
