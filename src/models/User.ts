import { Schema, model, type InferSchemaType, type HydratedDocument } from "mongoose";

/**
 * Mirrors the Better Auth `user` collection (Better Auth owns writes on signup).
 * Express reads it for role checks and updates `isActive` / profile fields.
 */
const userSchema = new Schema(
  {
    name: { type: String, required: true },
    email: { type: String, required: true, lowercase: true, index: true },
    emailVerified: { type: Boolean, default: false },
    image: { type: String, default: null },
    phoneNumber: { type: String, default: "" },
    role: { type: String, enum: ["customer", "operator", "admin"], default: "customer", index: true },
    isActive: { type: Boolean, default: true },
  },
  { collection: "user", timestamps: true, strict: false }
);

export type User = InferSchemaType<typeof userSchema>;
export type UserDoc = HydratedDocument<User>;

export const UserModel = model<User>("User", userSchema);
