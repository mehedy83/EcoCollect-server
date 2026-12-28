import crypto from "node:crypto";

import { db } from "../config/db.js";
import { fail, parseObjectId, serialize, serializeMany, serializeUser } from "../lib/helpers.js";
import { isValidUrl } from "../lib/validate.js";

// ---------- Profile (any role; role/email immutable) ----------
export const getProfile = async (req, res) => {
  const user = await db.collection("users").findOne({ email: req.user.email });
  if (!user) return fail(res, 404, "Profile not found");
  res.json({ success: true, data: serializeUser(user) });
};

export const updateProfile = async (req, res) => {
  const { name, phone, image } = req.body || {};
  const update = {};
  if (name !== undefined) {
    if (typeof name !== "string" || !name.trim()) return fail(res, 400, "Name cannot be empty");
    update.name = name.trim();
  }
  if (phone !== undefined) {
    if (phone !== null && typeof phone !== "string") return fail(res, 400, "Phone must be text");
    update.phone = phone ? phone.trim() : null;
  }
  if (image !== undefined) {
    if (image && !isValidUrl(image)) return fail(res, 400, "Image must be a valid URL");
    update.image = image || null;
  }
  // role / email / isActive in the body are deliberately ignored.
  if (Object.keys(update).length === 0) return fail(res, 400, "Nothing to update");
  update.updatedAt = new Date();
  const user = await db.collection("users").findOneAndUpdate(
    { email: req.user.email },
    { $set: update },
    { returnDocument: "after" }
  );
  res.json({ success: true, message: "Profile updated", data: serializeUser(user) });
};

// ---------- Notifications ----------
export const getNotifications = async (req, res) => {
  const notifications = await db
    .collection("notifications")
    .find({ userId: req.user.id })
    .sort({ createdAt: -1 })
    .limit(100)
    .toArray();
  const unreadCount = notifications.filter((n) => !n.isRead).length;
  res.json({ success: true, data: serializeMany(notifications), unreadCount });
};

export const markNotificationRead = async (req, res) => {
  const id = parseObjectId(req.params.id);
  if (!id) return fail(res, 404, "Notification not found");
  const result = await db
    .collection("notifications")
    .updateOne({ _id: id, userId: req.user.id }, { $set: { isRead: true } });
  if (result.matchedCount === 0) return fail(res, 404, "Notification not found");
  res.json({ success: true, message: "Notification marked as read" });
};

export const markAllNotificationsRead = async (req, res) => {
  await db
    .collection("notifications")
    .updateMany({ userId: req.user.id, isRead: false }, { $set: { isRead: true } });
  res.json({ success: true, message: "All notifications marked as read" });
};

// ---------- Cloudinary signed upload ----------
// Client uploads directly to Cloudinary with this signature; the API
// secret never leaves the server.
export const cloudinarySignature = async (req, res) => {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;
  if (!cloudName || !apiKey || !apiSecret) {
    return fail(res, 503, "Image upload is not configured on the server yet");
  }
  const timestamp = Math.floor(Date.now() / 1000);
  const folder = process.env.CLOUDINARY_FOLDER || "ecocollect";
  const toSign = `folder=${folder}&timestamp=${timestamp}`;
  const signature = crypto.createHash("sha1").update(toSign + apiSecret).digest("hex");
  res.json({
    success: true,
    data: { signature, timestamp, apiKey, cloudName, folder },
    signature, timestamp, apiKey, cloudName, folder,
  });
};

// ---------- Gemini AI waste assistant (public, length-limited) ----------
const SYSTEM_INSTRUCTION = `You are Eco, the friendly waste-management assistant for EcoCollect, a smart waste collection and recycling platform in Dhaka, Bangladesh.
Help users understand waste categories (plastic, paper & cardboard, glass, metal, e-waste, organic), suggest which category their waste belongs to, explain how materials are recycled, explain EcoCollect's process (customer requests pickup, admin approves and assigns an operator, operator schedules and collects, customer pays the per-kg fee online, waste is sorted into recyclable and non-recyclable and recycled), and give waste-reduction tips.
Never invent collection records, payment information, prices for a specific request, or platform statistics. If asked about a specific request or payment, tell the user to check their dashboard. Keep answers short, clear and helpful.`;

export const aiChat = async (req, res) => {
  const { message, history } = req.body || {};
  if (typeof message !== "string" || !message.trim()) {
    return fail(res, 400, "Message is required");
  }
  if (message.length > 1000) {
    return fail(res, 400, "Message is too long (maximum 1000 characters)");
  }
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(503).json({
      success: false,
      message: "AI assistant is not configured on the server yet",
      reply:
        "Sorry, the AI assistant is not available right now. You can still explore our waste categories and request a pickup from your dashboard.",
    });
  }
  const model = process.env.GEMINI_MODEL || "gemini-3.6-flash";
  const contents = [];
  if (Array.isArray(history)) {
    for (const turn of history.slice(-10)) {
      const text = typeof turn?.content === "string" ? turn.content : turn?.text;
      if (typeof text !== "string" || !text.trim()) continue;
      contents.push({
        role: turn.role === "assistant" || turn.role === "model" ? "model" : "user",
        parts: [{ text: text.slice(0, 1000) }],
      });
    }
  }
  contents.push({ role: "user", parts: [{ text: message.trim() }] });

  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
          contents,
          generationConfig: { temperature: 0.7, maxOutputTokens: 600 },
        }),
      }
    );
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      console.error("Gemini error:", response.status, data?.error?.message || "");
      return res.status(502).json({
        success: false,
        message: "AI assistant is temporarily unavailable",
        reply: "Sorry, I could not answer that right now. Please try again in a moment.",
      });
    }
    const reply = (data?.candidates?.[0]?.content?.parts || [])
      .map((p) => p.text || "")
      .join("")
      .trim();
    if (!reply) {
      return res.status(502).json({
        success: false,
        message: "AI assistant returned an empty response",
        reply: "Sorry, I could not answer that right now. Please try again.",
      });
    }
    res.json({ success: true, reply, data: { reply } });
  } catch (error) {
    console.error("Gemini request failed:", error.message);
    res.status(502).json({
      success: false,
      message: "AI assistant is temporarily unavailable",
      reply: "Sorry, I could not answer that right now. Please try again in a moment.",
    });
  }
};
