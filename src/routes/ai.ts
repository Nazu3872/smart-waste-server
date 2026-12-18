import { Router } from "express";
import { z } from "zod";
import { isGeminiConfigured } from "../config/env.js";
import { generateAssistantReply } from "../lib/ai.js";
import { ApiError, ok, validate } from "../lib/http.js";
import { requireAuth } from "../middleware/auth.js";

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

// POST /api/ai/chat — protected: any authenticated user can talk to the waste assistant
aiRouter.post("/chat", requireAuth, async (req, res) => {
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
