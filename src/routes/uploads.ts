import { Router } from "express";
import multer from "multer";
import { ApiError, ok } from "../lib/http.js";
import { isImageHostingConfigured, uploadImage } from "../lib/images.js";
import { requireAuth } from "../middleware/auth.js";

export const uploadsRouter = Router();

const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp"];
const ALLOWED_FOLDERS = ["categories", "profiles", "waste", "proof"];

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_TYPES.includes(file.mimetype)) {
      cb(new ApiError(400, "Invalid image type. Only JPG, PNG and WebP images are allowed."));
      return;
    }
    cb(null, true);
  },
});

// POST /api/uploads — multipart form with field "file" and optional "folder"
uploadsRouter.post("/", requireAuth, upload.single("file"), async (req, res) => {
  if (!req.file) throw new ApiError(400, "No image file was uploaded.");
  if (!isImageHostingConfigured()) {
    throw new ApiError(
      503,
      "Image uploads are not configured yet. Please add IMGBB_API_KEY (or Cloudinary credentials) to the server environment."
    );
  }
  const folderInput = String(req.body?.folder || "general");
  const folder = ALLOWED_FOLDERS.includes(folderInput) ? folderInput : "general";
  try {
    const result = await uploadImage(req.file.buffer, folder, req.file.originalname);
    ok(res, { url: result.url, publicId: result.publicId, provider: result.provider }, 201);
  } catch (err) {
    console.error("[uploads] image upload failed:", (err as Error).message);
    throw new ApiError(502, `Image upload failed: ${(err as Error).message}`);
  }
});
