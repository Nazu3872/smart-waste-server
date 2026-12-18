import { Router } from "express";
import { randomInt } from "node:crypto";
import { Types } from "mongoose";
import { env, isSslcommerzConfigured } from "../config/env.js";
import { ApiError, escapeRegex, ok, paginated, parsePagination, round2 } from "../lib/http.js";
import { notify } from "../lib/notify.js";
import { initSession, verifyTransaction, type GatewayValidation } from "../lib/sslcommerz.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { CollectionRequestModel } from "../models/CollectionRequest.js";
import { PaymentModel } from "../models/Payment.js";
import { UserModel } from "../models/User.js";

export const paymentsRouter = Router();

const resultUrl = (tranId: string, state?: string) =>
  `${env.clientUrl}/dashboard/payments/result?tran_id=${encodeURIComponent(tranId)}${state ? `&state=${state}` : ""}`;

/**
 * Server-side payment verification + idempotent status update.
 * Never trusts frontend/redirect params directly — always verifies with SSLCommerz.
 */
async function finalizeVerifiedPayment(tranId: string, valId?: string) {
  const payment = await PaymentModel.findOne({ transactionId: tranId });
  if (!payment) return { ok: false as const, reason: "Payment record not found" };
  if (payment.status === "PAID") return { ok: true as const, alreadyPaid: true };

  const request = await CollectionRequestModel.findById(payment.request);
  if (!request) return { ok: false as const, reason: "Collection request not found" };
  if (request.paymentStatus === "PAID") return { ok: true as const, alreadyPaid: true };
  if (request.status !== "AWAITING_PAYMENT") return { ok: false as const, reason: "Request is not awaiting payment" };

  // Never allow multiple successful payments for the same request
  const existingPaid = await PaymentModel.exists({ request: payment.request, status: "PAID" });
  if (existingPaid) return { ok: true as const, alreadyPaid: true };

  if (!isSslcommerzConfigured()) return { ok: false as const, reason: "Payment gateway is not configured" };

  let verification: GatewayValidation;
  try {
    verification = await verifyTransaction(tranId, valId);
  } catch (err) {
    return { ok: false as const, reason: `Gateway verification error: ${(err as Error).message}` };
  }
  if (!verification.ok) return { ok: false as const, reason: verification.reason || "Payment verification failed" };
  if (verification.transactionId !== tranId) return { ok: false as const, reason: "Transaction id mismatch" };
  if (verification.amount === undefined || Math.abs(verification.amount - payment.amount) > 0.01) {
    return { ok: false as const, reason: "Paid amount does not match the payable amount" };
  }

  // Atomically move this payment to PAID (partial unique index also blocks duplicates)
  let updatedPayment;
  try {
    updatedPayment = await PaymentModel.findOneAndUpdate(
      { _id: payment._id, status: { $ne: "PAID" } },
      {
        $set: {
          status: "PAID",
          paidAt: new Date(),
          gatewayTransactionId: verification.bankTransactionId,
          gatewayValidationId: verification.validationId || valId,
          method: verification.method || "SSLCommerz",
          gatewayResponse: verification.raw,
        },
        $unset: { failureReason: 1 },
      },
      { new: true }
    );
  } catch (err) {
    if ((err as { code?: number }).code === 11000) return { ok: true as const, alreadyPaid: true };
    throw err;
  }
  if (!updatedPayment) return { ok: true as const, alreadyPaid: true };

  const updatedRequest = await CollectionRequestModel.findOneAndUpdate(
    { _id: request._id, paymentStatus: { $ne: "PAID" }, status: "AWAITING_PAYMENT" },
    {
      $set: { paymentStatus: "PAID", status: "PAID" },
      $push: {
        statusHistory: {
          status: "PAID",
          at: new Date(),
          note: `Payment verified via SSLCommerz (${updatedPayment.transactionId})`,
        },
      },
    },
    { new: true }
  );

  if (updatedRequest) {
    await notify(
      updatedRequest.customer,
      "PAYMENT_COMPLETED",
      "Payment completed",
      `We received your payment of ৳${updatedPayment.amount.toFixed(2)} for request ${updatedRequest.requestNumber}. The operator will now record the recycling process.`,
      `/dashboard/requests/${updatedRequest._id}`
    );
  }

  return { ok: true as const, paid: true };
}

