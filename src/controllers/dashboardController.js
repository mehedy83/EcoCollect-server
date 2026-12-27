import { db } from "../config/db.js";
import { serializeMany } from "../lib/helpers.js";
import { round2 } from "../lib/workflow.js";

// All dashboard statistics come from MongoDB aggregation pipelines
// over real records (Challenge 3).

const statusCounts = async (match) => {
  const rows = await db.collection("requests").aggregate([
    { $match: match },
    { $group: { _id: "$status", count: { $sum: 1 } } },
  ]).toArray();
  const counts = {};
  for (const row of rows) counts[row._id] = row.count;
  return counts;
};

const wasteTotals = async (match) => {
  const [row] = await db.collection("requests").aggregate([
    { $match: match },
    { $unwind: "$items" },
    {
      $group: {
        _id: null,
        collectedKg: { $sum: { $ifNull: ["$items.actualKg", 0] } },
        recyclableKg: { $sum: { $ifNull: ["$items.recyclableKg", 0] } },
        nonRecyclableKg: { $sum: { $ifNull: ["$items.nonRecyclableKg", 0] } },
      },
    },
  ]).toArray();
  return {
    collectedKg: round2(row?.collectedKg || 0),
    recyclableKg: round2(row?.recyclableKg || 0),
    nonRecyclableKg: round2(row?.nonRecyclableKg || 0),
  };
};

// GET /api/dashboard/customer
export const customerDashboard = async (req, res) => {
  const match = { customerId: req.user.id };
  const [counts, waste, paid, recent] = await Promise.all([
    statusCounts(match),
    wasteTotals(match),
    db.collection("transactions").aggregate([
      { $match: { customerId: req.user.id, status: "SUCCESS" } },
      { $group: { _id: null, total: { $sum: "$amount" }, count: { $sum: 1 } } },
    ]).toArray(),
    db.collection("requests").find(match).sort({ createdAt: -1 }).limit(5).toArray(),
  ]);
  const totalRequests = Object.values(counts).reduce((s, n) => s + n, 0);
  res.json({
    success: true,
    data: {
      cards: {
        totalRequests,
        pendingRequests: counts.REQUESTED || 0,
        scheduledPickups: counts.SCHEDULED || 0,
        completedCollections: counts.COMPLETED || 0,
        totalWasteCollected: waste.collectedKg,
        totalAmountPaid: round2(paid[0]?.total || 0),
      },
      statusCounts: counts,
      statusDistribution: Object.entries(counts).map(([status, count]) => ({ status, count })),
      recentRequests: serializeMany(recent),
    },
  });
};

// GET /api/dashboard/operator
export const operatorDashboard = async (req, res) => {
  const match = { operatorId: req.user.id };
  const [counts, waste, categoryDistribution, monthly] = await Promise.all([
    statusCounts(match),
    wasteTotals(match),
    db.collection("requests").aggregate([
      { $match: match },
      { $unwind: "$items" },
      {
        $group: {
          _id: "$items.categoryName",
          collectedKg: { $sum: { $ifNull: ["$items.actualKg", 0] } },
          estimatedKg: { $sum: { $ifNull: ["$items.estimatedKg", 0] } },
          requests: { $sum: 1 },
        },
      },
      { $sort: { collectedKg: -1 } },
    ]).toArray(),
    db.collection("requests").aggregate([
      { $match: match },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } },
          requests: { $sum: 1 },
          collectedKg: { $sum: { $ifNull: ["$totalActualKg", 0] } },
        },
      },
      { $sort: { _id: 1 } },
    ]).toArray(),
  ]);
  const totalAssigned = Object.values(counts).reduce((s, n) => s + n, 0);
  res.json({
    success: true,
    data: {
      cards: {
        totalAssigned,
        newAssigned: counts.APPROVED || 0,
        scheduledPickups: counts.SCHEDULED || 0,
        collectedRequests:
          (counts.COLLECTED || 0) + (counts.AWAITING_PAYMENT || 0) +
          (counts.PAID || 0) + (counts.COMPLETED || 0),
        completedRequests: counts.COMPLETED || 0,
        totalCollectedKg: waste.collectedKg,
      },
      statusCounts: counts,
      statusDistribution: Object.entries(counts).map(([status, count]) => ({ status, count })),
      categoryDistribution: categoryDistribution.map((r) => ({
        category: r._id,
        collectedKg: round2(r.collectedKg),
        estimatedKg: round2(r.estimatedKg),
        requests: r.requests,
      })),
      monthlyCollections: monthly.map((r) => ({
        month: r._id, requests: r.requests, collectedKg: round2(r.collectedKg),
      })),
      waste,
    },
  });
};

