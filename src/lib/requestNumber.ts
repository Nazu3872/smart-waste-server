import { randomInt } from "node:crypto";
import { CollectionRequestModel } from "../models/CollectionRequest.js";

/** Generates a unique, human-readable request number such as SW-261217-4821. */
export async function generateRequestNumber(): Promise<string> {
  const now = new Date();
  const yy = String(now.getFullYear()).slice(-2);
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");

  for (let attempt = 0; attempt < 12; attempt++) {
    const candidate = `SW-${yy}${mm}${dd}-${randomInt(1000, 10000)}`;
    const exists = await CollectionRequestModel.exists({ requestNumber: candidate });
    if (!exists) return candidate;
  }
  // Extremely unlikely fallback
  return `SW-${yy}${mm}${dd}-${Date.now().toString().slice(-6)}`;
}
