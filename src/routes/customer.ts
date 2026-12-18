import { Router } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import {
  CUSTOMER_CANCELLABLE_STATUSES,
  REQUEST_STATUSES,
  TIME_SLOTS,
  type RequestStatus,
} from "../lib/constants.js";
import { ApiError, escapeRegex, ok, paginated, parsePagination, round2, validate } from "../lib/http.js";
import { notify, notifyAdmins } from "../lib/notify.js";
import { generateRequestNumber } from "../lib/requestNumber.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { CategoryModel } from "../models/Category.js";
import { CollectionRequestModel } from "../models/CollectionRequest.js";
import { PaymentModel } from "../models/Payment.js";
import { ServiceAreaModel } from "../models/ServiceArea.js";

export const customerRouter = Router();
customerRouter.use(requireAuth, requireRole("customer"));

// ─────────────────────────────────────────────────────────────
// Active service areas (for the pickup form)
// ─────────────────────────────────────────────────────────────
customerRouter.get("/areas/active", async (_req, res) => {
  const areas = await ServiceAreaModel.find({ isActive: true }).sort({ city: 1, name: 1 }).lean();
  ok(res, areas);
});

// ─────────────────────────────────────────────────────────────
// Customer dashboard overview
// ─────────────────────────────────────────────────────────────
customerRouter.get("/customer/dashboard", async (req, res) => {
  const customerId = new Types.ObjectId(req.user!.id);

  const [statusAgg, wasteAgg, paidAgg, recent] = await Promise.all([
    CollectionRequestModel.aggregate([
      { $match: { customer: customerId } },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
    CollectionRequestModel.aggregate([
      { $match: { customer: customerId } },
      { $unwind: "$items" },
      { $match: { "items.actualWeight": { $gt: 0 } } },
      { $group: { _id: null, total: { $sum: "$items.actualWeight" } } },
    ]),
    PaymentModel.aggregate([
      { $match: { customer: customerId, status: "PAID" } },
      { $group: { _id: null, total: { $sum: "$amount" }, count: { $sum: 1 } } },
    ]),
    CollectionRequestModel.find({ customer: customerId })
      .sort({ createdAt: -1 })
      .limit(5)
      .select("requestNumber status paymentStatus estimatedFee finalFee items pickup createdAt")
      .lean(),
  ]);

  const counts: Record<string, number> = {};
  for (const row of statusAgg) counts[row._id] = row.count;

  const cards = {
    totalRequests: statusAgg.reduce((sum, r) => sum + r.count, 0),
    pendingRequests: (counts.REQUESTED || 0) + (counts.APPROVED || 0),
    scheduledPickups: counts.SCHEDULED || 0,
    completedCollections: counts.COMPLETED || 0,
    totalWasteCollected: round2(wasteAgg[0]?.total || 0),
    totalAmountPaid: round2(paidAgg[0]?.total || 0),
  };

  const statusOverview = REQUEST_STATUSES.map((status) => ({
    status,
    count: counts[status] || 0,
  }));

  ok(res, { cards, statusOverview, recentRequests: recent, paymentsCount: paidAgg[0]?.count || 0 });
});

// ─────────────────────────────────────────────────────────────
// Create a collection request
// ─────────────────────────────────────────────────────────────
const createRequestSchema = z.object({
  items: z
    .array(
      z.object({
        categoryId: z.string().min(1, "Category is required"),
        estimatedWeight: z.coerce
          .number()
          .positive("Estimated weight must be greater than 0")
          .max(10000, "Estimated weight looks too large"),
        description: z.string().trim().max(500).optional().default(""),
        wasteImage: z.union([z.string().url(), z.literal("")]).optional(),
      })
    )
    .min(1, "Select at least one waste category")
    .max(20, "Too many categories in one request"),
  pickup: z.object({
    address: z.string().trim().min(5, "Pickup address is required").max(300),
    areaId: z.string().min(1, "Service area is required"),
    preferredDate: z.string().min(1, "Preferred pickup date is required"),
    preferredTimeSlot: z.enum(TIME_SLOTS),
    instructions: z.string().trim().max(500).optional().default(""),
  }),
});

customerRouter.post("/requests", async (req, res) => {
  const body = validate(createRequestSchema, req.body);

  // Duplicate categories are not allowed
  const categoryIds = body.items.map((i) => i.categoryId);
  if (new Set(categoryIds).size !== categoryIds.length) {
    throw new ApiError(422, "Each waste category can only be added once per request.");
  }
  if (!categoryIds.every((id) => Types.ObjectId.isValid(id))) {
    throw new ApiError(422, "One or more selected waste categories are invalid.");
  }
  if (!Types.ObjectId.isValid(body.pickup.areaId)) {
    throw new ApiError(422, "Selected service area is invalid.");
  }

  // Service area must exist and be active
  const area = await ServiceAreaModel.findById(body.pickup.areaId).lean();
  if (!area || !area.isActive) {
    throw new ApiError(422, "The selected service area is not available. Please choose an active area.");
  }

  // Categories must exist and be active; prices are always taken from DB (never from client)
  const categories = await CategoryModel.find({ _id: { $in: categoryIds } }).lean();
  const categoryMap = new Map(categories.map((c) => [String(c._id), c]));
  for (const id of categoryIds) {
    const cat = categoryMap.get(id);
    if (!cat) throw new ApiError(422, "One or more selected waste categories no longer exist.");
    if (!cat.isActive) throw new ApiError(422, `"${cat.name}" is no longer available for new requests.`);
  }

  // Pickup date validation
  const preferredDate = new Date(body.pickup.preferredDate);
  if (Number.isNaN(preferredDate.getTime())) throw new ApiError(422, "Preferred pickup date is invalid.");
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  if (preferredDate < todayStart) throw new ApiError(422, "Preferred pickup date cannot be in the past.");

  const items = body.items.map((item) => {
    const cat = categoryMap.get(item.categoryId)!;
    return {
      category: cat._id,
      categoryName: cat.name,
      image: cat.image,
      estimatedWeight: item.estimatedWeight,
      unitPrice: cat.pricePerKg, // price snapshot
      description: item.description || "",
      wasteImage: item.wasteImage || undefined,
      recycling: { status: "PENDING" as const, notes: "" },
    };
  });

  const estimatedFee = round2(items.reduce((sum, it) => sum + it.estimatedWeight * it.unitPrice, 0));
  const requestNumber = await generateRequestNumber();

  const created = await CollectionRequestModel.create({
    requestNumber,
    customer: req.user!.id,
    items,
    pickup: {
      address: body.pickup.address,
      area: area._id,
      areaName: area.name,
      city: area.city,
      preferredDate,
      preferredTimeSlot: body.pickup.preferredTimeSlot,
      instructions: body.pickup.instructions || "",
    },
    status: "REQUESTED",
    paymentStatus: "UNPAID",
    estimatedFee,
    statusHistory: [{ status: "REQUESTED", at: new Date(), by: req.user!.id, note: "Request submitted by customer" }],
  });

  await notifyAdmins(
    "REQUEST_CREATED",
    "New collection request",
    `${req.user!.name} submitted request ${requestNumber} with estimated fee ৳${estimatedFee.toFixed(2)}.`,
    `/admin/requests/${created._id}`
  );

  ok(res, created, 201);
});

// ─────────────────────────────────────────────────────────────
// My requests (search / filter / sort / pagination)
// ─────────────────────────────────────────────────────────────
customerRouter.get("/requests", async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>, 8, 50);
  const search = String(req.query.search || "").trim();
  const status = String(req.query.status || "").trim();
  const sort = String(req.query.sort || "newest");

  const filter: Record<string, unknown> = { customer: req.user!.id };
  if (search) filter.requestNumber = { $regex: escapeRegex(search), $options: "i" };
  if (status && (REQUEST_STATUSES as readonly string[]).includes(status)) filter.status = status;

  const sortMap: Record<string, Record<string, 1 | -1>> = {
    newest: { createdAt: -1 },
    oldest: { createdAt: 1 },
    fee_high: { estimatedFee: -1 },
    fee_low: { estimatedFee: 1 },
  };
  const sortOption = sortMap[sort] || sortMap.newest;

  const [items, total] = await Promise.all([
    CollectionRequestModel.find(filter)
      .sort(sortOption)
      .skip(skip)
      .limit(limit)
      .populate("assignedOperator", "name email phoneNumber image")
      .lean(),
    CollectionRequestModel.countDocuments(filter),
  ]);

  res.json({ success: true, ...paginated(items, total, page, limit) });
});

