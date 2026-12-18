import mongoose from "mongoose";
import { createApp } from "../dist/app.js";
import { connectDB } from "../dist/config/db.js";

const app = createApp();
let connecting = null;

async function ensureDB() {
  if (mongoose.connection.readyState === 1) return;
  if (!connecting) {
    connecting = connectDB().finally(() => {
      connecting = null;
    });
  }
  await connecting;
}

/**
 * Vercel serverless entry point.
 * Reuses the Express app from src/app.ts and keeps the MongoDB connection
 * warm across invocations in the same lambda container.
 */
export default async function handler(req, res) {
  try {
    await ensureDB();
  } catch (err) {
    console.error("[serverless] database connection failed:", err?.message || err);
  }
  return app(req, res);
}
