/**
 * Creates (or repairs) the initial Admin account directly in MongoDB.
 * Usage: npm run seed:admin   (reads ADMIN_NAME, ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_PHONE from server/.env)
 */
import { hashPassword } from "better-auth/crypto";
import { Types } from "mongoose";
import { connectDB, db } from "../config/db.js";
import { env } from "../config/env.js";
import mongoose from "mongoose";

async function main() {
  if (!env.admin.email || !env.admin.password) {
    throw new Error("ADMIN_EMAIL and ADMIN_PASSWORD must be set in server/.env");
  }
  if (env.admin.password.length < 8) {
    throw new Error("ADMIN_PASSWORD must be at least 8 characters long");
  }

  await connectDB();
  const users = db().collection("user");
  const accounts = db().collection("account");
  const email = env.admin.email.toLowerCase();
  const now = new Date();

  const existing = await users.findOne({ email });
  let userId: Types.ObjectId;

  if (existing) {
    userId = existing._id as Types.ObjectId;
    await users.updateOne(
      { _id: userId },
      {
        $set: {
          name: env.admin.name,
          role: "admin",
          isActive: true,
          emailVerified: true,
          phoneNumber: env.admin.phone || existing.phoneNumber || "",
          updatedAt: now,
        },
      }
    );
    console.log(`[seed:admin] existing account updated as admin: ${email}`);
  } else {
    userId = new Types.ObjectId();
    await users.insertOne({
      _id: userId,
      name: env.admin.name,
      email,
      emailVerified: true,
      image: null,
      phoneNumber: env.admin.phone || "",
      role: "admin",
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });
    console.log(`[seed:admin] admin account created: ${email}`);
  }

  // Ensure a credential (email + password) login exists for the admin
  const credential = await accounts.findOne({ userId, providerId: "credential" });
  const hashed = await hashPassword(env.admin.password);
  if (credential) {
    await accounts.updateOne({ _id: credential._id }, { $set: { password: hashed, updatedAt: now } });
    console.log("[seed:admin] password reset to the configured ADMIN_PASSWORD");
  } else {
    await accounts.insertOne({
      _id: new Types.ObjectId(),
      accountId: userId.toString(),
      providerId: "credential",
      userId,
      password: hashed,
      createdAt: now,
      updatedAt: now,
    });
    console.log("[seed:admin] credential login created");
  }

  console.log(`[seed:admin] done. Sign in at ${env.clientUrl}/login with ${email}`);
}

main()
  .catch((err) => {
    console.error("[seed:admin] failed:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect().catch(() => undefined);
  });