// GET /api/requests/:id — own request only
customerRouter.get("/requests/:id", async (req, res) => {
  const { id } = req.params;
  if (!Types.ObjectId.isValid(id)) throw new ApiError(404, "Request not found");
  const request = await CollectionRequestModel.findOne({ _id: id, customer: req.user!.id })
    .populate("assignedOperator", "name email phoneNumber image")
    .populate("items.recycling.recyclingCenter", "name city")
    .lean();
  if (!request) throw new ApiError(404, "Request not found");
  const payments = await PaymentModel.find({ request: id, customer: req.user!.id }).sort({ createdAt: -1 }).lean();
  ok(res, { ...request, payments });
});

// POST /api/requests/:id/cancel — allowed only before collection starts
customerRouter.post("/requests/:id/cancel", async (req, res) => {
  const { id } = req.params;
  if (!Types.ObjectId.isValid(id)) throw new ApiError(404, "Request not found");
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 300) : "";

  const request = await CollectionRequestModel.findOne({ _id: id, customer: req.user!.id });
  if (!request) throw new ApiError(404, "Request not found");
  if (!CUSTOMER_CANCELLABLE_STATUSES.includes(request.status as RequestStatus)) {
    throw new ApiError(
      400,
      `This request can no longer be cancelled because its status is ${request.status}. Cancellation is only allowed while the request is REQUESTED, APPROVED or SCHEDULED.`
    );
  }

  request.status = "CANCELLED";
  request.cancellation = { by: "customer", reason: reason || undefined, at: new Date() };
  request.statusHistory.push({
    status: "CANCELLED",
    at: new Date(),
    by: req.user!.id,
    note: reason ? `Cancelled by customer: ${reason}` : "Cancelled by customer",
  });
  await request.save();

  // Cancel any pending payment attempt for this request
  await PaymentModel.updateMany(
    { request: request._id, status: "PENDING" },
    { $set: { status: "CANCELLED", failureReason: "Request cancelled by customer" } }
  );

  await notifyAdmins(
    "REQUEST_CANCELLED",
    "Request cancelled by customer",
    `${req.user!.name} cancelled request ${request.requestNumber}.`,
    `/admin/requests/${request._id}`
  );
  if (request.assignedOperator) {
    await notify(
      request.assignedOperator,
      "REQUEST_CANCELLED",
      "Assigned request cancelled",
      `Request ${request.requestNumber} was cancelled by the customer.`,
      `/operator/requests/${request._id}`
    );
  }

  ok(res, request);
});

