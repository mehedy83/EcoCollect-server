import { MongoClient } from "mongodb";

// Placeholder URI keeps module imports (and unit tests) from crashing
// when env is not loaded yet; connectDB() fails loudly at startup if
// MONGODB_URI is really missing.
const uri = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017";
const client = new MongoClient(uri);
const db = client.db(process.env.DB_NAME || "ecocollect");

const connectDB = async () => {
  if (!process.env.MONGODB_URI) {
    throw new Error("MONGODB_URI environment variable is not set");
  }
  await client.connect();
  await Promise.all([
    db.collection("users").createIndex({ email: 1 }, { unique: true }),
    db.collection("users").createIndex({ role: 1 }),
    db.collection("categories").createIndex({ isActive: 1 }),
    db.collection("categories").createIndex({ name: 1 }),
    db.collection("areas").createIndex({ isActive: 1 }),
    db.collection("recyclingCenters").createIndex({ isActive: 1 }),
    // Unique request number + transaction id are the hard guarantees
    // behind request-number uniqueness and payment idempotency.
    db.collection("requests").createIndex({ requestNumber: 1 }, { unique: true }),
    db.collection("requests").createIndex({ customerId: 1 }),
    db.collection("requests").createIndex({ operatorId: 1 }),
    db.collection("requests").createIndex({ status: 1 }),
    db.collection("requests").createIndex({ paymentStatus: 1 }),
    db.collection("requests").createIndex({ areaId: 1 }),
    db.collection("requests").createIndex({ createdAt: -1 }),
    db.collection("transactions").createIndex({ tranId: 1 }, { unique: true }),
    db.collection("transactions").createIndex({ requestId: 1 }),
    db.collection("transactions").createIndex({ customerId: 1 }),
    db.collection("transactions").createIndex({ status: 1 }),
    db.collection("notifications").createIndex({ userId: 1, isRead: 1 }),
    db.collection("notifications").createIndex({ createdAt: -1 }),
  ]);
  console.log("MongoDB connected successfully");
};

const getDB = () => db;
export { client, db, connectDB, getDB };
