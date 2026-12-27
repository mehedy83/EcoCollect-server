import { db } from "../config/db.js";
import { fail, parseObjectId, serialize, serializeMany } from "../lib/helpers.js";

// Public: active waste categories only (home, services, categories page).
export const getPublicCategories = async (req, res) => {
  const categories = await db
    .collection("categories")
    .find({ isActive: true })
    .sort({ createdAt: 1 })
    .toArray();
  res.json({ success: true, data: serializeMany(categories) });
};

export const getPublicCategoryById = async (req, res) => {
  const id = parseObjectId(req.params.id);
  if (!id) return fail(res, 404, "Category not found");
  const category = await db.collection("categories").findOne({ _id: id, isActive: true });
  if (!category) return fail(res, 404, "Category not found");
  res.json({ success: true, data: serialize(category) });
};

export const getPublicAreas = async (req, res) => {
  const areas = await db
    .collection("areas")
    .find({ isActive: true })
    .sort({ name: 1 })
    .toArray();
  res.json({ success: true, data: serializeMany(areas) });
};

export const getPublicCenters = async (req, res) => {
  const centers = await db
    .collection("recyclingCenters")
    .find({ isActive: true })
    .sort({ name: 1 })
    .toArray();
  res.json({ success: true, data: serializeMany(centers) });
};
