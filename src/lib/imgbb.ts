import { env } from "../config/env.js";

export interface ImgbbUploadResult {
  url: string;
  publicId: string;
}

interface ImgbbResponse {
  success?: boolean;
  status?: number;
  error?: { message?: string };
  data?: {
    id?: string;
    url?: string;
    display_url?: string;
  };
}

/**
 * Uploads an image buffer to ImgBB (https://api.imgbb.com) and returns its hosted URL.
 * Docs: POST https://api.imgbb.com/1/upload?key=API_KEY with base64 `image` field.
 */
export async function uploadToImgbb(buffer: Buffer, folder: string, filename?: string): Promise<ImgbbUploadResult> {
  if (!env.imgbb.apiKey) throw new Error("ImgBB API key is not configured");

  const form = new FormData();
  form.append("image", buffer.toString("base64"));
  form.append("name", `smartwaste-${folder}${filename ? `-${filename.replace(/\.[^.]+$/, "")}` : ""}`.slice(0, 80));

  const res = await fetch(`https://api.imgbb.com/1/upload?key=${encodeURIComponent(env.imgbb.apiKey)}`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(25000),
  });

  let json: ImgbbResponse | null = null;
  try {
    json = (await res.json()) as ImgbbResponse;
  } catch {
    json = null;
  }

  const url = json?.data?.url || json?.data?.display_url;
  if (!res.ok || !json?.success || !url) {
    throw new Error(json?.error?.message || `ImgBB upload failed (HTTP ${res.status})`);
  }

  // ImgBB's API has no delete endpoint, so the stored publicId is tagged with its provider prefix.
  return { url, publicId: `imgbb:${json.data?.id || ""}` };
}
