import { Router } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import {
  PAYMENT_STATUSES,
  REQUEST_STATUSES,
  TIME_SLOTS,
  type PaymentStatus,
  type RequestStatus,
} from "../lib/constants.js";
import { ApiError, escapeRegex, ok, paginated, parsePagination, round2, validate } from "../lib/http.js";
import { notify } from "../lib/notify.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { CollectionRequestModel } from "../models/CollectionRequest.js";
import { RecyclingCenterModel } from "../models/RecyclingCenter.js";
import { UserModel } from "../models/User.js";

export const operatorRouter = Router();
operatorRouter.use(requireAuth, requireRole("operator"));

const oid = (id: string | Types.ObjectId) => new Types.ObjectId(String(id));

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

function itemIdOf(item: object): string {
  return String((item as { _id?: unknown })._id ?? "");
}
const safeDate = (input: unknown): Date | null => {
  if (typeof input !== "string" || !input.trim()) return null;
  const d = new Date(input);
  return Number.isNaN(d.getTime()) ? null : d;
};
const formatDay = (d: Date) =>
  d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });

// ─────────────────────────────────────────────────────────────
// GET /api/operator/dashboard — 5 cards + charts (own assigned requests only)
// ─────────────────────────────────────────────────────────────
operatorRouter.get("/dashboard", async (req, res) => {
  const me = oid(req.user!.id);

  const [statusAgg, categoryAgg, monthlyAgg, totalsAgg, upcoming, recent] = await Promise.all([
    CollectionRequestModel.aggregate([
      { $match: { assignedOperator: me } },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
    CollectionRequestModel.aggregate([
      { $match: { assignedOperator: me } },
      { $unwind: "$items" },
      { $match: { "items.actualWeight": { $gt: 0 } } },
      {
        $group: {
          _id: "$items.categoryName",
          actualWeight: { $sum: "$items.actualWeight" },
          recyclableWeight: { $sum: { $ifNull: ["$items.recycling.recyclableWeight", 0] } },
          nonRecyclableWeight: { $sum: { $ifNull: ["$items.recycling.nonRecyclableWeight", 0] } },
        },
      },
      { $sort: { actualWeight: -1 } },
      { $project: { _id: 0, name: "$_id", actualWeight: { $round: ["$actualWeight", 2] }, recyclableWeight: { $round: ["$recyclableWeight", 2] }, nonRecyclableWeight: { $round: ["$nonRecyclableWeight", 2] } } },
    ]),
    CollectionRequestModel.aggregate([
      { $match: { assignedOperator: me, "collection.collectedAt": { $ne: null } } },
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
    CollectionRequestModel.aggregate([
      { $match: { assignedOperator: me } },
      { $unwind: "$items" },
      {
        $group: {
          _id: null,
          collectedWeight: { $sum: { $ifNull: ["$items.actualWeight", 0] } },
          recyclableWeight: { $sum: { $ifNull: ["$items.recycling.recyclableWeight", 0] } },
          nonRecyclableWeight: { $sum: { $ifNull: ["$items.recycling.nonRecyclableWeight", 0] } },
        },
      },
    ]),
    CollectionRequestModel.find({ assignedOperator: me, status: { $in: ["APPROVED", "SCHEDULED"] } })
      .sort({ "schedule.date": 1, "pickup.preferredDate": 1, createdAt: 1 })
      .limit(5)
      .select("requestNumber status paymentStatus pickup schedule estimatedFee items createdAt")
      .populate("customer", "name phoneNumber")
      .lean(),
    CollectionRequestModel.find({ assignedOperator: me })
      .sort({ updatedAt: -1 })
      .limit(5)
      .select("requestNumber status paymentStatus pickup schedule finalFee estimatedFee updatedAt")
      .populate("customer", "name")
      .lean(),
  ]);

  const counts: Record<string, number> = {};
  for (const row of statusAgg) counts[row._id as string] = row.count as number;
  const total = statusAgg.reduce((sum, r) => sum + (r.count as number), 0);

  const totals = totalsAgg[0] || { collectedWeight: 0, recyclableWeight: 0, nonRecyclableWeight: 0 };

  const cards = {
    assignedRequests: total,
    newAssignedRequests: counts.APPROVED || 0,
    scheduledPickups: counts.SCHEDULED || 0,
    upcomingPickups: (counts.APPROVED || 0) + (counts.SCHEDULED || 0),
    collectedRequests:
      (counts.COLLECTED || 0) + (counts.AWAITING_PAYMENT || 0) + (counts.PAID || 0) + (counts.COMPLETED || 0),
    awaitingPayment: counts.AWAITING_PAYMENT || 0,
    completedRequests: counts.COMPLETED || 0,
  };

  const statusDistribution = REQUEST_STATUSES.map((status) => ({ status, count: counts[status] || 0 }));

  const months = lastMonths(6);
  const monthMap = new Map(monthlyAgg.map((m) => [m.key as string, m as { weight: number; requests: number }]));
  const monthlyCollections = months.map((m) => ({
    month: m.label,
    key: m.key,
    weight: round2(monthMap.get(m.key)?.weight || 0),
    requests: monthMap.get(m.key)?.requests || 0,
  }));

  ok(res, {
    cards,
    extra: {
      collectedWeight: round2(totals.collectedWeight || 0),
      recyclableWeight: round2(totals.recyclableWeight || 0),
      nonRecyclableWeight: round2(totals.nonRecyclableWeight || 0),
      pendingRecycling: counts.PAID || 0,
    },
    statusDistribution,
    wasteByCategory: categoryAgg,
    monthlyCollections,
    upcoming,
    recent,
  });
});

// ─────────────────────────────────────────────────────────────
// GET /api/operator/requests — assigned only; search/filter/sort/pagination
// ─────────────────────────────────────────────────────────────
operatorRouter.get("/requests", async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>, 8, 50);
  const search = String(req.query.search || "").trim();
  const status = String(req.query.status || "").trim();
  const paymentStatus = String(req.query.paymentStatus || "").trim();
  const sort = String(req.query.sort || "newest");

  const filter: Record<string, unknown> = { assignedOperator: req.user!.id };
  if (status && (REQUEST_STATUSES as readonly string[]).includes(status)) filter.status = status;
  if (paymentStatus && (PAYMENT_STATUSES as readonly string[]).includes(paymentStatus)) filter.paymentStatus = paymentStatus;

  if (search) {
    const rx = { $regex: escapeRegex(search), $options: "i" };
    const customers = await UserModel.find({ role: "customer", $or: [{ name: rx }, { email: rx }] }, { _id: 1 }).lean();
    filter.$or = [
      { requestNumber: rx },
      { "pickup.areaName": rx },
      { "pickup.city": rx },
      { "pickup.address": rx },
      { customer: { $in: customers.map((c) => c._id) } },
    ];
  }

  const sortMap: Record<string, Record<string, 1 | -1>> = {
    newest: { createdAt: -1 },
    oldest: { createdAt: 1 },
    fee_high: { estimatedFee: -1 },
    fee_low: { estimatedFee: 1 },
    pickup_date: { "schedule.date": 1, "pickup.preferredDate": 1 },
  };
  const sortOption = sortMap[sort] || sortMap.newest;

  const [items, total] = await Promise.all([
    CollectionRequestModel.find(filter)
      .sort(sortOption)
      .skip(skip)
      .limit(limit)
      .populate("customer", "name email phoneNumber image")
      .lean(),
    CollectionRequestModel.countDocuments(filter),
  ]);

  res.json({ success: true, ...paginated(items, total, page, limit) });
});

// ─────────────────────────────────────────────────────────────
// GET /api/operator/requests/:id — own assigned request only
// ─────────────────────────────────────────────────────────────
operatorRouter.get("/requests/:id", async (req, res) => {
  const { id } = req.params;
  if (!Types.ObjectId.isValid(id)) throw new ApiError(404, "Request not found");
  const request = await CollectionRequestModel.findOne({ _id: id, assignedOperator: req.user!.id })
    .populate("customer", "name email phoneNumber image")
    .populate("items.recycling.recyclingCenter", "name city")
    .lean();
  if (!request) throw new ApiError(404, "Request not found");
  ok(res, request);
});

// ─────────────────────────────────────────────────────────────
// PATCH /api/operator/requests/:id/schedule — confirm pickup schedule
// ─────────────────────────────────────────────────────────────
const scheduleSchema = z.object({
  date: z.string().min(1, "Schedule date is required"),
  timeSlot: z.enum(TIME_SLOTS),
  note: z.string().trim().max(300).optional().default(""),
});

operatorRouter.patch("/requests/:id/schedule", async (req, res) => {
  const { id } = req.params;
  if (!Types.ObjectId.isValid(id)) throw new ApiError(404, "Request not found");
  const body = validate(scheduleSchema, req.body);

  const request = await CollectionRequestModel.findOne({ _id: id, assignedOperator: req.user!.id });
  if (!request) throw new ApiError(404, "Request not found");
  if (request.status !== "APPROVED" && request.status !== "SCHEDULED") {
    throw new ApiError(400, `A pickup can only be scheduled for APPROVED requests. Current status is ${request.status}.`);
  }

  const date = safeDate(body.date);
  if (!date) throw new ApiError(422, "Schedule date is invalid.");
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  if (date < todayStart) throw new ApiError(422, "Schedule date cannot be in the past.");

  request.schedule = { date, timeSlot: body.timeSlot, confirmedAt: new Date() };
  request.status = "SCHEDULED";
  request.statusHistory.push({
    status: "SCHEDULED",
    at: new Date(),
    by: req.user!.id,
    note: `Pickup scheduled for ${formatDay(date)} (${body.timeSlot})${body.note ? ` — ${body.note}` : ""}`,
  });
  await request.save();

  await notify(
    request.customer,
    "PICKUP_SCHEDULED",
    "Pickup scheduled",
    `Your pickup for request ${request.requestNumber} is scheduled on ${formatDay(date)} during ${body.timeSlot}.`,
    `/dashboard/requests/${request._id}`
  );

  ok(res, request);
});

// ─────────────────────────────────────────────────────────────
// POST /api/operator/requests/:id/collect — actual weights → COLLECTED + finalFee
// ─────────────────────────────────────────────────────────────
const collectSchema = z.object({
  items: z
    .array(
      z.object({
        itemId: z.string().min(1, "Item id is required"),
        actualWeight: z.coerce
          .number()
          .positive("Actual weight must be greater than 0")
          .max(10000, "Actual weight looks too large"),
      })
    )
    .min(1, "Actual weights are required for every item"),
  collectionDate: z.string().optional(),
  notes: z.string().trim().max(1000).optional().default(""),
  proofImage: z.union([z.string().url("Proof image must be a valid URL"), z.literal("")]).optional(),
});

operatorRouter.post("/requests/:id/collect", async (req, res) => {
  const { id } = req.params;
  if (!Types.ObjectId.isValid(id)) throw new ApiError(404, "Request not found");
  const body = validate(collectSchema, req.body);

  const request = await CollectionRequestModel.findOne({ _id: id, assignedOperator: req.user!.id });
  if (!request) throw new ApiError(404, "Request not found");
  if (request.status !== "SCHEDULED") {
    throw new ApiError(400, `Waste can only be collected for SCHEDULED requests. Current status is ${request.status}.`);
  }

  // Every item must be given exactly one actual weight
  const inputMap = new Map<string, number>();
  for (const it of body.items) {
    if (inputMap.has(it.itemId)) throw new ApiError(422, "Duplicate item in the actual weight list.");
    inputMap.set(it.itemId, round2(it.actualWeight));
  }
  const requestItems = request.items as unknown as Array<Record<string, unknown> & { unitPrice: number; estimatedWeight: number; categoryName: string }>;
  if (inputMap.size !== requestItems.length) {
    throw new ApiError(422, `Actual weight is required for all ${requestItems.length} item(s).`);
  }

  let finalFee = 0;
  for (const item of requestItems) {
    const itemId = itemIdOf(item);
    if (!inputMap.has(itemId)) {
      throw new ApiError(422, `Actual weight is missing for "${String(item.categoryName)}".`);
    }
    const weight = inputMap.get(itemId)!;
    item.actualWeight = weight;
    // Final fee always uses the price snapshot saved when the request was created
    finalFee += weight * Number(item.unitPrice);
  }
  finalFee = round2(finalFee);

  let collectionDate = new Date();
  if (body.collectionDate) {
    const parsed = safeDate(body.collectionDate);
    if (!parsed) throw new ApiError(422, "Collection date is invalid.");
    if (parsed.getTime() > Date.now() + 24 * 60 * 60 * 1000) {
      throw new ApiError(422, "Collection date cannot be in the future.");
    }
    collectionDate = parsed;
  }

  request.set("collection", {
    date: collectionDate,
    notes: body.notes || "",
    proofImage: body.proofImage || undefined,
    collectedAt: new Date(),
    collectedBy: req.user!.id,
  });
  request.finalFee = finalFee;
  request.status = "COLLECTED";
  request.markModified("items");
  request.statusHistory.push({
    status: "COLLECTED",
    at: new Date(),
    by: req.user!.id,
    note: `Waste collected. Final fee calculated from actual weights: ৳${finalFee.toFixed(2)}`,
  });
  await request.save();

  await notify(
    request.customer,
    "WASTE_COLLECTED",
    "Waste collected",
    `Your waste for request ${request.requestNumber} has been collected. The final fee is ৳${finalFee.toFixed(2)} and will be ready for payment shortly.`,
    `/dashboard/requests/${request._id}`
  );

  ok(res, request);
});

// ─────────────────────────────────────────────────────────────
// POST /api/operator/requests/:id/confirm-fee — COLLECTED → AWAITING_PAYMENT
// ─────────────────────────────────────────────────────────────
operatorRouter.post("/requests/:id/confirm-fee", async (req, res) => {
  const { id } = req.params;
  if (!Types.ObjectId.isValid(id)) throw new ApiError(404, "Request not found");

  const request = await CollectionRequestModel.findOne({ _id: id, assignedOperator: req.user!.id });
  if (!request) throw new ApiError(404, "Request not found");
  if (request.status !== "COLLECTED") {
    throw new ApiError(400, `Only COLLECTED requests can be sent for payment. Current status is ${request.status}.`);
  }
  const finalFee = round2(Number(request.finalFee ?? 0));
  if (!request.finalFee && request.finalFee !== 0) {
    throw new ApiError(400, "Actual weights must be recorded before confirming the final fee.");
  }
  if (finalFee <= 0) {
    throw new ApiError(
      400,
      "The final fee is ৳0.00 so no online payment is needed. Please ask the administrator to review the price of the collected categories."
    );
  }

  request.status = "AWAITING_PAYMENT";
  request.paymentStatus = "UNPAID";
  request.statusHistory.push({
    status: "AWAITING_PAYMENT",
    at: new Date(),
    by: req.user!.id,
    note: `Final fee ৳${finalFee.toFixed(2)} confirmed and sent to customer for payment`,
  });
  await request.save();

  await notify(
    request.customer,
    "FINAL_FEE_READY",
    "Final fee ready for payment",
    `Final fee for request ${request.requestNumber} is ৳${finalFee.toFixed(2)}. Please complete the payment from your request details page.`,
    `/dashboard/requests/${request._id}`
  );

  ok(res, request);
});

// ─────────────────────────────────────────────────────────────
// Recycling (paid / completed requests assigned to this operator)
// ─────────────────────────────────────────────────────────────
function progressOf(items: unknown[] | undefined) {
  const list = (items || []) as Array<{ recycling?: { status?: string } }>;
  const processed = list.filter((it) => it.recycling?.status === "PROCESSED").length;
  return { processed, total: list.length };
}

// Active recycling centers for the operator's recycling forms
operatorRouter.get("/recycling-centers", async (_req, res) => {
  const centers = await RecyclingCenterModel.find({ isActive: true }, { name: 1, city: 1 }).sort({ name: 1 }).lean();
  ok(res, centers.map((c) => ({ id: String(c._id), name: c.name, city: c.city || "" })));
});

operatorRouter.get("/recycling", async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>, 8, 50);
  const search = String(req.query.search || "").trim();
  const progress = String(req.query.progress || "").trim();
  const sort = String(req.query.sort || "newest");

  const filter: Record<string, unknown> = { assignedOperator: req.user!.id, status: { $in: ["PAID", "COMPLETED"] } };
  if (progress === "pending") filter.status = "PAID";
  if (progress === "completed") filter.status = "COMPLETED";

  if (search) {
    const rx = { $regex: escapeRegex(search), $options: "i" };
    const customers = await UserModel.find({ role: "customer", $or: [{ name: rx }, { email: rx }] }, { _id: 1 }).lean();
    filter.$or = [{ requestNumber: rx }, { customer: { $in: customers.map((c) => c._id) } }];
  }

  const sortOption: Record<string, 1 | -1> =
    sort === "oldest" ? { createdAt: 1 } : sort === "weight_high" ? { finalFee: -1 } : { createdAt: -1 };

  const [items, total] = await Promise.all([
    CollectionRequestModel.find(filter)
      .sort(sortOption)
      .skip(skip)
      .limit(limit)
      .select("requestNumber status paymentStatus finalFee items pickup collection createdAt updatedAt customer")
      .populate("customer", "name email image")
      .lean(),
    CollectionRequestModel.countDocuments(filter),
  ]);

  const data = items.map((r) => ({ ...r, progress: progressOf(r.items as unknown[]) }));
  res.json({ success: true, ...paginated(data, total, page, limit) });
});