// ─────────────────────────────────────────────────────────────
// Payment history (own records)
// ─────────────────────────────────────────────────────────────
customerRouter.get("/payments", async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>, 8, 50);
  const search = String(req.query.search || "").trim();
  const status = String(req.query.status || "").trim();
  const sort = String(req.query.sort || "newest");

  const filter: Record<string, unknown> = { customer: req.user!.id };
  if (search) {
    const rx = { $regex: escapeRegex(search), $options: "i" };
    filter.$or = [{ requestNumber: rx }, { transactionId: rx }];
  }
  if (["PENDING", "PAID", "FAILED", "CANCELLED"].includes(status)) filter.status = status;

  const sortOption: Record<string, 1 | -1> =
    sort === "oldest" ? { createdAt: 1 } : sort === "amount_high" ? { amount: -1 } : { createdAt: -1 };

  const [items, total] = await Promise.all([
    PaymentModel.find(filter)
      .sort(sortOption)
      .skip(skip)
      .limit(limit)
      .populate("request", "requestNumber status pickup.city estimatedFee finalFee")
      .lean(),
    PaymentModel.countDocuments(filter),
  ]);

  res.json({ success: true, ...paginated(items, total, page, limit) });
});

// GET /api/payments/:id — own payment details
customerRouter.get("/payments/:id", async (req, res) => {
  const { id } = req.params;
  if (!Types.ObjectId.isValid(id)) throw new ApiError(404, "Payment not found");
  const payment = await PaymentModel.findOne({ _id: id, customer: req.user!.id })
    .populate(
      "request",
      "requestNumber status paymentStatus estimatedFee finalFee items pickup schedule collection assignedOperator"
    )
    .lean();
  if (!payment) throw new ApiError(404, "Payment not found");
  ok(res, payment);
});
