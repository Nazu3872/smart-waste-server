import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../config/env.js";

/** Result of a server-side payment verification call to Stripe. */
export interface GatewayValidation {
  ok: boolean;
  status?: string;
  amount?: number;
  currency?: string;
  transactionId?: string;
  bankTransactionId?: string;
  validationId?: string;
  method?: string;
  raw?: Record<string, unknown>;
  reason?: string;
}

const STRIPE_API = "https://api.stripe.com/v1";
const STRIPE_CURRENCY = "bdt";
const WEBHOOK_TOLERANCE_SECONDS = 300;

type StripeObject = Record<string, unknown>;

export interface StripeCheckoutInput {
  /** Amount in BDT (major units, e.g. 167.5). */
  amount: number;
  transactionId: string;
  productName: string;
  customerEmail?: string;
}

export interface StripeCheckoutResult {
  sessionId: string;
  gatewayUrl: string;
  raw: StripeObject;
}

async function stripeRequest(
  method: "GET" | "POST",
  path: string,
  form?: URLSearchParams,
  idempotencyKey?: string
): Promise<StripeObject> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${env.stripe.secretKey}`,
  };
  if (form) headers["Content-Type"] = "application/x-www-form-urlencoded";
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

  const res = await fetch(`${STRIPE_API}${path}`, {
    method,
    headers,
    body: form?.toString(),
    signal: AbortSignal.timeout(25000),
  });

  const data = (await res.json().catch(() => ({}))) as StripeObject;
  if (!res.ok) {
    const err = (data.error || {}) as StripeObject;
    const message = typeof err.message === "string" ? err.message : `Stripe request failed (${res.status})`;
    throw new Error(message);
  }
  return data;
}

/** Creates a hosted Stripe Checkout Session and returns its URL. */
export async function createCheckoutSession(input: StripeCheckoutInput): Promise<StripeCheckoutResult> {
  const params = new URLSearchParams();
  params.set("mode", "payment");
  params.set("success_url", `${env.serverUrl}/api/payments/stripe/return?session_id={CHECKOUT_SESSION_ID}`);
  params.set("cancel_url", `${env.serverUrl}/api/payments/stripe/cancel?session_id={CHECKOUT_SESSION_ID}`);
  params.set("client_reference_id", input.transactionId);
  params.set("metadata[tran_id]", input.transactionId);
  params.set("payment_intent_data[metadata][tran_id]", input.transactionId);
  params.set("line_items[0][quantity]", "1");
  params.set("line_items[0][price_data][currency]", STRIPE_CURRENCY);
  params.set("line_items[0][price_data][unit_amount]", String(Math.round(input.amount * 100)));
  params.set("line_items[0][price_data][product_data][name]", input.productName);
  if (input.customerEmail) params.set("customer_email", input.customerEmail);

  const raw = await stripeRequest("POST", "/checkout/sessions", params, `sw-checkout-${input.transactionId}`);
  const sessionId = typeof raw.id === "string" ? raw.id : "";
  const gatewayUrl = typeof raw.url === "string" ? raw.url : "";
  if (!sessionId || !gatewayUrl) throw new Error("Stripe did not return a checkout URL");

  return { sessionId, gatewayUrl, raw };
}

function titleCase(value: string): string {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}

function normalizeSession(session: StripeObject): GatewayValidation {
  const status = typeof session.status === "string" ? session.status : "";
  const paymentStatus = typeof session.payment_status === "string" ? session.payment_status : "";
  const amountTotal = typeof session.amount_total === "number" ? session.amount_total : undefined;
  const currency = typeof session.currency === "string" ? session.currency.toUpperCase() : undefined;

  const metadata = (session.metadata && typeof session.metadata === "object" ? session.metadata : {}) as StripeObject;
  const reference = typeof session.client_reference_id === "string" ? session.client_reference_id : "";
  const metaTranId = typeof metadata.tran_id === "string" ? metadata.tran_id : "";
  const transactionId = reference || metaTranId || undefined;

  const methodTypes = Array.isArray(session.payment_method_types)
    ? session.payment_method_types.map((item) => String(item))
    : [];
  const method = methodTypes.length ? `${methodTypes.map(titleCase).join(", ")} via Stripe` : "Stripe";

  // Server-side source of truth: only a completed session that is fully paid counts.
  const paid = status === "complete" && paymentStatus === "paid";

  return {
    ok: paid,
    status: paymentStatus || status,
    amount: amountTotal !== undefined ? amountTotal / 100 : undefined,
    currency,
    transactionId,
    bankTransactionId: typeof session.payment_intent === "string" ? session.payment_intent : undefined,
    validationId: typeof session.id === "string" ? session.id : undefined,
    method,
    raw: session,
    reason: paid ? undefined : `Stripe Checkout status: ${paymentStatus || status || "unknown"}`,
  };
}

/** Retrieves a Checkout Session from Stripe and verifies it server-side. */
export async function retrieveCheckoutSession(sessionId: string): Promise<GatewayValidation> {
  try {
    const session = await stripeRequest("GET", `/checkout/sessions/${encodeURIComponent(sessionId)}`);
    return normalizeSession(session);
  } catch (err) {
    return { ok: false, reason: `Stripe verification error: ${(err as Error).message}` };
  }
}

/**
 * Verifies the `Stripe-Signature` header on a raw webhook body and returns the parsed event.
 * Throws when the signature is missing, expired, or does not match the webhook secret.
 */
export function constructStripeEvent(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  secret: string
): StripeObject {
  if (!secret) throw new Error("Stripe webhook secret is not configured");
  if (!signatureHeader) throw new Error("Missing Stripe-Signature header");

  const raw = typeof rawBody === "string" ? rawBody : rawBody.toString("utf8");
  let timestamp = "";
  const signatures: string[] = [];

  for (const part of signatureHeader.split(",")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key === "t") timestamp = value;
    if (key === "v1" && value) signatures.push(value);
  }

  if (!timestamp || signatures.length === 0) throw new Error("Invalid Stripe-Signature header");
  const timestampNumber = Number(timestamp);
  const age = Math.abs(Math.floor(Date.now() / 1000) - timestampNumber);
  if (!Number.isFinite(timestampNumber) || age > WEBHOOK_TOLERANCE_SECONDS) {
    throw new Error("Stripe webhook timestamp is outside the tolerance");
  }

  const expected = createHmac("sha256", secret).update(`${timestamp}.${raw}`, "utf8").digest();
  const matched = signatures.some((signature) => {
    try {
      const candidate = Buffer.from(signature, "hex");
      return candidate.length === expected.length && timingSafeEqual(candidate, expected);
    } catch {
      return false;
    }
  });
  if (!matched) throw new Error("Stripe webhook signature verification failed");

  const event = JSON.parse(raw) as unknown;
  if (!event || typeof event !== "object") throw new Error("Invalid Stripe webhook payload");
  return event as StripeObject;
}
