import { Router } from "express";
import { z } from "zod";
import { isGeminiConfigured } from "../config/env.js";
import { generateAssistantReply } from "../lib/ai.js";
import { ApiError, ok, validate } from "../lib/http.js";

export const aiRouter = Router();

const chatSchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().trim().min(1).max(4000),
      })
    )
    .min(1)
    .max(20),
});

// Public endpoint (used by the site-wide chat widget, so visitors do not need an account).
// Keep a small per-IP sliding-window limit so it cannot be abused to burn Gemini quota.
const RATE_LIMIT_MAX = 30;
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const rateBuckets = new Map<string, number[]>();

function hitRateLimit(key: string): { allowed: true } | { allowed: false; retryAfterSec: number } {
  const now = Date.now();
  const windowStart = now - RATE_LIMIT_WINDOW_MS;
  const recent = (rateBuckets.get(key) ?? []).filter((t) => t > windowStart);

  if (recent.length >= RATE_LIMIT_MAX) {
    rateBuckets.set(key, recent);
    const retryAfterSec = Math.max(1, Math.ceil((recent[0] + RATE_LIMIT_WINDOW_MS - now) / 1000));
    return { allowed: false, retryAfterSec };
  }

  recent.push(now);
  rateBuckets.set(key, recent);

  // Opportunistic cleanup so the map cannot grow without bound in a long-lived process
  if (rateBuckets.size > 500) {
    for (const [bucketKey, times] of rateBuckets) {
      if (!times.some((t) => t > windowStart)) rateBuckets.delete(bucketKey);
    }
  }

  return { allowed: true };
}

// POST /api/ai/chat — public: the EcoBot assistant gives general waste & recycling guidance
aiRouter.post("/chat", async (req, res) => {
  const limit = hitRateLimit(req.ip || req.socket.remoteAddress || "unknown");
  if (!limit.allowed) {
    res.setHeader("Retry-After", String(limit.retryAfterSec));
    throw new ApiError(429, "You're sending messages too quickly. Please wait a few minutes and try again.");
  }

  const { messages } = validate(chatSchema, req.body);
  const last = messages[messages.length - 1];
  if (!last || last.role !== "user") throw new ApiError(400, "The last message must be from the user.");

  if (!isGeminiConfigured()) {
    throw new ApiError(503, "The AI assistant is not configured yet. Please add GEMINI_API_KEY to the server environment.");
  }

  try {
    const reply = await generateAssistantReply(messages);
    ok(res, { reply });
  } catch (err) {
    const message = (err as Error).message || "AI service error";
    console.error("[ai] error:", message);
    throw new ApiError(502, "The AI assistant could not respond right now. Please try again in a moment.");
  }
});
