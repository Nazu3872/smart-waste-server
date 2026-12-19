import { Router, type Request, type Response } from "express";
import { randomInt } from "node:crypto";
import { Types } from "mongoose";
import { activePaymentGateway, env, isSslcommerzConfigured, isStripeConfigured } from "../config/env.js";
import { ApiError, escapeRegex, ok, paginated, parsePagination, round2 } from "../lib/http.js";
import { notify } from "../lib/notify.js";
import { initSession, verifyTransaction, type GatewayValidation } from "../lib/sslcommerz.js";
import { constructStripeEvent, createCheckoutSession, retrieveCheckoutSession } from "../lib/stripe.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { CollectionRequestModel } from "../models/CollectionRequest.js";
import { PaymentModel } from "../models/Payment.js";
import { UserModel } from "../models/User.js";

export const paymentsRouter = Router();

const resultUrl = (tranId: string, state?: string) =>
  `${env.clientUrl}/dashboard/payments/result?tran_id=${encodeURIComponent(tranId)}${state ? `&state=${state}` : ""}`;

type AnyRecord = Record<string, unknown>;
type FinalizeResult = { ok: true; alreadyPaid?: boolean; paid?: boolean } | { ok: false; reason: string };

/**
 * Applies a server-verified gateway result to the payment and its request.
 * Shared by Stripe and SSLCommerz. `verification` must always come from a
 * server-side gateway API call, never from redirect/query parameters.
 * Idempotent: a request can only ever become PAID once.
 */