// GET /api/dashboard/admin — 9 cards + chart aggregations
export const adminDashboard = async (req, res) => {
  const [
    userCounts, counts, waste, revenue,
    monthlyRequests, monthlyRevenue, categoryDistribution,
    areaWise, centerPerformance, recent,
  ] = await Promise.all([
    db.collection("users").aggregate([
      { $group: { _id: "$role", count: { $sum: 1 } } },
    ]).toArray(),
    statusCounts({}),
    wasteTotals({}),
    db.collection("transactions").aggregate([
      { $match: { status: "SUCCESS" } },
      { $group: { _id: null, total: { $sum: "$amount" }, count: { $sum: 1 } } },
    ]).toArray(),
    db.collection("requests").aggregate([
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } },
          requests: { $sum: 1 },
          collectedKg: { $sum: { $ifNull: ["$totalActualKg", 0] } },
        },
      },
      { $sort: { _id: 1 } },
    ]).toArray(),
    db.collection("transactions").aggregate([
      { $match: { status: "SUCCESS" } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } },
          revenue: { $sum: "$amount" },
          transactions: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]).toArray(),
    db.collection("requests").aggregate([
      { $unwind: "$items" },
      {
        $group: {
          _id: "$items.categoryName",
          collectedKg: { $sum: { $ifNull: ["$items.actualKg", 0] } },
          recyclableKg: { $sum: { $ifNull: ["$items.recyclableKg", 0] } },
          nonRecyclableKg: { $sum: { $ifNull: ["$items.nonRecyclableKg", 0] } },
          requests: { $sum: 1 },
        },
      },
      { $sort: { collectedKg: -1 } },
    ]).toArray(),
    db.collection("requests").aggregate([
      {
        $group: {
          _id: "$areaName",
          requests: { $sum: 1 },
          collectedKg: { $sum: { $ifNull: ["$totalActualKg", 0] } },
          completed: { $sum: { $cond: [{ $eq: ["$status", "COMPLETED"] }, 1, 0] } },
        },
      },
      { $sort: { requests: -1 } },
    ]).toArray(),
    db.collection("requests").aggregate([
      { $match: { recyclingCenterId: { $ne: null } } },
      { $unwind: "$items" },
      {
        $group: {
          _id: "$recyclingCenterName",
          requests: { $addToSet: "$_id" },
          recyclableKg: { $sum: { $ifNull: ["$items.recyclableKg", 0] } },
          nonRecyclableKg: { $sum: { $ifNull: ["$items.nonRecyclableKg", 0] } },
        },
      },
      {
        $project: {
          _id: 0,
          center: "$_id",
          requests: { $size: "$requests" },
          recyclableKg: 1,
          nonRecyclableKg: 1,
        },
      },
      { $sort: { recyclableKg: -1 } },
    ]).toArray(),
    db.collection("requests").find({}).sort({ createdAt: -1 }).limit(5).toArray(),
  ]);

  const roles = {};
  for (const row of userCounts) roles[row._id] = row.count;
  const totalRequests = Object.values(counts).reduce((s, n) => s + n, 0);

  res.json({
    success: true,
    data: {
      cards: {
        totalCustomers: roles.customer || 0,
        totalOperators: roles.operator || 0,
        totalRequests,
        pendingRequests: counts.REQUESTED || 0,
        scheduledPickups: counts.SCHEDULED || 0,
        completedRequests: counts.COMPLETED || 0,
        totalWasteCollected: waste.collectedKg,
        totalRecycledWaste: waste.recyclableKg,
        totalRevenue: round2(revenue[0]?.total || 0),
      },
      statusCounts: counts,
      charts: {
        monthlyRequests: monthlyRequests.map((r) => ({
          month: r._id, requests: r.requests, collectedKg: round2(r.collectedKg),
        })),
        monthlyRevenue: monthlyRevenue.map((r) => ({
          month: r._id, revenue: round2(r.revenue), transactions: r.transactions,
        })),
        categoryDistribution: categoryDistribution.map((r) => ({
          category: r._id,
          collectedKg: round2(r.collectedKg),
          recyclableKg: round2(r.recyclableKg),
          nonRecyclableKg: round2(r.nonRecyclableKg),
          requests: r.requests,
        })),
        recycledVsNonRecycled: [
          { name: "Recyclable", value: waste.recyclableKg },
          { name: "Non-recyclable", value: waste.nonRecyclableKg },
        ],
        statusDistribution: Object.entries(counts).map(([status, count]) => ({ status, count })),
        areaWise: areaWise.map((r) => ({
          area: r._id || "Unknown",
          requests: r.requests,
          collectedKg: round2(r.collectedKg),
          completed: r.completed,
        })),
        recyclingCenterPerformance: centerPerformance.map((r) => ({
          center: r.center,
          requests: r.requests,
          recyclableKg: round2(r.recyclableKg),
          nonRecyclableKg: round2(r.nonRecyclableKg),
        })),
      },
      recentRequests: serializeMany(recent),
    },
  });
};
