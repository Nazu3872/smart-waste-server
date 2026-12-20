import { Router } from "express";
import { hashPassword } from "better-auth/crypto";
import { Types } from "mongoose";
import { z } from "zod";
import { db } from "../config/db.js";
import {
  PAYMENT_STATUSES,
  PRE_COLLECTION_STATUSES,
  REQUEST_STATUSES,
  type RequestStatus,
} from "../lib/constants.js";
import { deleteImage } from "../lib/images.js";
import { ApiError, escapeRegex, ok, paginated, parsePagination, round2, validate } from "../lib/http.js";
import { notify } from "../lib/notify.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { CategoryModel } from "../models/Category.js";
import { CollectionRequestModel } from "../models/CollectionRequest.js";
import { PaymentModel } from "../models/Payment.js";
import { RecyclingCenterModel } from "../models/RecyclingCenter.js";
import { ServiceAreaModel } from "../models/ServiceArea.js";
import { UserModel } from "../models/User.js";

export const adminRouter = Router();
adminRouter.use(requireAuth, requireRole("admin"));

const oid = (id: string | Types.ObjectId) => new Types.ObjectId(String(id));

function validId(id: string, label = "Record"): string {
  if (!Types.ObjectId.isValid(id)) throw new ApiError(404, `${label} not found`);
  return id;
}

function isActiveFilter(value: string): boolean | undefined {
  if (value === "active" || value === "true") return true;
  if (value === "inactive" || value === "false") return false;
  return undefined;
}