async function applyVerifiedPayment(
  payment: { _id: Types.ObjectId; request: Types.ObjectId; transactionId: string; amount: number; currency?: string | null },
  gatewayLabel: "SSLCommerz" | "Stripe",
  verification: GatewayValidation
): Promise<FinalizeResult> {
  if (!verification.ok) return { ok: false, reason: verification.reason || "Payment verification failed" };
  if (verification.transactionId !== payment.transactionId) return { ok: false, reason: "Transaction id mismatch" };
  if (verification.amount === undefined || Math.abs(verification.amount - payment.amount) > 0.01) {
    return { ok: false, reason: "Paid amount does not match the payable amount" };
  }
  if (verification.currency && payment.currency && verification.currency.toUpperCase() !== payment.currency.toUpperCase()) {
    return { ok: false, reason: "Paid currency does not match the requested currency" };
  }

  const request = await CollectionRequestModel.findById(payment.request);
  if (!request) return { ok: false, reason: "Collection request not found" };
  if (request.paymentStatus === "PAID") return { ok: true, alreadyPaid: true };
  if (request.status !== "AWAITING_PAYMENT") return { ok: false, reason: "Request is not awaiting payment" };

  // Never allow multiple successful payments for the same request
  const existingPaid = await PaymentModel.exists({ request: payment.request, status: "PAID" });
  if (existingPaid) return { ok: true, alreadyPaid: true };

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
          gatewayValidationId: verification.validationId,
          method: verification.method || gatewayLabel,
          gatewayResponse: verification.raw,
        },
        $unset: { failureReason: 1 },
      },
      { new: true }
    );
  } catch (err) {
    if ((err as { code?: number }).code === 11000) return { ok: true, alreadyPaid: true };
    throw err;
  }
  if (!updatedPayment) return { ok: true, alreadyPaid: true };

  const updatedRequest = await CollectionRequestModel.findOneAndUpdate(
    { _id: request._id, paymentStatus: { $ne: "PAID" }, status: "AWAITING_PAYMENT" },
    {
      $set: { paymentStatus: "PAID", status: "PAID" },
      $push: {
        statusHistory: {
          status: "PAID",
          at: new Date(),
          note: `Payment verified via ${gatewayLabel} (${updatedPayment.transactionId})`,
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

  return { ok: true, paid: true };
}

/** Server-side SSLCommerz verification + idempotent status update. */
async function finalizeVerifiedPayment(tranId: string, valId?: string): Promise<FinalizeResult> {
  const payment = await PaymentModel.findOne({ transactionId: tranId });
  if (!payment) return { ok: false, reason: "Payment record not found" };
  if (payment.status === "PAID") return { ok: true, alreadyPaid: true };
  if (payment.gateway && payment.gateway !== "sslcommerz") return { ok: false, reason: "Transaction does not belong to SSLCommerz" };
  if (!isSslcommerzConfigured()) return { ok: false, reason: "Payment gateway is not configured" };

  let verification: GatewayValidation;
  try {
    verification = await verifyTransaction(tranId, valId);
  } catch (err) {
    return { ok: false, reason: `Gateway verification error: ${(err as Error).message}` };
  }

  return applyVerifiedPayment(payment, "SSLCommerz", verification);
}

/** Server-side Stripe Checkout verification by session id + idempotent status update. */
async function finalizeStripePayment(sessionId: string): Promise<FinalizeResult & { tranId?: string }> {
  const payment = await PaymentModel.findOne({ gateway: "stripe", sessionKey: sessionId });
  if (!payment) return { ok: false, reason: "Payment record not found" };
  if (payment.status === "PAID") return { ok: true, alreadyPaid: true, tranId: payment.transactionId };
  if (!isStripeConfigured()) return { ok: false, reason: "Stripe is not configured", tranId: payment.transactionId };

  const verification = await retrieveCheckoutSession(sessionId);
  if (!verification.ok) {
    return { ok: false, reason: verification.reason || "Stripe payment is not complete", tranId: payment.transactionId };
  }
  if (verification.transactionId !== payment.transactionId) {
    return { ok: false, reason: "Transaction id mismatch", tranId: payment.transactionId };
  }

  const result = await applyVerifiedPayment(payment, "Stripe", verification);
  return { ...result, tranId: payment.transactionId };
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

async function handleSuccess(req: Parameters<typeof collect>[0], res: Response) {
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

async function handleFail(req: Parameters<typeof collect>[0], res: Response) {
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

async function handleCancel(req: Parameters<typeof collect>[0], res: Response) {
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
// Stripe Checkout callbacks
// ─────────────────────────────────────────────────────────────

// GET /api/payments/stripe/return?session_id=... — Stripe sends the customer here after payment
paymentsRouter.get("/stripe/return", async (req, res) => {
  const sessionId = String(req.query.session_id || "");
  if (!sessionId) {
    res.redirect(resultUrl("", "invalid"));
    return;
  }
  let tranId = "";
  let state = "pending";
  try {
    const result = await finalizeStripePayment(sessionId);
    tranId = result.tranId || "";
    if (result.ok) {
      state = "success";
    } else {
      console.warn("[payments/stripe/return] not finalized:", result.reason);
      state = "failed";
    }
  } catch (err) {
    console.error("[payments/stripe/return] error:", err);
    state = "failed";
  }
  res.redirect(resultUrl(tranId, state));
});

// GET /api/payments/stripe/cancel?session_id=... — customer backed out of Stripe Checkout
paymentsRouter.get("/stripe/cancel", async (req, res) => {
  const sessionId = String(req.query.session_id || "");
  let tranId = "";
  try {
    if (sessionId) {
      const payment = await PaymentModel.findOne({ gateway: "stripe", sessionKey: sessionId }).lean();
      if (payment) {
        tranId = payment.transactionId;
        await markAttemptFailed(tranId, "CANCELLED", "Payment was cancelled at Stripe Checkout");
      }
    }
  } catch (err) {
    console.error("[payments/stripe/cancel] error:", err);
  }
  res.redirect(resultUrl(tranId, tranId ? "cancelled" : "invalid"));
});

/**
 * POST /api/payments/stripe/webhook — mounted in app.ts with express.raw()
 * before the JSON parser, so the signature is verified against the raw body.
 */
export async function stripeWebhookHandler(req: Request, res: Response) {
  try {
    if (!isStripeConfigured()) {
      res.status(503).json({ success: false, message: "Stripe is not configured" });
      return;
    }
    if (!env.stripe.webhookSecret) {
      console.warn("[payments/stripe/webhook] STRIPE_WEBHOOK_SECRET is not set; ignoring webhook");
      res.status(400).json({ success: false, message: "Stripe webhook secret is not configured" });
      return;
    }

    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(typeof req.body === "string" ? req.body : "");
    const event = constructStripeEvent(rawBody, req.header("stripe-signature"), env.stripe.webhookSecret);
    const type = String(event.type || "");
    const data = ((event.data as AnyRecord | undefined)?.object || {}) as AnyRecord;
    const sessionId = typeof data.id === "string" ? data.id : "";

    if (sessionId && (type === "checkout.session.completed" || type === "checkout.session.async_payment_succeeded")) {
      const result = await finalizeStripePayment(sessionId);
      if (!result.ok) console.warn(`[payments/stripe/webhook] ${type} not finalized:`, result.reason);
    } else if (sessionId && type === "checkout.session.expired") {
      const payment = await PaymentModel.findOne({ gateway: "stripe", sessionKey: sessionId }).lean();
      if (payment) await markAttemptFailed(payment.transactionId, "CANCELLED", "Stripe Checkout session expired");
    }

    res.status(200).json({ received: true });
  } catch (err) {
    console.warn("[payments/stripe/webhook] rejected:", (err as Error).message);
    res.status(400).json({ success: false, message: (err as Error).message || "Invalid webhook" });
  }
}

// ─────────────────────────────────────────────────────────────
// Customer payment endpoints
// ─────────────────────────────────────────────────────────────

// POST /api/payments/checkout — create a Stripe Checkout Session (or SSLCommerz session) for an AWAITING_PAYMENT request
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

  const gateway = activePaymentGateway();
  if (!gateway) {
    throw new ApiError(
      503,
      "No payment gateway is configured yet. Add Stripe test keys (STRIPE_SECRET_KEY) or SSLCommerz credentials to the server environment."
    );
  }

  const customer = await UserModel.findById(req.user!.id).lean();

  // Unique transaction id (our tran_id)
  let transactionId = "";
  for (let attempt = 0; attempt < 8; attempt++) {
    transactionId = `SWP-${request.requestNumber.replace(/[^A-Za-z0-9]/g, "")}-${randomInt(1000, 10000)}`;
    const exists = await PaymentModel.exists({ transactionId });
    if (!exists) break;
  }

  const productName = `Waste collection ${request.requestNumber}`;
  let gatewayUrl = "";
  let sessionKey: string | undefined;

  if (gateway === "stripe") {
    try {
      const session = await createCheckoutSession({
        amount,
        transactionId,
        productName,
        customerEmail: customer?.email || req.user!.email,
      });
      gatewayUrl = session.gatewayUrl;
      sessionKey = session.sessionId;
    } catch (err) {
      throw new ApiError(502, `Could not start the Stripe checkout: ${(err as Error).message}`);
    }
  } else {
    try {
      const session = await initSession({
        amount,
        transactionId,
        productName,
        customer: {
          name: customer?.name || req.user!.name,
          email: customer?.email || req.user!.email,
          phone: customer?.phoneNumber || "01700000000",
          address: request.pickup?.address || "Dhaka",
          city: request.pickup?.city || "Dhaka",
        },
      });
      gatewayUrl = session.gatewayUrl;
      sessionKey = session.sessionKey;
    } catch (err) {
      throw new ApiError(502, `Could not start the payment session: ${(err as Error).message}`);
    }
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
    gateway,
    transactionId,
    sessionKey,
    status: "PENDING",
  });

  await CollectionRequestModel.updateOne(
    { _id: request._id, paymentStatus: { $ne: "PAID" } },
    { $set: { paymentStatus: "PENDING" } }
  );

  ok(res, { gateway, gatewayUrl, paymentId: String(payment._id), transactionId }, 201);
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
