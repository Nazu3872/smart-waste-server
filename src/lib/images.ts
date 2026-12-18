import { env, isCloudinaryConfigured, isImageHostingConfigured, isImgbbConfigured } from "../config/env.js";
import { deleteCloudinaryImage, uploadBuffer as uploadToCloudinary } from "./cloudinary.js";
import { uploadToImgbb } from "./imgbb.js";

export interface UploadedImage {
  url: string;
  publicId: string;
  provider: "imgbb" | "cloudinary";
}

/** Which image host is active. ImgBB wins whenever IMGBB_API_KEY is set; Cloudinary is the fallback. */
export function activeImageProvider(): "imgbb" | "cloudinary" | null {
  if (isImgbbConfigured()) return "imgbb";
  if (isCloudinaryConfigured()) return "cloudinary";
  return null;
}

export { isImageHostingConfigured };

/** Uploads an image buffer to the active image host under `smartwaste/<folder>`. */
export async function uploadImage(buffer: Buffer, folder: string, filename?: string): Promise<UploadedImage> {
  if (isImgbbConfigured()) {
    const result = await uploadToImgbb(buffer, folder, filename);
    return { ...result, provider: "imgbb" };
  }
  if (isCloudinaryConfigured()) {
    const result = await uploadToCloudinary(buffer, folder);
    return { ...result, provider: "cloudinary" };
  }
  throw new Error("Image hosting is not configured. Add IMGBB_API_KEY (or Cloudinary credentials) to the server environment.");
}

/**
 * Best-effort deletion of a previously uploaded image. Never throws.
 * ImgBB's public API cannot delete images, so those are skipped; Cloudinary assets are destroyed.
 */
export async function deleteImage(publicId?: string | null): Promise<void> {
  if (!publicId) return;
  if (publicId.startsWith("imgbb:")) return;
  if (!isCloudinaryConfigured()) return;
  await deleteCloudinaryImage(publicId);
}

/** Exposed for diagnostics/tests. */
export function imageHostInfo() {
  return {
    provider: activeImageProvider(),
    imgbb: isImgbbConfigured(),
    cloudinary: isCloudinaryConfigured(),
    imgbbKeySet: Boolean(env.imgbb.apiKey),
  };
}