operatorRouter.get("/recycling/:requestId", async (req, res) => {
  const { requestId } = req.params;
  if (!Types.ObjectId.isValid(requestId)) throw new ApiError(404, "Request not found");
  const request = await CollectionRequestModel.findOne({
    _id: requestId,
    assignedOperator: req.user!.id,
    status: { $in: ["PAID", "COMPLETED"] },
  })
    .populate("customer", "name email phoneNumber image")
    .populate("items.recycling.recyclingCenter", "name city")
    .lean();
  if (!request) throw new ApiError(404, "Recycling record not found");
  ok(res, { ...request, progress: progressOf(request.items as unknown[]) });
});

const recyclingSchema = z.object({
  items: z
    .array(
      z.object({
        itemId: z.string().min(1),
        recyclableWeight: z.coerce.number().min(0, "Recyclable weight cannot be negative").max(10000).nullable().optional(),
        nonRecyclableWeight: z.coerce.number().min(0, "Non-recyclable weight cannot be negative").max(10000).nullable().optional(),
        recyclingCenterId: z.string().nullable().optional(),
        notes: z.string().trim().max(500).optional().default(""),
        status: z.enum(["PENDING", "PROCESSED"]),
      })
    )
    .min(1, "No items supplied for recycling"),
});

// PUT /api/operator/recycling/:requestId — save recycling processing for one or more items
operatorRouter.put("/recycling/:requestId", async (req, res) => {
  const { requestId } = req.params;
  if (!Types.ObjectId.isValid(requestId)) throw new ApiError(404, "Request not found");
  const body = validate(recyclingSchema, req.body);

  const request = await CollectionRequestModel.findOne({ _id: requestId, assignedOperator: req.user!.id });
  if (!request) throw new ApiError(404, "Recycling record not found");
  if (request.status === "COMPLETED") {
    throw new ApiError(400, "This recycling record is already completed and can no longer be changed.");
  }
  if (request.status !== "PAID") {
    throw new ApiError(400, "Recycling can only be recorded after the customer's payment is verified (PAID).");
  }

  const requestItems = request.items as unknown as Array<
    Record<string, unknown> & {
      categoryName: string;
      actualWeight?: number;
      recycling?: { status?: string; notes?: string; [key: string]: unknown };
    }
  >;
  const byId = new Map(requestItems.map((it) => [itemIdOf(it), it]));

  const seen = new Set<string>();
  for (const input of body.items) {
    if (seen.has(input.itemId)) throw new ApiError(422, "Duplicate item in the recycling payload.");
    seen.add(input.itemId);
    const item = byId.get(input.itemId);
    if (!item) throw new ApiError(422, "One or more items do not belong to this request.");
    if (typeof item.actualWeight !== "number" || item.actualWeight <= 0) {
      throw new ApiError(400, `Actual weight is missing for "${item.categoryName}".`);
    }

    const itemName = String(item.categoryName);
    const current = item.recycling || {};
    const actual = round2(item.actualWeight);

    /** Optional recycling center: when supplied it must exist and be active. */
    const resolveCenter = async () => {
      const centerId = (input.recyclingCenterId || "").trim();
      if (!centerId) return null;
      if (!Types.ObjectId.isValid(centerId)) {
        throw new ApiError(422, `The selected recycling center for "${itemName}" is invalid.`);
      }
      const found = await RecyclingCenterModel.findById(centerId).lean();
      if (!found || found.isActive === false) {
        throw new ApiError(422, `The selected recycling center for "${itemName}" is not active. Please choose an active center.`);
      }
      return found;
    };

    if (input.status === "PENDING") {
      // Draft / in-progress save: nothing is mandatory yet, but any values the
      // operator entered are validated and kept so they are not lost on reload.
      const next = { ...current, status: "PENDING", notes: input.notes || "" } as Record<string, unknown>;

      const hasRecyclable = input.recyclableWeight !== undefined && input.recyclableWeight !== null;
      const hasNonRecyclable = input.nonRecyclableWeight !== undefined && input.nonRecyclableWeight !== null;
      const recyclable = hasRecyclable ? round2(input.recyclableWeight as number) : undefined;
      const nonRecyclable = hasNonRecyclable ? round2(input.nonRecyclableWeight as number) : undefined;

      if (recyclable !== undefined && recyclable > actual + 0.005) {
        throw new ApiError(422, `For "${itemName}", recyclable weight (${recyclable} kg) cannot exceed the actual collected weight (${actual} kg).`);
      }
      if (nonRecyclable !== undefined && nonRecyclable > actual + 0.005) {
        throw new ApiError(422, `For "${itemName}", non-recyclable weight (${nonRecyclable} kg) cannot exceed the actual collected weight (${actual} kg).`);
      }
      if (recyclable !== undefined && nonRecyclable !== undefined && round2(recyclable + nonRecyclable) > actual + 0.005) {
        throw new ApiError(
          422,
          `For "${itemName}", recyclable (${recyclable} kg) + non-recyclable (${nonRecyclable} kg) cannot exceed the actual collected weight (${actual} kg).`
        );
      }
      if (recyclable !== undefined) next.recyclableWeight = recyclable;
      if (nonRecyclable !== undefined) next.nonRecyclableWeight = nonRecyclable;

      const center = await resolveCenter();
      if (center) {
        next.recyclingCenter = center._id;
        next.recyclingCenterName = center.name;
      }

      // A pending item is not processed yet
      delete next.processedAt;
      delete next.processedBy;

      item.recycling = next as never;
      continue;
    }

    // PROCESSED — strict validation (recycling center is optional per the brief)
    if (input.recyclableWeight === undefined || input.recyclableWeight === null) {
      throw new ApiError(422, `Recyclable weight is required for "${itemName}".`);
    }
    if (input.nonRecyclableWeight === undefined || input.nonRecyclableWeight === null) {
      throw new ApiError(422, `Non-recyclable weight is required for "${itemName}".`);
    }
    const recyclable = round2(input.recyclableWeight);
    const nonRecyclable = round2(input.nonRecyclableWeight);
    if (Math.abs(round2(recyclable + nonRecyclable) - actual) > 0.005) {
      throw new ApiError(
        422,
        `For "${itemName}", recyclable weight (${recyclable} kg) + non-recyclable weight (${nonRecyclable} kg) must equal the actual collected weight (${actual} kg).`
      );
    }
    const center = await resolveCenter();

    item.recycling = {
      ...current,
      recyclableWeight: recyclable,
      nonRecyclableWeight: nonRecyclable,
      recyclingCenter: center ? center._id : null,
      recyclingCenterName: center ? center.name : "",
      notes: input.notes || "",
      status: "PROCESSED",
      processedAt: new Date(),
      processedBy: req.user!.id,
    } as never;
  }

  request.markModified("items");
  await request.save();

  const fresh = await CollectionRequestModel.findById(request._id)
    .populate("customer", "name email phoneNumber image")
    .populate("items.recycling.recyclingCenter", "name city")
    .lean();
  ok(res, { ...fresh, progress: progressOf(fresh?.items as unknown[]) });
});

