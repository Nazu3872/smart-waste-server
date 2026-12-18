import { Router } from "express";
import multer from "multer";
import { isCloudinaryConfigured } from "../config/env.js";
import { ApiError, ok } from "../lib/http.js";
import { uploadBuffer } from "../lib/cloudinary.js";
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
  if (!isCloudinaryConfigured()) {
    throw new ApiError(503, "Image uploads are not configured yet. Please add Cloudinary credentials to the server environment.");
  }
  const folderInput = String(req.body?.folder || "general");
  const folder = ALLOWED_FOLDERS.includes(folderInput) ? folderInput : "general";
  const result = await uploadBuffer(req.file.buffer, folder);
  ok(res, { url: result.url, publicId: result.publicId }, 201);
});