/** Last `count` months (including the current one) as UTC keys `YYYY-MM`. */
function lastMonths(count: number): { key: string; label: string }[] {
  const now = new Date();
  const out: { key: string; label: string }[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    out.push({
      key: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`,
      label: d.toLocaleString("en-US", { month: "short", timeZone: "UTC" }),
    });
  }
  return out;
}

function serializeUser(u: Record<string, unknown>) {
  return {
    id: String(u._id),
    name: u.name,
    email: u.email,
    phoneNumber: u.phoneNumber || "",
    image: u.image ?? null,
    role: u.role,
    isActive: u.isActive !== false,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
    ...(typeof u.totalAssigned === "number"
      ? { totalAssigned: u.totalAssigned, activeAssigned: u.activeAssigned, completedAssigned: u.completedAssigned }
      : {}),
  };
}

const emailField = z.string().trim().toLowerCase().regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "Please enter a valid email address");
const phoneField = z
  .string()
  .trim()
  .regex(/^$|^[0-9+\-\s()]{6,20}$/, "Please enter a valid phone number");
const examplesField = z.preprocess(
  (v) => {
    if (typeof v === "string") {
      return v
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
    if (Array.isArray(v)) {
      return v.map((s) => String(s).trim()).filter(Boolean);
    }
    return v;
  },
  z.array(z.string().max(60, "Each example must be 60 characters or fewer")).max(25, "Maximum 25 examples allowed")
);
const priceField = z.preprocess(
  (v) => (v === "" || v === null ? undefined : v),
  z.coerce.number({ error: "Price per kg is required" }).min(0, "Price per kg cannot be negative").max(100000, "Price per kg looks too large")
);

// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
// 1. DASHBOARD â€” 9 cards + charts + aggregations
// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
adminRouter.get("/dashboard", async (_req, res) => {
  const [
    statusAgg,
    paymentStatusAgg,
    totalCustomers,
    totalOperators,
    activeOperators,
    totalCategories,
    activeCategories,
    totalAreas,
    activeAreas,
    allCenters,
    wasteAgg,
    revenueAgg,
    wasteByCategory,
    monthlyWasteAgg,
    monthlyRevenueAgg,
    areaAgg,
    areaRevenueAgg,
    centerAgg,
    recentRequests,
  ] = await Promise.all([
    CollectionRequestModel.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
    CollectionRequestModel.aggregate([{ $group: { _id: "$paymentStatus", count: { $sum: 1 } } }]),
    UserModel.countDocuments({ role: "customer" }),
    UserModel.countDocuments({ role: "operator" }),
    UserModel.countDocuments({ role: "operator", isActive: { $ne: false } }),
    CategoryModel.countDocuments({}),
    CategoryModel.countDocuments({ isActive: true }),
    ServiceAreaModel.countDocuments({}),
    ServiceAreaModel.countDocuments({ isActive: true }),
    RecyclingCenterModel.find({}, { name: 1, city: 1, isActive: 1 }).lean(),
    CollectionRequestModel.aggregate([
      { $unwind: "$items" },
      {
        $group: {
          _id: null,
          estimatedWeight: { $sum: "$items.estimatedWeight" },
          actualWeight: { $sum: { $ifNull: ["$items.actualWeight", 0] } },
          recyclableWeight: { $sum: { $ifNull: ["$items.recycling.recyclableWeight", 0] } },
          nonRecyclableWeight: { $sum: { $ifNull: ["$items.recycling.nonRecyclableWeight", 0] } },
        },
      },
    ]),
    PaymentModel.aggregate([
      { $match: { status: "PAID" } },
      { $group: { _id: null, total: { $sum: "$amount" }, count: { $sum: 1 } } },
    ]),
    CollectionRequestModel.aggregate([
      { $unwind: "$items" },
      {
        $group: {
          _id: "$items.categoryName",
          unitPrice: { $first: "$items.unitPrice" },
          estimatedWeight: { $sum: "$items.estimatedWeight" },
          actualWeight: { $sum: { $ifNull: ["$items.actualWeight", 0] } },
          itemsCount: { $sum: 1 },
          requests: { $addToSet: "$_id" },
        },
      },
      {
        $project: {
          _id: 0,
          name: "$_id",
          unitPrice: 1,
          estimatedWeight: { $round: ["$estimatedWeight", 2] },
          actualWeight: { $round: ["$actualWeight", 2] },
          itemsCount: 1,
          requests: { $size: "$requests" },
        },
      },
      { $sort: { actualWeight: -1, requests: -1 } },
    ]),
    CollectionRequestModel.aggregate([
      { $match: { "collection.collectedAt": { $ne: null } } },
      { $unwind: "$items" },
      { $match: { "items.actualWeight": { $gt: 0 } } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m", date: { $ifNull: ["$collection.collectedAt", "$createdAt"] }, timezone: "UTC" } },
          weight: { $sum: "$items.actualWeight" },
          requests: { $addToSet: "$_id" },
        },
      },
      { $project: { _id: 0, key: "$_id", weight: { $round: ["$weight", 2] }, requests: { $size: "$requests" } } },
    ]),
    PaymentModel.aggregate([
      { $match: { status: "PAID" } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m", date: { $ifNull: ["$paidAt", "$createdAt"] }, timezone: "UTC" } },
          revenue: { $sum: "$amount" },
          payments: { $sum: 1 },
        },
      },
      { $project: { _id: 0, key: "$_id", revenue: { $round: ["$revenue", 2] }, payments: 1 } },
    ]),
    CollectionRequestModel.aggregate([
      {
        $group: {
          _id: "$pickup.area",
          areaName: { $first: "$pickup.areaName" },
          city: { $first: "$pickup.city" },
          totalRequests: { $sum: 1 },
          completed: { $sum: { $cond: [{ $eq: ["$status", "COMPLETED"] }, 1, 0] } },
          inProgress: {
            $sum: {
              $cond: [
                {
                  $in: [
                    "$status",
                    ["REQUESTED", "APPROVED", "SCHEDULED", "COLLECTED", "AWAITING_PAYMENT", "PAID"],
                  ],
                },
                1,
                0,
              ],
            },
          },
          cancelled: { $sum: { $cond: [{ $in: ["$status", ["CANCELLED", "REJECTED"]] }, 1, 0] } },
          totalWaste: {
            $sum: {
              $sum: {
                $map: {
                  input: { $ifNull: ["$items", []] },
                  as: "it",
                  in: { $ifNull: ["$$it.actualWeight", 0] },
                },
              },
            },
          },
          totalEstimatedFee: { $sum: "$estimatedFee" },
          totalFinalFee: { $sum: { $ifNull: ["$finalFee", 0] } },
        },
      },
      {
        $project: {
          _id: 0,
          areaId: "$_id",
          areaName: 1,
          city: 1,
          totalRequests: 1,
          completed: 1,
          inProgress: 1,
          cancelled: 1,
          totalWaste: { $round: ["$totalWaste", 2] },
          totalEstimatedFee: { $round: ["$totalEstimatedFee", 2] },
          totalFinalFee: { $round: ["$totalFinalFee", 2] },
        },
      },
      { $sort: { totalRequests: -1, areaName: 1 } },
    ]),
    PaymentModel.aggregate([
      { $match: { status: "PAID" } },
      { $lookup: { from: "collectionrequests", localField: "request", foreignField: "_id", as: "req" } },
      { $unwind: "$req" },
      { $group: { _id: "$req.pickup.area", revenue: { $sum: "$amount" }, paidPayments: { $sum: 1 } } },
    ]),
    CollectionRequestModel.aggregate([
      { $unwind: "$items" },
      { $match: { "items.recycling.status": "PROCESSED", "items.recycling.recyclingCenter": { $ne: null } } },
      {
        $group: {
          _id: "$items.recycling.recyclingCenter",
          centerName: { $first: "$items.recycling.recyclingCenterName" },
          processedItems: { $sum: 1 },
          recyclableWeight: { $sum: { $ifNull: ["$items.recycling.recyclableWeight", 0] } },
          nonRecyclableWeight: { $sum: { $ifNull: ["$items.recycling.nonRecyclableWeight", 0] } },
          requests: { $addToSet: "$_id" },
        },
      },
      {
        $project: {
          _id: 0,
          centerId: "$_id",
          centerName: 1,
          processedItems: 1,
          recyclableWeight: { $round: ["$recyclableWeight", 2] },
          nonRecyclableWeight: { $round: ["$nonRecyclableWeight", 2] },
          totalWeight: { $round: [{ $add: ["$recyclableWeight", "$nonRecyclableWeight"] }, 2] },
          requests: { $size: "$requests" },
        },
      },
      { $sort: { totalWeight: -1 } },
    ]),
    CollectionRequestModel.find({})
      .sort({ createdAt: -1 })
      .limit(6)
      .select("requestNumber status paymentStatus estimatedFee finalFee pickup createdAt customer assignedOperator")
      .populate("customer", "name email")
      .populate("assignedOperator", "name email")
      .lean(),
  ]);

  const counts: Record<string, number> = {};
  for (const row of statusAgg) counts[row._id as string] = row.count as number;
  const payCounts: Record<string, number> = {};
  for (const row of paymentStatusAgg) payCounts[row._id as string] = row.count as number;

  const totalRequests = statusAgg.reduce((sum, r) => sum + (r.count as number), 0);
  const waste = (wasteAgg[0] || { estimatedWeight: 0, actualWeight: 0, recyclableWeight: 0, nonRecyclableWeight: 0 }) as {
    estimatedWeight: number;
    actualWeight: number;
    recyclableWeight: number;
    nonRecyclableWeight: number;
  };
  const revenue = { total: round2(revenueAgg[0]?.total || 0), count: (revenueAgg[0]?.count as number) || 0 };

  const cards = {
    totalRequests,
    pendingApproval: counts.REQUESTED || 0,
    activePickups: (counts.APPROVED || 0) + (counts.SCHEDULED || 0),
    scheduledPickups: counts.SCHEDULED || 0,
    awaitingPayment: counts.AWAITING_PAYMENT || 0,
    completedRequests: counts.COMPLETED || 0,
    totalCustomers,
    totalOperators,
    activeOperators,
    totalWasteCollected: round2(waste.actualWeight || 0),
    totalRecycledWaste: round2(waste.recyclableWeight || 0),
    totalRevenue: revenue.total,
  };

  const recyclableWeight = round2(waste.recyclableWeight || 0);
  const nonRecyclableWeight = round2(waste.nonRecyclableWeight || 0);
  const unprocessedWeight = round2(Math.max(0, (waste.actualWeight || 0) - recyclableWeight - nonRecyclableWeight));

  const months = lastMonths(6);
  const wasteMap = new Map(monthlyWasteAgg.map((m) => [m.key as string, m as { weight: number; requests: number }]));
  const revenueMap = new Map(monthlyRevenueAgg.map((m) => [m.key as string, m as { revenue: number; payments: number }]));

  const monthlyWaste = months.map((m) => ({
    month: m.label,
    key: m.key,
    weight: round2(wasteMap.get(m.key)?.weight || 0),
    requests: wasteMap.get(m.key)?.requests || 0,
  }));
  const monthlyRevenue = months.map((m) => ({
    month: m.label,
    key: m.key,
    revenue: round2(revenueMap.get(m.key)?.revenue || 0),
    payments: revenueMap.get(m.key)?.payments || 0,
  }));

  // Merge area revenue
  const areaRevMap = new Map(areaRevenueAgg.map((a) => [String(a._id), a as { revenue: number; paidPayments: number }]));
  const areaWise = areaAgg.map((a) => ({
    ...a,
    revenue: round2(areaRevMap.get(String(a.areaId))?.revenue || 0),
    paidPayments: areaRevMap.get(String(a.areaId))?.paidPayments || 0,
  }));

  // Recycling center performance (include centers with no processing yet)
  const centerMap = new Map(centerAgg.map((c) => [String(c.centerId), c]));
  const recyclingCenterPerformance = allCenters
    .map((c) => {
      const perf = centerMap.get(String(c._id));
      return {
        centerId: String(c._id),
        centerName: c.name,
        city: c.city || "",
        isActive: c.isActive !== false,
        processedItems: perf?.processedItems || 0,
        requests: perf?.requests || 0,
        recyclableWeight: perf?.recyclableWeight || 0,
        nonRecyclableWeight: perf?.nonRecyclableWeight || 0,
        totalWeight: perf?.totalWeight || 0,
      };
    })
    .sort((a, b) => b.totalWeight - a.totalWeight);

  const statusDistribution = REQUEST_STATUSES.map((status) => ({ status, count: counts[status] || 0 }));
  const paymentDistribution = PAYMENT_STATUSES.map((status) => ({ status, count: payCounts[status] || 0 }));

  const recyclableVsNonRecyclable = [
    { name: "Recyclable", value: recyclableWeight },
    { name: "Non-recyclable", value: nonRecyclableWeight },
    { name: "Not yet processed", value: unprocessedWeight },
  ];

  ok(res, {
    cards,
    extra: {
      totalOperators,
      totalCategories,
      activeCategories,
      totalAreas,
      activeAreas,
      totalCenters: allCenters.length,
      activeCenters: allCenters.filter((c) => c.isActive !== false).length,
      recyclableWeight,
      nonRecyclableWeight,
      unprocessedWeight,
      paidRequests: counts.PAID || 0,
      cancelledOrRejected: (counts.CANCELLED || 0) + (counts.REJECTED || 0),
      totalEstimatedWeight: round2(waste.estimatedWeight || 0),
      totalPayments: revenue.count,
    },
    charts: {
      wasteByCategory,
      recyclableVsNonRecyclable,
      monthlyWaste,
      monthlyRevenue,
      areaWise,
      recyclingCenterPerformance,
      statusDistribution,
      paymentDistribution,
    },
    areaWise,
    recyclingCenterPerformance,
    statusDistribution,
    paymentDistribution,
    recentRequests,
  });
});

// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
// 2. CATEGORIES
// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
const categorySchema = z.object({
  name: z.string().trim().min(2, "Category name must be at least 2 characters").max(80),
  description: z.string().trim().min(5, "Description must be at least 5 characters").max(1000),
  image: z.string().trim().url("Category image is required and must be a valid URL"),
  imagePublicId: z.string().trim().max(300).optional().default(""),
  pricePerKg: priceField,
  acceptedExamples: examplesField.optional().default([]),
  isActive: z.boolean().optional().default(true),
});
const categoryUpdateSchema = categorySchema.partial();

async function assertUniqueCategoryName(name: string, excludeId?: string) {
  const filter: Record<string, unknown> = { name: { $regex: `^${escapeRegex(name)}$`, $options: "i" } };
  if (excludeId) filter._id = { $ne: excludeId };
  const existing = await CategoryModel.exists(filter);
  if (existing) throw new ApiError(409, `A category named "${name}" already exists.`);
}

adminRouter.get("/categories", async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>, 8, 100);
  const search = String(req.query.search || "").trim();
  const active = isActiveFilter(String(req.query.status || ""));
  const sort = String(req.query.sort || "newest");

  const filter: Record<string, unknown> = {};
  if (active !== undefined) filter.isActive = active;
  if (search) {
    const rx = { $regex: escapeRegex(search), $options: "i" };
    filter.$or = [{ name: rx }, { description: rx }, { acceptedExamples: rx }];
  }

  const sortMap: Record<string, Record<string, 1 | -1>> = {
    newest: { createdAt: -1 },
    oldest: { createdAt: 1 },
    name_asc: { name: 1 },
    name_desc: { name: -1 },
    price_high: { pricePerKg: -1 },
    price_low: { pricePerKg: 1 },
  };

  const [items, total] = await Promise.all([
    CategoryModel.aggregate([
      { $match: filter },
      { $lookup: { from: "collectionrequests", localField: "_id", foreignField: "items.category", as: "usage" } },
      { $addFields: { usageCount: { $size: "$usage" } } },
      { $project: { usage: 0 } },
      { $sort: sortMap[sort] || sortMap.newest },
      { $skip: skip },
      { $limit: limit },
    ]),
    CategoryModel.countDocuments(filter),
  ]);

  res.json({ success: true, ...paginated(items, total, page, limit) });
});

adminRouter.post("/categories", async (req, res) => {
  const body = validate(categorySchema, req.body);
  await assertUniqueCategoryName(body.name);
  const category = await CategoryModel.create(body);
  ok(res, category, 201);
});

adminRouter.get("/categories/:id", async (req, res) => {
  const { id } = req.params;
  validId(id, "Category");
  const category = await CategoryModel.findById(id).lean();
  if (!category) throw new ApiError(404, "Category not found");
  const usageCount = await CollectionRequestModel.countDocuments({ "items.category": id });
  ok(res, { ...category, usageCount });
});

adminRouter.patch("/categories/:id", async (req, res) => {
  const { id } = req.params;
  validId(id, "Category");
  const body = validate(categoryUpdateSchema, req.body);

  const existing = await CategoryModel.findById(id);
  if (!existing) throw new ApiError(404, "Category not found");

  if (body.name !== undefined) await assertUniqueCategoryName(body.name, id);

  const oldPublicId = existing.imagePublicId;
  const oldImage = existing.image;
  const update: Record<string, unknown> = {};
  for (const key of ["name", "description", "image", "imagePublicId", "pricePerKg", "acceptedExamples", "isActive"] as const) {
    if (body[key] !== undefined) update[key] = body[key];
  }
  if (Object.keys(update).length === 0) throw new ApiError(400, "No valid fields to update");

  // If a new image was uploaded, clean up the previous Cloudinary asset (best-effort)
  const imageChanged = body.image !== undefined && body.image !== oldImage;
  if (imageChanged && body.imagePublicId === undefined) {
    update.imagePublicId = "";
  }

  const category = await CategoryModel.findByIdAndUpdate(id, { $set: update }, { new: true }).lean();
  if (!category) throw new ApiError(404, "Category not found");

  if (imageChanged && oldPublicId) {
    await deleteImage(oldPublicId);
  }

  ok(res, category);
});

adminRouter.delete("/categories/:id", async (req, res) => {
  const { id } = req.params;
  validId(id, "Category");

  const existing = await CategoryModel.findById(id);
  if (!existing) throw new ApiError(404, "Category not found");

  const usageCount = await CollectionRequestModel.countDocuments({ "items.category": id });
  if (usageCount > 0) {
    // Used by existing requests â†’ deactivate instead of deleting (preserves history)
    const category = await CategoryModel.findByIdAndUpdate(id, { $set: { isActive: false } }, { new: true }).lean();
    ok(res, {
      action: "deactivated",
      category,
      message: `"${existing.name}" is used by ${usageCount} request(s), so it was deactivated instead of deleted. It is now hidden from the public site and new requests.`,
    });
    return;
  }

  await CategoryModel.findByIdAndDelete(id);
  await deleteImage(existing.imagePublicId);
  ok(res, {
    action: "deleted",
    category: null,
    message: `"${existing.name}" was permanently deleted.`,
  });
});

// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
// 3. OPERATORS
// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
const operatorCreateSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters").max(80),
  email: emailField,
  password: z
    .string()
    .min(8, "Temporary password must be at least 8 characters")
    .max(72, "Password is too long")
    .regex(/[A-Za-z]/, "Password must contain at least one letter")
    .regex(/[0-9]/, "Password must contain at least one number"),
  phoneNumber: z
    .string()
    .trim()
    .min(1, "Phone number is required")
    .regex(/^[0-9+\-\s()]{6,20}$/, "Please enter a valid phone number"),
  isActive: z.boolean().optional().default(true),
});
const operatorUpdateSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters").max(80).optional(),
  phoneNumber: phoneField.optional(),
  isActive: z.boolean().optional(),
});

adminRouter.get("/operators", async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>, 8, 100);
  const search = String(req.query.search || "").trim();
  const active = isActiveFilter(String(req.query.status || ""));
  const sort = String(req.query.sort || "newest");

  const filter: Record<string, unknown> = { role: "operator" };
  if (active !== undefined) filter.isActive = active;
  if (search) {
    const rx = { $regex: escapeRegex(search), $options: "i" };
    filter.$or = [{ name: rx }, { email: rx }, { phoneNumber: rx }];
  }

  const sortMap: Record<string, Record<string, 1 | -1>> = {
    newest: { createdAt: -1 },
    oldest: { createdAt: 1 },
    name_asc: { name: 1 },
    name_desc: { name: -1 },
    assigned_high: { totalAssigned: -1 },
  };

  const [items, total] = await Promise.all([
    UserModel.aggregate([
      { $match: filter },
      { $lookup: { from: "collectionrequests", localField: "_id", foreignField: "assignedOperator", as: "reqs" } },
      {
        $addFields: {
          totalAssigned: { $size: "$reqs" },
          activeAssigned: {
            $size: {
              $filter: {
                input: "$reqs",
                as: "r",
                cond: { $in: ["$$r.status", ["APPROVED", "SCHEDULED", "COLLECTED", "AWAITING_PAYMENT"]] },
              },
            },
          },
          completedAssigned: {
            $size: { $filter: { input: "$reqs", as: "r", cond: { $eq: ["$$r.status", "COMPLETED"] } } },
          },
        },
      },
      { $project: { reqs: 0, password: 0 } },
      { $sort: sortMap[sort] || sortMap.newest },
      { $skip: skip },
      { $limit: limit },
    ]),
    UserModel.countDocuments(filter),
  ]);

  res.json({ success: true, ...paginated(items.map((u) => serializeUser(u as Record<string, unknown>)), total, page, limit) });
});

// Lightweight options list for assignment dropdowns (must be declared before /:id)
adminRouter.get("/operators/options", async (_req, res) => {
  const operators = await UserModel.find(
    { role: "operator", isActive: { $ne: false } },
    { name: 1, email: 1, phoneNumber: 1, image: 1, isActive: 1 }
  )
    .sort({ name: 1 })
    .lean();
  ok(
    res,
    operators.map((o) => ({ id: String(o._id), name: o.name, email: o.email, phoneNumber: o.phoneNumber || "", image: o.image ?? null }))
  );
});

adminRouter.post("/operators", async (req, res) => {
  const body = validate(operatorCreateSchema, req.body);

  const existing = await UserModel.findOne({ email: { $regex: `^${escapeRegex(body.email)}$`, $options: "i" } }).lean();
  if (existing) throw new ApiError(409, "An account with this email already exists.");

  const users = db().collection("user");
  const accounts = db().collection("account");
  const now = new Date();
  const userId = new Types.ObjectId();
  const hashed = await hashPassword(body.password);

  // Insert the same document shape Better Auth's MongoDB adapter expects
  await users.insertOne({
    _id: userId,
    name: body.name,
    email: body.email,
    emailVerified: true,
    image: null,
    phoneNumber: body.phoneNumber || "",
    role: "operator",
    isActive: body.isActive,
    createdAt: now,
    updatedAt: now,
  });

  try {
    await accounts.insertOne({
      _id: new Types.ObjectId(),
      accountId: userId.toString(),
      providerId: "credential",
      userId,
      password: hashed,
      createdAt: now,
      updatedAt: now,
    });
  } catch (err) {
    await users.deleteOne({ _id: userId });
    throw err;
  }

  const created = await UserModel.findById(userId).lean();
  ok(
    res,
    {
      ...serializeUser(created as Record<string, unknown>),
      message: `Operator account created. Share the temporary password with ${body.name} securely.`,
    },
    201
  );
});

adminRouter.get("/operators/:id", async (req, res) => {
  const { id } = req.params;
  validId(id, "Operator");
  const operator = await UserModel.findOne({ _id: id, role: "operator" }).lean();
  if (!operator) throw new ApiError(404, "Operator not found");

  const me = oid(id);
  const [statusAgg, weightAgg, recent] = await Promise.all([
    CollectionRequestModel.aggregate([
      { $match: { assignedOperator: me } },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
    CollectionRequestModel.aggregate([
      { $match: { assignedOperator: me } },
      { $unwind: "$items" },
      { $group: { _id: null, total: { $sum: { $ifNull: ["$items.actualWeight", 0] } } } },
    ]),
    CollectionRequestModel.find({ assignedOperator: me })
      .sort({ updatedAt: -1 })
      .limit(10)
      .select("requestNumber status paymentStatus pickup schedule estimatedFee finalFee createdAt updatedAt")
      .populate("customer", "name email")
      .lean(),
  ]);

  const counts: Record<string, number> = {};
  for (const row of statusAgg) counts[row._id as string] = row.count as number;

  ok(res, {
    operator: serializeUser(operator as Record<string, unknown>),
    stats: {
      totalAssigned: statusAgg.reduce((s, r) => s + (r.count as number), 0),
      activeAssigned: (counts.APPROVED || 0) + (counts.SCHEDULED || 0) + (counts.COLLECTED || 0) + (counts.AWAITING_PAYMENT || 0),
      completed: counts.COMPLETED || 0,
      totalCollectedWeight: round2(weightAgg[0]?.total || 0),
      statusCounts: counts,
    },
    requests: recent,
  });
});

adminRouter.patch("/operators/:id", async (req, res) => {
  const { id } = req.params;
  validId(id, "Operator");
  const body = validate(operatorUpdateSchema, req.body);

  const update: Record<string, unknown> = {};
  if (body.name !== undefined) update.name = body.name;
  if (body.phoneNumber !== undefined) update.phoneNumber = body.phoneNumber;
  if (body.isActive !== undefined) update.isActive = body.isActive;
  if (Object.keys(update).length === 0) throw new ApiError(400, "No valid fields to update");

  const operator = await UserModel.findOneAndUpdate(
    { _id: id, role: "operator" },
    { $set: { ...update, updatedAt: new Date() } },
    { new: true }
  ).lean();
  if (!operator) throw new ApiError(404, "Operator not found");

  ok(res, {
    ...serializeUser(operator as Record<string, unknown>),
    message: body.isActive === false ? "Operator deactivated. They can no longer sign in to the platform." : "Operator updated.",
  });
});

adminRouter.delete("/operators/:id", async (req, res) => {
  const { id } = req.params;
  validId(id, "Operator");
  const operator = await UserModel.findOne({ _id: id, role: "operator" }).lean();
  if (!operator) throw new ApiError(404, "Operator not found");

  const assignedCount = await CollectionRequestModel.countDocuments({ assignedOperator: id });
  if (assignedCount > 0) {
    const updated = await UserModel.findByIdAndUpdate(id, { $set: { isActive: false, updatedAt: new Date() } }, { new: true }).lean();
    ok(res, {
      action: "deactivated",
      operator: serializeUser(updated as Record<string, unknown>),
      message: `${operator.name} has ${assignedCount} assigned request(s) in the history, so the account was deactivated instead of deleted.`,
    });
    return;
  }

  // No assigned requests â†’ safe to delete user, credential account and sessions
  await Promise.all([
    UserModel.deleteOne({ _id: id }),
    db().collection("account").deleteMany({ userId: oid(id) }),
    db().collection("session").deleteMany({ userId: oid(id) }),
  ]);
  ok(res, { action: "deleted", operator: null, message: `${operator.name} was permanently deleted.` });
});

// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
// 4. SERVICE AREAS
// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
const areaSchema = z.object({
  name: z.string().trim().min(2, "Area name must be at least 2 characters").max(100),
  city: z.string().trim().min(2, "City is required").max(100),
  description: z.string().trim().max(500).optional().default(""),
  isActive: z.boolean().optional().default(true),
});
const areaUpdateSchema = areaSchema.partial();

async function assertUniqueArea(name: string, city: string, excludeId?: string) {
  const filter: Record<string, unknown> = {
    name: { $regex: `^${escapeRegex(name)}$`, $options: "i" },
    city: { $regex: `^${escapeRegex(city)}$`, $options: "i" },
  };
  if (excludeId) filter._id = { $ne: excludeId };
  const existing = await ServiceAreaModel.exists(filter);
  if (existing) throw new ApiError(409, `Service area "${name}, ${city}" already exists.`);
}

adminRouter.get("/areas", async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>, 8, 100);
  const search = String(req.query.search || "").trim();
  const active = isActiveFilter(String(req.query.status || ""));
  const sort = String(req.query.sort || "newest");

  const filter: Record<string, unknown> = {};
  if (active !== undefined) filter.isActive = active;
  if (search) {
    const rx = { $regex: escapeRegex(search), $options: "i" };
    filter.$or = [{ name: rx }, { city: rx }, { description: rx }];
  }

  const sortMap: Record<string, Record<string, 1 | -1>> = {
    newest: { createdAt: -1 },
    oldest: { createdAt: 1 },
    name_asc: { name: 1 },
    city_asc: { city: 1, name: 1 },
  };

  const [items, total] = await Promise.all([
    ServiceAreaModel.aggregate([
      { $match: filter },
      { $lookup: { from: "collectionrequests", localField: "_id", foreignField: "pickup.area", as: "usage" } },
      { $addFields: { usageCount: { $size: "$usage" } } },
      { $project: { usage: 0 } },
      { $sort: sortMap[sort] || sortMap.newest },
      { $skip: skip },
      { $limit: limit },
    ]),
    ServiceAreaModel.countDocuments(filter),
  ]);

  res.json({ success: true, ...paginated(items, total, page, limit) });
});

// Lightweight options list (all areas, for admin filters)
adminRouter.get("/areas/options", async (_req, res) => {
  const areas = await ServiceAreaModel.find({}, { name: 1, city: 1, isActive: 1 }).sort({ city: 1, name: 1 }).lean();
  ok(res, areas.map((a) => ({ id: String(a._id), name: a.name, city: a.city, isActive: a.isActive !== false })));
});

adminRouter.post("/areas", async (req, res) => {
  const body = validate(areaSchema, req.body);
  await assertUniqueArea(body.name, body.city);
  const area = await ServiceAreaModel.create(body);
  ok(res, area, 201);
});

adminRouter.patch("/areas/:id", async (req, res) => {
  const { id } = req.params;
  validId(id, "Area");
  const body = validate(areaUpdateSchema, req.body);
  const existing = await ServiceAreaModel.findById(id);
  if (!existing) throw new ApiError(404, "Area not found");

  if (body.name !== undefined || body.city !== undefined) {
    await assertUniqueArea(body.name ?? existing.name, body.city ?? existing.city, id);
  }
  const update: Record<string, unknown> = {};
  for (const key of ["name", "city", "description", "isActive"] as const) {
    if (body[key] !== undefined) update[key] = body[key];
  }
  if (Object.keys(update).length === 0) throw new ApiError(400, "No valid fields to update");

  const area = await ServiceAreaModel.findByIdAndUpdate(id, { $set: update }, { new: true }).lean();
  ok(res, area);
});

adminRouter.delete("/areas/:id", async (req, res) => {
  const { id } = req.params;
  validId(id, "Area");
  const existing = await ServiceAreaModel.findById(id).lean();
  if (!existing) throw new ApiError(404, "Area not found");

  const usageCount = await CollectionRequestModel.countDocuments({ "pickup.area": id });
  if (usageCount > 0) {
    throw new ApiError(
      409,
      `"${existing.name}" is used by ${usageCount} pickup request(s) and cannot be deleted. Deactivate it instead to hide it from new requests.`
    );
  }
  await ServiceAreaModel.findByIdAndDelete(id);
  ok(res, { action: "deleted", area: null, message: `"${existing.name}" was permanently deleted.` });
});

// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
// 5. RECYCLING CENTERS
// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
const centerSchema = z.object({
  name: z.string().trim().min(2, "Center name must be at least 2 characters").max(120),
  city: z.string().trim().max(100).optional().default(""),
  description: z.string().trim().max(500).optional().default(""),
  isActive: z.boolean().optional().default(true),
});
const centerUpdateSchema = centerSchema.partial();

async function assertUniqueCenter(name: string, excludeId?: string) {
  const filter: Record<string, unknown> = { name: { $regex: `^${escapeRegex(name)}$`, $options: "i" } };
  if (excludeId) filter._id = { $ne: excludeId };
  const existing = await RecyclingCenterModel.exists(filter);
  if (existing) throw new ApiError(409, `A recycling center named "${name}" already exists.`);
}

adminRouter.get("/recycling-centers", async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>, 8, 100);
  const search = String(req.query.search || "").trim();
  const active = isActiveFilter(String(req.query.status || ""));
  const sort = String(req.query.sort || "newest");

  const filter: Record<string, unknown> = {};
  if (active !== undefined) filter.isActive = active;
  if (search) {
    const rx = { $regex: escapeRegex(search), $options: "i" };
    filter.$or = [{ name: rx }, { city: rx }, { description: rx }];
  }

  const sortMap: Record<string, Record<string, 1 | -1>> = {
    newest: { createdAt: -1 },
    oldest: { createdAt: 1 },
    name_asc: { name: 1 },
  };

  const [items, total] = await Promise.all([
    RecyclingCenterModel.aggregate([
      { $match: filter },
      {
        $lookup: {
          from: "collectionrequests",
          localField: "_id",
          foreignField: "items.recycling.recyclingCenter",
          as: "usage",
        },
      },
      { $addFields: { usageCount: { $size: "$usage" } } },
      { $project: { usage: 0 } },
      { $sort: sortMap[sort] || sortMap.newest },
      { $skip: skip },
      { $limit: limit },
    ]),
    RecyclingCenterModel.countDocuments(filter),
  ]);

  res.json({ success: true, ...paginated(items, total, page, limit) });
});

// Options list for operator recycling forms (active centers)
adminRouter.get("/recycling-centers/options", async (_req, res) => {
  const centers = await RecyclingCenterModel.find({ isActive: true }, { name: 1, city: 1 }).sort({ name: 1 }).lean();
  ok(res, centers.map((c) => ({ id: String(c._id), name: c.name, city: c.city || "" })));
});

adminRouter.post("/recycling-centers", async (req, res) => {
  const body = validate(centerSchema, req.body);
  await assertUniqueCenter(body.name);
  const center = await RecyclingCenterModel.create(body);
  ok(res, center, 201);
});

adminRouter.patch("/recycling-centers/:id", async (req, res) => {
  const { id } = req.params;
  validId(id, "Recycling center");
  const body = validate(centerUpdateSchema, req.body);
  const existing = await RecyclingCenterModel.findById(id);
  if (!existing) throw new ApiError(404, "Recycling center not found");
  if (body.name !== undefined) await assertUniqueCenter(body.name, id);

  const update: Record<string, unknown> = {};
  for (const key of ["name", "city", "description", "isActive"] as const) {
    if (body[key] !== undefined) update[key] = body[key];
  }
  if (Object.keys(update).length === 0) throw new ApiError(400, "No valid fields to update");

  const center = await RecyclingCenterModel.findByIdAndUpdate(id, { $set: update }, { new: true }).lean();
  ok(res, center);
});

adminRouter.delete("/recycling-centers/:id", async (req, res) => {
  const { id } = req.params;
  validId(id, "Recycling center");
  const existing = await RecyclingCenterModel.findById(id).lean();
  if (!existing) throw new ApiError(404, "Recycling center not found");

  const usageCount = await CollectionRequestModel.countDocuments({ "items.recycling.recyclingCenter": id });
  if (usageCount > 0) {
    throw new ApiError(
      409,
      `"${existing.name}" is used by ${usageCount} recycling record(s) and cannot be deleted. Deactivate it instead to hide it from operators.`
    );
  }
  await RecyclingCenterModel.findByIdAndDelete(id);
  ok(res, { action: "deleted", center: null, message: `"${existing.name}" was permanently deleted.` });
});

// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
// 6. COLLECTION REQUESTS
// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
adminRouter.get("/requests", async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>, 8, 100);
  const search = String(req.query.search || "").trim();
  const status = String(req.query.status || "").trim();
  const paymentStatus = String(req.query.paymentStatus || "").trim();
  const operatorId = String(req.query.operatorId || "").trim();
  const areaId = String(req.query.areaId || "").trim();
  const sort = String(req.query.sort || "newest");

  const filter: Record<string, unknown> = {};
  if (status && (REQUEST_STATUSES as readonly string[]).includes(status)) filter.status = status;
  if (paymentStatus && (PAYMENT_STATUSES as readonly string[]).includes(paymentStatus)) filter.paymentStatus = paymentStatus;
  if (operatorId && Types.ObjectId.isValid(operatorId)) filter.assignedOperator = operatorId;
  if (areaId && Types.ObjectId.isValid(areaId)) filter["pickup.area"] = areaId;

  if (search) {
    const rx = { $regex: escapeRegex(search), $options: "i" };
    const [customers, operators] = await Promise.all([
      UserModel.find({ role: "customer", $or: [{ name: rx }, { email: rx }, { phoneNumber: rx }] }, { _id: 1 }).lean(),
      UserModel.find({ role: "operator", $or: [{ name: rx }, { email: rx }] }, { _id: 1 }).lean(),
    ]);
    filter.$or = [
      { requestNumber: rx },
      { "pickup.areaName": rx },
      { "pickup.city": rx },
      { "pickup.address": rx },
      { customer: { $in: customers.map((c) => c._id) } },
      { assignedOperator: { $in: operators.map((o) => o._id) } },
    ];
  }

  const sortMap: Record<string, Record<string, 1 | -1>> = {
    newest: { createdAt: -1 },
    oldest: { createdAt: 1 },
    fee_high: { estimatedFee: -1 },
    fee_low: { estimatedFee: 1 },
    final_high: { finalFee: -1 },
    pickup_date: { "pickup.preferredDate": 1 },
    updated: { updatedAt: -1 },
  };

  const [items, total] = await Promise.all([
    CollectionRequestModel.find(filter)
      .sort(sortMap[sort] || sortMap.newest)
      .skip(skip)
      .limit(limit)
      .populate("customer", "name email phoneNumber image")
      .populate("assignedOperator", "name email phoneNumber image")
      .lean(),
    CollectionRequestModel.countDocuments(filter),
  ]);

  res.json({ success: true, ...paginated(items, total, page, limit) });
});

adminRouter.get("/requests/:id", async (req, res) => {
  const { id } = req.params;
  validId(id, "Request");
  const request = await CollectionRequestModel.findById(id)
    .populate("customer", "name email phoneNumber image createdAt")
    .populate("assignedOperator", "name email phoneNumber image")
    .populate("items.recycling.recyclingCenter", "name city")
    .populate("items.recycling.processedBy", "name email")
    .populate("statusHistory.by", "name role")
    .lean();
  if (!request) throw new ApiError(404, "Request not found");

  const payments = await PaymentModel.find({ request: id }).sort({ createdAt: -1 }).lean();
  ok(res, { request, payments });
});

const approveSchema = z.object({
  operatorId: z.string().min(1, "Please select an operator"),
  note: z.string().trim().max(300).optional().default(""),
});

async function getActiveOperator(operatorId: string) {
  if (!Types.ObjectId.isValid(operatorId)) throw new ApiError(422, "Please select a valid operator.");
  const operator = await UserModel.findOne({ _id: operatorId, role: "operator" }).lean();
  if (!operator) throw new ApiError(422, "The selected operator was not found.");
  if (operator.isActive === false) throw new ApiError(422, "The selected operator is inactive. Please choose an active operator.");
  return operator;
}

// POST /api/admin/requests/:id/approve â€” REQUESTED â†’ APPROVED + assign operator
adminRouter.post("/requests/:id/approve", async (req, res) => {
  const { id } = req.params;
  validId(id, "Request");
  const body = validate(approveSchema, req.body);
  const operator = await getActiveOperator(body.operatorId);

  const request = await CollectionRequestModel.findById(id);
  if (!request) throw new ApiError(404, "Request not found");
  if (request.status !== "REQUESTED") {
    throw new ApiError(400, `Only REQUESTED pickups can be approved. Current status is ${request.status}.`);
  }

  request.assignedOperator = oid(body.operatorId);
  request.status = "APPROVED";
  request.statusHistory.push({
    status: "APPROVED",
    at: new Date(),
    by: req.user!.id,
    note: `Approved and assigned to ${operator.name}${body.note ? ` â€” ${body.note}` : ""}`,
  });
  await request.save();

  await Promise.all([
    notify(
      request.customer,
      "REQUEST_APPROVED",
      "Request approved",
      `Your pickup request ${request.requestNumber} has been approved and assigned to ${operator.name}. You will be notified once the pickup is scheduled.`,
      `/dashboard/requests/${request._id}`
    ),
    notify(
      operator._id,
      "REQUEST_APPROVED",
      "New pickup assigned",
      `Request ${request.requestNumber} (${request.pickup?.areaName ?? "pickup"}) has been assigned to you. Please confirm a pickup schedule.`,
      `/operator/requests/${request._id}`
    ),
  ]);

  ok(res, await CollectionRequestModel.findById(id).populate("customer", "name email phoneNumber").populate("assignedOperator", "name email phoneNumber").lean());
});

// POST /api/admin/requests/:id/reject â€” before collection; reason required
const rejectSchema = z.object({
  reason: z.string().trim().min(3, "Please provide a rejection reason (at least 3 characters)").max(500),
});

adminRouter.post("/requests/:id/reject", async (req, res) => {
  const { id } = req.params;
  validId(id, "Request");
  const body = validate(rejectSchema, req.body);

  const request = await CollectionRequestModel.findById(id);
  if (!request) throw new ApiError(404, "Request not found");
  if (!PRE_COLLECTION_STATUSES.includes(request.status as RequestStatus)) {
    throw new ApiError(400, `This request cannot be rejected because its status is ${request.status}. Rejection is only possible before collection.`);
  }

  const previousOperator = request.assignedOperator;
  request.status = "REJECTED";
  request.rejectionReason = body.reason;
  request.statusHistory.push({
    status: "REJECTED",
    at: new Date(),
    by: req.user!.id,
    note: `Rejected by admin: ${body.reason}`,
  });
  await request.save();

  await PaymentModel.updateMany(
    { request: request._id, status: "PENDING" },
    { $set: { status: "CANCELLED", failureReason: "Request rejected by admin" } }
  );

  await notify(
    request.customer,
    "REQUEST_REJECTED",
    "Request rejected",
    `Your pickup request ${request.requestNumber} was rejected. Reason: ${body.reason}`,
    `/dashboard/requests/${request._id}`
  );
  if (previousOperator) {
    await notify(
      previousOperator,
      "REQUEST_REJECTED",
      "Assigned request rejected",
      `Request ${request.requestNumber} was rejected by the administrator and is no longer assigned to you.`,
      `/operator/requests/${request._id}`
    );
  }

  ok(res, request);
});

// POST /api/admin/requests/:id/reassign â€” change operator before collection
adminRouter.post("/requests/:id/reassign", async (req, res) => {
  const { id } = req.params;
  validId(id, "Request");
  const body = validate(approveSchema, req.body);
  const operator = await getActiveOperator(body.operatorId);

  const request = await CollectionRequestModel.findById(id);
  if (!request) throw new ApiError(404, "Request not found");
  if (!PRE_COLLECTION_STATUSES.includes(request.status as RequestStatus)) {
    throw new ApiError(400, `Operators can only be reassigned before collection. Current status is ${request.status}.`);
  }
  if (request.status === "REQUESTED") {
    throw new ApiError(400, "This request has not been approved yet. Approve it and assign an operator instead.");
  }
  const oldOperatorId = request.assignedOperator;
  if (oldOperatorId && String(oldOperatorId) === body.operatorId) {
    throw new ApiError(400, "This operator is already assigned to the request.");
  }

  const oldOperator = oldOperatorId ? await UserModel.findById(oldOperatorId, { name: 1 }).lean() : null;
  request.assignedOperator = oid(body.operatorId);
  request.statusHistory.push({
    status: request.status,
    at: new Date(),
    by: req.user!.id,
    note: `Operator reassigned${oldOperator ? ` from ${oldOperator.name}` : ""} to ${operator.name}${body.note ? ` â€” ${body.note}` : ""}`,
  });
  await request.save();

  const notifs: Promise<void>[] = [
    notify(
      operator._id,
      "REQUEST_REASSIGNED",
      "Pickup request assigned",
      `Request ${request.requestNumber} (${request.pickup?.areaName ?? "pickup"}) has been assigned to you.`,
      `/operator/requests/${request._id}`
    ),
    notify(
      request.customer,
      "REQUEST_REASSIGNED",
      "Pickup operator updated",
      `The operator for your request ${request.requestNumber} has been updated to ${operator.name}.`,
      `/dashboard/requests/${request._id}`
    ),
  ];
  if (oldOperatorId) {
    notifs.push(
      notify(
        oldOperatorId,
        "REQUEST_REASSIGNED",
        "Request reassigned",
        `Request ${request.requestNumber} has been reassigned to another operator.`,
        `/operator/requests`
      )
    );
  }
  await Promise.all(notifs);

  ok(res, await CollectionRequestModel.findById(id).populate("customer", "name email phoneNumber").populate("assignedOperator", "name email phoneNumber").lean());
});

// POST /api/admin/requests/:id/cancel â€” before collection
const cancelSchema = z.object({
  reason: z.string().trim().max(500).optional().default(""),
});

adminRouter.post("/requests/:id/cancel", async (req, res) => {
  const { id } = req.params;
  validId(id, "Request");
  const body = validate(cancelSchema, req.body);

  const request = await CollectionRequestModel.findById(id);
  if (!request) throw new ApiError(404, "Request not found");
  if (!PRE_COLLECTION_STATUSES.includes(request.status as RequestStatus)) {
    throw new ApiError(400, `This request cannot be cancelled because its status is ${request.status}. Cancellation is only possible before collection.`);
  }

  const operator = request.assignedOperator;
  request.status = "CANCELLED";
  request.cancellation = { by: "admin", reason: body.reason || undefined, at: new Date() };
  request.statusHistory.push({
    status: "CANCELLED",
    at: new Date(),
    by: req.user!.id,
    note: body.reason ? `Cancelled by admin: ${body.reason}` : "Cancelled by admin",
  });
  await request.save();

  await PaymentModel.updateMany(
    { request: request._id, status: "PENDING" },
    { $set: { status: "CANCELLED", failureReason: "Request cancelled by admin" } }
  );

  await notify(
    request.customer,
    "REQUEST_CANCELLED",
    "Request cancelled",
    `Your pickup request ${request.requestNumber} was cancelled by the SmartWaste team.${body.reason ? ` Reason: ${body.reason}` : ""}`,
    `/dashboard/requests/${request._id}`
  );
  if (operator) {
    await notify(
      operator,
      "REQUEST_CANCELLED",
      "Assigned request cancelled",
      `Request ${request.requestNumber} was cancelled by the administrator.`,
      `/operator/requests/${request._id}`
    );
  }

  ok(res, request);
});

// DELETE /api/admin/requests/:id â€” only when no collection or payment records exist
adminRouter.delete("/requests/:id", async (req, res) => {
  const { id } = req.params;
  validId(id, "Request");
  const request = await CollectionRequestModel.findById(id).lean();
  if (!request) throw new ApiError(404, "Request not found");

  if (request.collection && (request.collection.collectedAt || request.collection.date)) {
    throw new ApiError(409, "This request has collection records and cannot be deleted. Cancel it instead if needed.");
  }
  const paymentCount = await PaymentModel.countDocuments({ request: id });
  if (paymentCount > 0) {
    throw new ApiError(409, "This request has payment records and cannot be deleted. Cancel it instead if needed.");
  }

  await CollectionRequestModel.findByIdAndDelete(id);
  ok(res, { id, message: `Request ${request.requestNumber} was permanently deleted.` });
});