// POST /api/operator/recycling/:requestId/complete — all items PROCESSED → COMPLETED
operatorRouter.post("/recycling/:requestId/complete", async (req, res) => {
  const { requestId } = req.params;
  if (!Types.ObjectId.isValid(requestId)) throw new ApiError(404, "Request not found");

  const request = await CollectionRequestModel.findOne({ _id: requestId, assignedOperator: req.user!.id });
  if (!request) throw new ApiError(404, "Recycling record not found");
  if (request.status === "COMPLETED") throw new ApiError(400, "This recycling record is already completed.");
  if (request.status !== "PAID") {
    throw new ApiError(400, "Recycling can only be completed for PAID requests.");
  }

  const items = request.items as unknown as Array<{
    categoryName: string;
    actualWeight?: number;
    recycling?: { status?: string; recyclableWeight?: number; nonRecyclableWeight?: number; recyclingCenter?: unknown };
  }>;
  const incomplete: string[] = [];
  for (const item of items) {
    const rec = item.recycling;
    const validWeights =
      typeof rec?.recyclableWeight === "number" &&
      typeof rec?.nonRecyclableWeight === "number" &&
      typeof item.actualWeight === "number" &&
      Math.abs(round2(rec.recyclableWeight + rec.nonRecyclableWeight) - round2(item.actualWeight)) <= 0.005;
    if (rec?.status !== "PROCESSED" || !validWeights) {
      incomplete.push(String(item.categoryName));
    }
  }
  if (incomplete.length > 0) {
    throw new ApiError(
      400,
      `All waste items must be processed before completing recycling. Still pending: ${incomplete.join(", ")}.`
    );
  }

  request.status = "COMPLETED";
  request.statusHistory.push({
    status: "COMPLETED",
    at: new Date(),
    by: req.user!.id,
    note: "Recycling and processing completed for all items",
  });
  await request.save();

  await notify(
    request.customer,
    "RECYCLING_COMPLETED",
    "Recycling completed",
    `All waste from request ${request.requestNumber} has been processed and recycled. Thank you for recycling with SmartWaste!`,
    `/dashboard/requests/${request._id}`
  );

  const fresh = await CollectionRequestModel.findById(request._id)
    .populate("customer", "name email phoneNumber image")
    .populate("items.recycling.recyclingCenter", "name city")
    .lean();
  ok(res, { ...fresh, progress: progressOf(fresh?.items as unknown[]) });
});

