import { env } from "../config/env.js";

function baseUrl() {
  return env.sslcommerz.isSandbox ? "https://sandbox.sslcommerz.com" : "https://securepay.sslcommerz.com";
}

export interface InitSessionInput {
  amount: number;
  transactionId: string;
  productName: string;
  customer: {
    name: string;
    email: string;
    phone: string;
    address: string;
    city: string;
  };
}

export interface InitSessionResult {
  gatewayUrl: string;
  sessionKey?: string;
  raw: Record<string, unknown>;
}

/** Creates a payment session through SSLCommerz and returns the GatewayPageURL. */
export async function initSession(input: InitSessionInput): Promise<InitSessionResult> {
  const { storeId, storePassword } = env.sslcommerz;
  const params = new URLSearchParams({
    store_id: storeId,
    store_passwd: storePassword,
    total_amount: input.amount.toFixed(2),
    currency: "BDT",
    tran_id: input.transactionId,
    success_url: `${env.serverUrl}/api/payments/success`,
    fail_url: `${env.serverUrl}/api/payments/fail`,
    cancel_url: `${env.serverUrl}/api/payments/cancel`,
    ipn_url: `${env.serverUrl}/api/payments/ipn`,
    cus_name: input.customer.name || "SmartWaste Customer",
    cus_email: input.customer.email,
    cus_add1: input.customer.address || "Dhaka",
    cus_add2: "",
    cus_city: input.customer.city || "Dhaka",
    cus_state: input.customer.city || "Dhaka",
    cus_postcode: "1000",
    cus_country: "Bangladesh",
    cus_phone: input.customer.phone || "01700000000",
    shipping_method: "NO",
    product_name: input.productName,
    product_category: "Waste Collection Service",
    product_profile: "non-physical",
    num_of_item: "1",
  });

  const res = await fetch(`${baseUrl()}/gwprocess/v4/api.php`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params.toString(),
  });

  const raw = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const gatewayUrl = typeof raw.GatewayPageURL === "string" ? raw.GatewayPageURL : "";

  if (!res.ok || raw.status !== "SUCCESS" || !gatewayUrl) {
    const reason = String(raw.failedreason || raw.error || "Could not create payment session with SSLCommerz");
    throw new Error(reason);
  }

  return {
    gatewayUrl,
    sessionKey: typeof raw.sessionkey === "string" ? raw.sessionkey : undefined,
    raw,
  };
}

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

const VALID_STATUSES = new Set(["VALID", "VALIDATED"]);

function extractTxn(data: unknown): Record<string, unknown> | null {
  if (!data || typeof data !== "object") return null;
  const obj = data as Record<string, unknown>;
  if (Array.isArray(obj.element) && obj.element.length > 0) {
    return obj.element[0] as Record<string, unknown>;
  }
  return obj;
}

function mapValidation(obj: Record<string, unknown>, raw: Record<string, unknown>): GatewayValidation {
  const status = String(obj.status || "").toUpperCase();
  const amountRaw = obj.amount ?? obj.store_amount;
  return {
    ok: VALID_STATUSES.has(status),
    status,
    amount: amountRaw !== undefined ? Number(amountRaw) : undefined,
    transactionId: obj.tran_id ? String(obj.tran_id) : undefined,
    bankTransactionId: obj.bank_tran_id ? String(obj.bank_tran_id) : undefined,
    validationId: obj.val_id ? String(obj.val_id) : undefined,
    method: obj.card_type ? String(obj.card_type) : obj.card_brand ? String(obj.card_brand) : undefined,
    raw,
    reason: VALID_STATUSES.has(status) ? undefined : `Gateway status: ${status || "UNKNOWN"}`,
  };
}

/** Server-side validation by `val_id` (validationserverAPI). */
export async function validateByValId(valId: string): Promise<GatewayValidation> {
  const { storeId, storePassword } = env.sslcommerz;
  const url = `${baseUrl()}/validator/api/validationserverAPI.php?val_id=${encodeURIComponent(valId)}&store_id=${encodeURIComponent(storeId)}&store_passwd=${encodeURIComponent(storePassword)}&format=json`;
  const res = await fetch(url);
  const raw = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const obj = extractTxn(raw);
  if (!obj) return { ok: false, reason: "Empty gateway response", raw };
  return mapValidation(obj, raw);
}

/** Server-side lookup by our `tran_id` (merchantTransIDvalidationAPI). */
export async function queryByTransactionId(tranId: string): Promise<GatewayValidation> {
  const { storeId, storePassword } = env.sslcommerz;
  const url = `${baseUrl()}/validator/api/merchantTransIDvalidationAPI.php?tran_id=${encodeURIComponent(tranId)}&store_id=${encodeURIComponent(storeId)}&store_passwd=${encodeURIComponent(storePassword)}&format=json`;
  const res = await fetch(url);
  const raw = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const obj = extractTxn(raw);
  if (!obj) return { ok: false, reason: "Transaction not found at gateway", raw };
  return mapValidation(obj, raw);
}

/**
 * Verifies a transaction using the gateway's server-side API.
 * Prefers `val_id` validation; falls back to lookup by `tran_id`.
 */
export async function verifyTransaction(tranId: string, valId?: string): Promise<GatewayValidation> {
  let result: GatewayValidation | null = null;

  if (valId) {
    result = await validateByValId(valId);
    if (result.ok && result.transactionId && result.transactionId !== tranId) {
      // val_id belongs to a different transaction
      result = { ok: false, reason: "Validation id does not match transaction" };
    }
  }
  if (!result || !result.ok) {
    const fallback = await queryByTransactionId(tranId);
    if (fallback.transactionId && fallback.transactionId !== tranId) {
      return { ok: false, reason: "Transaction mismatch" };
    }
    if (fallback.ok) return fallback;
    return result && result.reason ? result : fallback;
  }
  return result;
}
