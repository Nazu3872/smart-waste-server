import { Router } from "express";
import { Types } from "mongoose";
import { ApiError, escapeRegex, ok } from "../lib/http.js";
import { CategoryModel } from "../models/Category.js";
import { ServiceAreaModel } from "../models/ServiceArea.js";
import { CollectionRequestModel } from "../models/CollectionRequest.js";
import { UserModel } from "../models/User.js";

export const publicRouter = Router();

// GET /api/public/categories — only ACTIVE categories
publicRouter.get("/categories", async (req, res) => {
  const search = String(req.query.search || "").trim();
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 50));
  const filter: Record<string, unknown> = { isActive: true };
  if (search) filter.name = { $regex: escapeRegex(search), $options: "i" };

  const categories = await CategoryModel.find(filter).sort({ createdAt: -1 }).limit(limit).lean();
  ok(res, categories);
});

// GET /api/public/categories/:id — active category details only
publicRouter.get("/categories/:id", async (req, res) => {
  const { id } = req.params;
  if (!Types.ObjectId.isValid(id)) throw new ApiError(404, "Category not found");
  const category = await CategoryModel.findOne({ _id: id, isActive: true }).lean();
  if (!category) throw new ApiError(404, "Category not found");
  ok(res, category);
});

// GET /api/public/stats — live platform impact numbers (from real DB records)
publicRouter.get("/stats", async (_req, res) => {
  const [requestCount, wasteAgg, categoryCount, areaCount, customerCount, recycledAgg] = await Promise.all([
    CollectionRequestModel.countDocuments({}),
    CollectionRequestModel.aggregate([
      { $unwind: "$items" },
      { $match: { "items.actualWeight": { $gt: 0 } } },
      { $group: { _id: null, total: { $sum: "$items.actualWeight" } } },
    ]),
    CategoryModel.countDocuments({ isActive: true }),
    ServiceAreaModel.countDocuments({ isActive: true }),
    UserModel.countDocuments({ role: "customer" }),
    CollectionRequestModel.aggregate([
      { $unwind: "$items" },
      { $match: { "items.recycling.recyclableWeight": { $gt: 0 } } },
      { $group: { _id: null, total: { $sum: "$items.recycling.recyclableWeight" } } },
    ]),
  ]);

  ok(res, {
    totalRequests: requestCount,
    totalWasteCollected: wasteAgg[0]?.total ?? 0,
    totalRecycled: recycledAgg[0]?.total ?? 0,
    activeCategories: categoryCount,
    activeAreas: areaCount,
    customers: customerCount,
  });
});