// ─────────────────────────────────────────────────────────────
// GET /api/operator/profile — own profile + work stats
// ─────────────────────────────────────────────────────────────
operatorRouter.get("/profile", async (req, res) => {
  const me = oid(req.user!.id);
  const [user, statusAgg, weightAgg] = await Promise.all([
    UserModel.findById(me, { name: 1, email: 1, phoneNumber: 1, image: 1, role: 1, isActive: 1, createdAt: 1 }).lean(),
    CollectionRequestModel.aggregate([
      { $match: { assignedOperator: me } },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
    CollectionRequestModel.aggregate([
      { $match: { assignedOperator: me } },
      { $unwind: "$items" },
      { $group: { _id: null, total: { $sum: { $ifNull: ["$items.actualWeight", 0] } } } },
    ]),
  ]);
  if (!user) throw new ApiError(404, "Account not found");
  const counts: Record<string, number> = {};
  for (const row of statusAgg) counts[row._id as string] = row.count as number;
  ok(res, {
    user: { id: String(user._id), ...user, _id: undefined },
    stats: {
      assignedRequests: statusAgg.reduce((s, r) => s + (r.count as number), 0),
      completedRequests: counts.COMPLETED || 0,
      upcomingPickups: (counts.APPROVED || 0) + (counts.SCHEDULED || 0),
      totalCollectedWeight: round2(weightAgg[0]?.total || 0),
      statusCounts: counts,
    },
  });
});

// Keep imports used for typing clarity
export type { PaymentStatus, RequestStatus };
