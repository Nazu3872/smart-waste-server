import cors from "cors";
import express from "express";
import {
  activePaymentGateway,
  env,
  isCloudinaryConfigured,
  isGeminiConfigured,
  isImageHostingConfigured,
  isImgbbConfigured,
  isSslcommerzConfigured,
  isStripeConfigured,
} from "./config/env.js";
import { activeImageProvider } from "./lib/images.js";
import { errorHandler, notFoundHandler } from "./lib/http.js";
import { adminRouter } from "./routes/admin.js";
import { aiRouter } from "./routes/ai.js";
import { customerRouter } from "./routes/customer.js";
import { meRouter } from "./routes/me.js";
import { notificationsRouter } from "./routes/notifications.js";
import { operatorRouter } from "./routes/operator.js";
import { paymentsRouter, stripeWebhookHandler } from "./routes/payments.js";
import { publicRouter } from "./routes/public.js";
import { uploadsRouter } from "./routes/uploads.js";

export function createApp() {
  const app = express();

  app.disable("x-powered-by");
  app.set("trust proxy", 1);

  const allowedOrigins = new Set(
    [env.clientUrl, "http://localhost:3000", "http://127.0.0.1:3000"].filter(Boolean)
  );

  app.use(
    cors({
      origin(origin, callback) {
        // Allow same-origin / server-to-server requests (no Origin header) and the configured client
        if (!origin || allowedOrigins.has(origin.replace(/\/$/, ""))) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
      maxAge: 86400,
    })
  );

  // Stripe webhooks are verified against the raw body, so mount this before the JSON parser
  app.post("/api/payments/stripe/webhook", express.raw({ type: "application/json" }), stripeWebhookHandler);

  app.use(express.json({ limit: "2mb" }));
  app.use(express.urlencoded({ extended: true, limit: "2mb" }));

  app.get("/", (_req, res) => {
    res.json({
      success: true,
      name: "SmartWaste API",
      message: "Smart Waste Collection & Recycling Platform — API server",
      health: "/api/health",
    });
  });

  app.get("/api/health", (_req, res) => {
    res.json({
      success: true,
      status: "ok",
      uptime: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
      features: {
        cloudinary: isCloudinaryConfigured(),
        imgbb: isImgbbConfigured(),
        imageUpload: isImageHostingConfigured(),
        imageProvider: activeImageProvider(),
        gemini: isGeminiConfigured(),
        sslcommerz: isSslcommerzConfigured(),
        stripe: isStripeConfigured(),
        paymentGateway: activePaymentGateway(),
      },
    });
  });

  // Payment gateway callbacks (public) + customer payment endpoints — mounted before the generic /api customer router
  app.use("/api/payments", paymentsRouter);
  app.use("/api/public", publicRouter);
  app.use("/api/me", meRouter);
  app.use("/api/uploads", uploadsRouter);
  app.use("/api/notifications", notificationsRouter);
  app.use("/api/ai", aiRouter);
  app.use("/api/operator", operatorRouter);
  app.use("/api/admin", adminRouter);
  // Customer-only routes: /api/areas/active, /api/customer/dashboard, /api/requests, /api/requests/:id, /api/requests/:id/cancel, /api/payments...
  app.use("/api", customerRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
