import "dotenv/config";

import express from "express";
import cors from "cors";
import { toNodeHandler } from "better-auth/node";

import { auth } from "./config/auth.js";
import { connectDB } from "./config/db.js";
import apiRoutes from "./routes/apiRoutes.js";
import { frontendOrigins } from "./lib/helpers.js";

const app = express();

// CORS: FRONTEND_URL may hold several comma-separated origins
// (deployed client + localhost).
const allowedOrigins = frontendOrigins();
app.use(
  cors({
    origin: allowedOrigins.length ? allowedOrigins : ["http://localhost:3000"],
    credentials: true,
  })
);

// BetterAuth handler (must come before body parsers)
app.all("/api/auth/*splat", toNodeHandler(auth));

// JSON for the API; urlencoded for SSLCommerz callbacks/IPN.
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use("/api", apiRoutes);

app.get("/", (req, res) => {
  res.send("EcoCollect API is running!");
});

app.use((req, res) => {
  res.status(404).json({ success: false, message: "Route not found" });
});

// eslint-disable-next-line no-unused-vars
app.use((error, req, res, next) => {
  console.error(error);
  res.status(error.status || 500).json({
    success: false,
    message: error.status === 400 ? "Invalid request body" : "Internal server error",
  });
});

const startServer = async () => {
  try {
    await connectDB();
    const PORT = process.env.PORT || 5000;
    app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
  } catch (error) {
    console.error("Server startup failed:", error);
    process.exit(1);
  }
};

startServer();
