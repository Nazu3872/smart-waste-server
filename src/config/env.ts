import dotenv from "dotenv";

dotenv.config();

const clean = (v: string | undefined) => (v || "").trim().replace(/\/$/, "");

export const env = {
  nodeEnv: process.env.NODE_ENV || "development",
  port: Number(process.env.PORT || 5000),
  serverUrl: clean(process.env.SERVER_URL) || `http://localhost:${process.env.PORT || 5000}`,
  clientUrl: clean(process.env.CLIENT_URL) || "http://localhost:3000",
  betterAuthUrl: clean(process.env.BETTER_AUTH_URL) || "http://localhost:3000",
  mongoUri: (process.env.MONGODB_URI || "").trim(),
  mongoDb: (process.env.MONGODB_DB || "").trim(),
  cloudinary: {
    cloudName: (process.env.CLOUDINARY_CLOUD_NAME || "").trim(),
    apiKey: (process.env.CLOUDINARY_API_KEY || "").trim(),
    apiSecret: (process.env.CLOUDINARY_API_SECRET || "").trim(),
  },
  imgbb: {
    apiKey: (process.env.IMGBB_API_KEY || "").trim(),
  },
  gemini: {
    apiKey: (process.env.GEMINI_API_KEY || "").trim(),
    model: (process.env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim(),
  },
  sslcommerz: {
    storeId: (process.env.SSLCZ_STORE_ID || "").trim(),
    storePassword: (process.env.SSLCZ_STORE_PASSWORD || "").trim(),
    isSandbox: (process.env.SSLCZ_IS_SANDBOX || "true").trim().toLowerCase() !== "false",
  },
  stripe: {
    secretKey: (process.env.STRIPE_SECRET_KEY || "").trim(),
    publishableKey: (process.env.STRIPE_PUBLISHABLE_KEY || "").trim(),
    webhookSecret: (process.env.STRIPE_WEBHOOK_SECRET || "").trim(),
  },
  /** Optional: "stripe" or "sslcommerz". Empty = automatic (Stripe first, then SSLCommerz). */
  paymentGateway: (process.env.PAYMENT_GATEWAY || "").trim().toLowerCase(),
  admin: {
    name: (process.env.ADMIN_NAME || "SmartWaste Admin").trim(),
    email: (process.env.ADMIN_EMAIL || "admin@smartwaste.com").trim().toLowerCase(),
    password: process.env.ADMIN_PASSWORD || "Admin@12345",
    phone: (process.env.ADMIN_PHONE || "+8801700000000").trim(),
  },
};

export const isCloudinaryConfigured = () =>
  Boolean(env.cloudinary.cloudName && env.cloudinary.apiKey && env.cloudinary.apiSecret);

export const isImgbbConfigured = () => Boolean(env.imgbb.apiKey);

/** Image hosting is ready when ImgBB (preferred) or Cloudinary credentials are present. */
export const isImageHostingConfigured = () => isImgbbConfigured() || isCloudinaryConfigured();

export const isGeminiConfigured = () => Boolean(env.gemini.apiKey);

export const isSslcommerzConfigured = () =>
  Boolean(env.sslcommerz.storeId && env.sslcommerz.storePassword);

export const isStripeConfigured = () =>
  Boolean(env.stripe.secretKey && /^(sk|rk)_(test|live)_/.test(env.stripe.secretKey));

export type PaymentGateway = "stripe" | "sslcommerz";

/**
 * Picks the gateway used for new checkouts.
 * PAYMENT_GATEWAY forces one gateway; otherwise Stripe wins when configured,
 * and SSLCommerz remains the fallback.
 */
export function activePaymentGateway(): PaymentGateway | null {
  if (env.paymentGateway === "stripe") return isStripeConfigured() ? "stripe" : null;
  if (env.paymentGateway === "sslcommerz") return isSslcommerzConfigured() ? "sslcommerz" : null;
  if (isStripeConfigured()) return "stripe";
  if (isSslcommerzConfigured()) return "sslcommerz";
  return null;
}
