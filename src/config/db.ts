import mongoose from "mongoose";
import { env } from "./env.js";

export async function connectDB(): Promise<void> {
  if (!env.mongoUri) {
    throw new Error("MONGODB_URI is not set. Add it to server/.env");
  }
  mongoose.set("strictQuery", true);
  await mongoose.connect(env.mongoUri, env.mongoDb ? { dbName: env.mongoDb } : {});
  console.log(`[db] connected to MongoDB (${mongoose.connection.name})`);
}

export function db() {
  if (!mongoose.connection.db) throw new Error("Database not connected");
  return mongoose.connection.db;
}
