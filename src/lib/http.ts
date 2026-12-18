import type { NextFunction, Request, Response } from "express";
import { z } from "zod";

export class ApiError extends Error {
  status: number;
  errors?: unknown;

  constructor(status: number, message: string, errors?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.errors = errors;
  }
}

export function notFoundHandler(req: Request, res: Response) {
  res.status(404).json({ success: false, message: `Route not found: ${req.method} ${req.originalUrl}` });
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  // Multer errors
  const anyErr = err as { code?: string; name?: string; message?: string };
  if (anyErr?.name === "MulterError") {
    const message =
      anyErr.code === "LIMIT_FILE_SIZE" ? "Image is too large. Maximum size is 5 MB." : `Upload error: ${anyErr.message}`;
    res.status(400).json({ success: false, message });
    return;
  }

  if (err instanceof ApiError) {
    res.status(err.status).json({ success: false, message: err.message, errors: err.errors });
    return;
  }

  // Mongoose validation / cast errors
  if (anyErr?.name === "ValidationError") {
    res.status(422).json({ success: false, message: anyErr.message || "Validation failed" });
    return;
  }
  if (anyErr?.name === "CastError") {
    res.status(400).json({ success: false, message: "Invalid identifier supplied" });
    return;
  }
  if (anyErr?.code === "11000") {
    res.status(409).json({ success: false, message: "A record with these details already exists" });
    return;
  }

  console.error("[error]", err);
  res.status(500).json({
    success: false,
    message: process.env.NODE_ENV === "production" ? "Internal server error" : anyErr?.message || "Internal server error",
  });
}

export function validate<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) {
    const issues = result.error.issues.map((i) => ({
      path: i.path.join("."),
      message: i.message,
    }));
    const first = issues[0];
    throw new ApiError(422, first ? `${first.path ? `${first.path}: ` : ""}${first.message}` : "Validation failed", issues);
  }
  return result.data;
}

export function ok<T>(res: Response, data: T, status = 200) {
  res.status(status).json({ success: true, data });
}

export function parsePagination(query: Record<string, unknown>, defaultLimit = 10, maxLimit = 100) {
  const page = Math.max(1, Number.parseInt(String(query.page ?? "1"), 10) || 1);
  const limit = Math.min(maxLimit, Math.max(1, Number.parseInt(String(query.limit ?? defaultLimit), 10) || defaultLimit));
  return { page, limit, skip: (page - 1) * limit };
}

export function paginated<T>(data: T[], total: number, page: number, limit: number) {
  return {
    data,
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      hasNext: page * limit < total,
      hasPrev: page > 1,
    },
  };
}

export function escapeRegex(input: string) {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function round2(n: number) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