/** Marks a pending payment attempt as FAILED or CANCELLED — never touches a PAID payment/request. */
async function markAttemptFailed(tranId: string, status: "FAILED" | "CANCELLED", reason: string) {
  const payment = await PaymentModel.findOne({ transactionId: tranId }).lean();
  if (!payment || payment.status === "PAID") return;

  await PaymentModel.updateOne(
    { _id: payment._id, status: "PENDING" },
    { $set: { status, failureReason: reason } }
  );

  // Only update the request when no successful payment exists
  const paidExists = await PaymentModel.exists({ request: payment.request, status: "PAID" });
  if (paidExists) return;

  await CollectionRequestModel.updateOne(
    { _id: payment.request, status: "AWAITING_PAYMENT", paymentStatus: { $ne: "PAID" } },
    { $set: { paymentStatus: "FAILED" } }
  );
}

// ─────────────────────────────────────────────────────────────
// Gateway callbacks (public; always verified server-side)
// ─────────────────────────────────────────────────────────────
type AnyRecord = Record<string, unknown>;
const collect = (req: { query: unknown; body: unknown }): AnyRecord => ({
  ...(req.query as AnyRecord),
  ...((req.body as AnyRecord) || {}),
});

paymentsRouter.post("/ipn", async (req, res) => {
  const data = (req.body || {}) as AnyRecord;
  const tranId = String(data.tran_id || "");
  const status = String(data.status || "").toUpperCase();
  try {
    if (tranId) {
      if (status === "VALID" || status === "VALIDATED") {
        const result = await finalizeVerifiedPayment(tranId, data.val_id ? String(data.val_id) : undefined);
        if (!result.ok) console.warn("[payments/ipn] not finalized:", result.reason);
      } else if (status === "FAILED") {
        await markAttemptFailed(tranId, "FAILED", "Gateway reported a failed payment");
      } else if (status === "CANCELLED") {
        await markAttemptFailed(tranId, "CANCELLED", "Gateway reported a cancelled payment");
      }
    }
  } catch (err) {
    console.error("[payments/ipn] error:", err);
  }
  res.status(200).send("OK");
});

async function handleSuccess(req: Parameters<typeof collect>[0], res: import("express").Response) {
  const data = collect(req);
  const tranId = String(data.tran_id || "");
  if (!tranId) {
    res.redirect(resultUrl("", "invalid"));
    return;
  }
  let state = "pending";
  try {
    const result = await finalizeVerifiedPayment(tranId, data.val_id ? String(data.val_id) : undefined);
    if (result.ok) state = "success";
    else console.warn("[payments/success] not finalized:", result.reason);
  } catch (err) {
    console.error("[payments/success] error:", err);
    state = "failed";
  }
  res.redirect(resultUrl(tranId, state));
}

paymentsRouter.get("/success", handleSuccess);
paymentsRouter.post("/success", handleSuccess);

async function handleFail(req: Parameters<typeof collect>[0], res: import("express").Response) {
  const tranId = String(collect(req).tran_id || "");
  try {
    if (tranId) await markAttemptFailed(tranId, "FAILED", "Payment failed or was declined at the gateway");
  } catch (err) {
    console.error("[payments/fail] error:", err);
  }
  res.redirect(resultUrl(tranId, "failed"));
}
paymentsRouter.get("/fail", handleFail);
paymentsRouter.post("/fail", handleFail);

async function handleCancel(req: Parameters<typeof collect>[0], res: import("express").Response) {
  const tranId = String(collect(req).tran_id || "");
  try {
    if (tranId) await markAttemptFailed(tranId, "CANCELLED", "Payment was cancelled by the customer");
  } catch (err) {
    console.error("[payments/cancel] error:", err);
  }
  res.redirect(resultUrl(tranId, "cancelled"));
}
paymentsRouter.get("/cancel", handleCancel);
paymentsRouter.post("/cancel", handleCancel);

// ─────────────────────────────────────────────────────────────
// Customer payment endpoints
// ─────────────────────────────────────────────────────────────

