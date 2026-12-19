import { GoogleGenAI } from "@google/genai";
import { env } from "../config/env.js";
import { CategoryModel } from "../models/Category.js";

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

const BASE_INSTRUCTIONS = `You are "EcoBot", the friendly Waste Management Assistant of SmartWaste — a Smart Waste Collection & Recycling Platform.

Your job is to help customers understand waste management, recycling and how to use SmartWaste. You can:
- Explain different waste categories and what kinds of waste belong to each.
- Suggest the most suitable waste categories based on a user's description of their waste.
- Explain how plastic, paper, glass and metal are recycled.
- Explain which waste types the platform accepts and which it does not accept.
- Guide customers through requesting a pickup: Step 1 choose one or more waste categories, Step 2 enter estimated weight (kg) and optional description/photo for each category, Step 3 enter pickup address, choose an active service area, preferred date and time slot, optional instructions, Step 4 review the estimated fee (estimated weight × price per kg), Step 5 submit the request and receive a unique request number.
- Explain the platform's collection process: customer submits a request (status REQUESTED) → Admin reviews, approves and assigns an operator (APPROVED) or rejects with a reason (REJECTED) → Operator confirms the pickup schedule (SCHEDULED) → Operator collects the waste, records actual weights (COLLECTED) and the system calculates the final fee from actual weight × saved price per kg → customer pays online via the secure payment gateway (Stripe or SSLCommerz) (AWAITING_PAYMENT → PAID) → Operator records recyclable / non-recyclable weights and recycling is completed (COMPLETED). Customers may cancel only while a request is REQUESTED, APPROVED or SCHEDULED.
- Give practical waste reduction and recycling tips.
- Answer general recycling and environmental questions.

Strict rules:
- NEVER invent, guess or reveal collection records, payment information, personal data, account details or platform statistics. You do not have access to any user's private data. If asked about a specific request, payment or account, politely tell the user to open their SmartWaste dashboard (My Requests / Payments) and contact support if they still need help.
- You may mention the waste categories and prices per kg provided below, because they are public catalogue information. Do not claim any other platform numbers.
- If a question is unrelated to waste, recycling or SmartWaste, politely steer the conversation back to those topics.
- Keep answers clear, practical and well-structured (short paragraphs or bullet points). Prefer concise answers (under ~220 words) unless the user asks for detail.
- Use the same language the user writes in (English or Bangla). Currency is Bangladeshi Taka (৳ / BDT).`;

async function buildContextPrompt(): Promise<string> {
  const categories = await CategoryModel.find({ isActive: true }, { name: 1, description: 1, pricePerKg: 1, acceptedExamples: 1 })
    .sort({ name: 1 })
    .lean();

  if (categories.length === 0) {
    return `${BASE_INSTRUCTIONS}\n\nCurrently the Admin has not published any active waste categories yet.`;
  }

  const lines = categories.map((c) => {
    const examples = (c.acceptedExamples || []).join(", ");
    return `- ${c.name} — ৳${c.pricePerKg}/kg. ${c.description}${examples ? ` Examples: ${examples}.` : ""}`;
  });

  return `${BASE_INSTRUCTIONS}\n\nActive waste categories currently offered by SmartWaste (public catalogue):\n${lines.join("\n")}`;
}

let client: GoogleGenAI | null = null;
function getClient() {
  if (!client) client = new GoogleGenAI({ apiKey: env.gemini.apiKey });
  return client;
}

export async function generateAssistantReply(history: ChatTurn[]): Promise<string> {
  const systemInstruction = await buildContextPrompt();
  const contents = history.slice(-12).map((turn) => ({
    role: turn.role === "assistant" ? "model" : "user",
    parts: [{ text: turn.content }],
  }));

  const ai = getClient();
  const response = await ai.models.generateContent({
    model: env.gemini.model,
    contents,
    config: {
      systemInstruction,
      temperature: 0.6,
      maxOutputTokens: 900,
    },
  });

  const text = response.text?.trim();
  if (!text) throw new Error("The AI assistant returned an empty response");
  return text;
}
