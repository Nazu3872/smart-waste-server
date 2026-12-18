import { Router } from "express";
import { z } from "zod";
import { ApiError, ok, validate } from "../lib/http.js";
import { requireAuth } from "../middleware/auth.js";
import { UserModel } from "../models/User.js";

export const meRouter = Router();

// GET /api/me — current user (fresh from DB)
meRouter.get("/", requireAuth, async (req, res) => {
  const user = await UserModel.findById(req.user!.id).lean();
  if (!user) throw new ApiError(404, "Account not found");
  ok(res, {
    id: String(user._id),
    name: user.name,
    email: user.email,
    role: user.role,
    image: user.image ?? null,
    phoneNumber: user.phoneNumber || "",
    isActive: user.isActive !== false,
    createdAt: user.createdAt,
  });
});

const updateMeSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters").max(80).optional(),
  phoneNumber: z
    .string()
    .trim()
    .regex(/^[0-9+\-\s()]{6,20}$/, "Please enter a valid phone number")
    .optional(),
  image: z.string().url("Profile image must be a valid URL").nullable().optional(),
});

// PATCH /api/me — update own profile (role & email can never be changed here)
meRouter.patch("/", requireAuth, async (req, res) => {
  const body = validate(updateMeSchema, req.body);
  const update: Record<string, unknown> = {};
  if (body.name !== undefined) update.name = body.name;
  if (body.phoneNumber !== undefined) update.phoneNumber = body.phoneNumber;
  if (body.image !== undefined) update.image = body.image;

  if (Object.keys(update).length === 0) throw new ApiError(400, "No valid fields to update");

  const user = await UserModel.findByIdAndUpdate(req.user!.id, { $set: update }, { new: true }).lean();
  if (!user) throw new ApiError(404, "Account not found");
  ok(res, {
    id: String(user._id),
    name: user.name,
    email: user.email,
    role: user.role,
    image: user.image ?? null,
    phoneNumber: user.phoneNumber || "",
    isActive: user.isActive !== false,
  });
});