// POST /api/payments/checkout — create an SSLCommerz session for an AWAITING_PAYMENT request
paymentsRouter.post("/checkout", requireAuth, requireRole("customer"), async (req, res) => {
  const requestId = String(req.body?.requestId || "");
  if (!Types.ObjectId.isValid(requestId)) throw new ApiError(400, "Invalid request id");

  const request = await CollectionRequestModel.findOne({ _id: requestId, customer: req.user!.id });
  if (!request) throw new ApiError(404, "Request not found");
  if (request.paymentStatus === "PAID") throw new ApiError(400, "This request has already been paid.");
  if (request.status !== "AWAITING_PAYMENT") {
    throw new ApiError(400, "This request is not awaiting payment. Payments are only possible once the final fee is ready.");
  }
  const alreadyPaid = await PaymentModel.exists({ request: request._id, status: "PAID" });
  if (alreadyPaid) throw new ApiError(400, "This request has already been paid.");

  const amount = round2(Number(request.finalFee ?? 0));
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new ApiError(400, "The final fee is not available for this request.");
  }
  if (!isSslcommerzConfigured()) {
    throw new ApiError(503, "The payment gateway is not configured yet. Please add SSLCommerz sandbox credentials to the server environment.");
  }

  const customer = await UserModel.findById(req.user!.id).lean();

  // Unique transaction id (our tran_id)
  let transactionId = "";
  for (let attempt = 0; attempt < 8; attempt++) {
    transactionId = `SWP-${request.requestNumber.replace(/[^A-Za-z0-9]/g, "")}-${randomInt(1000, 10000)}`;
    const exists = await PaymentModel.exists({ transactionId });
    if (!exists) break;
  }

  let session;
  try {
    session = await initSession({
      amount,
      transactionId,
      productName: `Waste collection ${request.requestNumber}`,
      customer: {
        name: customer?.name || req.user!.name,
        email: customer?.email || req.user!.email,
        phone: customer?.phoneNumber || "01700000000",
        address: request.pickup?.address || "Dhaka",
        city: request.pickup?.city || "Dhaka",
      },
    });
  } catch (err) {
    throw new ApiError(502, `Could not start the payment session: ${(err as Error).message}`);
  }

  // New attempt supersedes any older pending attempt for the same request
  await PaymentModel.updateMany(
    { request: request._id, status: "PENDING" },
    { $set: { status: "CANCELLED", failureReason: "Superseded by a new payment attempt" } }
  );

  const payment = await PaymentModel.create({
    request: request._id,
    requestNumber: request.requestNumber,
    customer: req.user!.id,
    amount,
    currency: "BDT",
    gateway: "sslcommerz",
    transactionId,
    sessionKey: session.sessionKey,
    status: "PENDING",
  });

  await CollectionRequestModel.updateOne(
    { _id: request._id, paymentStatus: { $ne: "PAID" } },
    { $set: { paymentStatus: "PENDING" } }
  );

  ok(res, { gatewayUrl: session.gatewayUrl, paymentId: String(payment._id), transactionId }, 201);
});

// GET /api/payments/tran/:tranId — own payment lookup by transaction id (used by the result page)
paymentsRouter.get("/tran/:tranId", requireAuth, requireRole("customer"), async (req, res) => {
  const payment = await PaymentModel.findOne({ transactionId: req.params.tranId, customer: req.user!.id })
    .populate("request", "requestNumber status paymentStatus estimatedFee finalFee")
    .lean();
  if (!payment) throw new ApiError(404, "Payment not found");
  ok(res, payment);
});

// GET /api/payments — own payment history (search/filter/sort/pagination)
paymentsRouter.get("/", requireAuth, requireRole("customer"), async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query as AnyRecord, 8, 50);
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
      .populate("request", "requestNumber status estimatedFee finalFee")
      .lean(),
    PaymentModel.countDocuments(filter),
  ]);

  res.json({ success: true, ...paginated(items, total, page, limit) });
});

// GET /api/payments/:id — own payment details
paymentsRouter.get("/:id", requireAuth, requireRole("customer"), async (req, res) => {
  const id = String(req.params.id || "");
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
