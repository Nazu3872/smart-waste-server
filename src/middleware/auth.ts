import type { NextFunction, Request, Response } from "express";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { env } from "../config/env.js";
import { ApiError } from "../lib/http.js";
import type { Role } from "../lib/constants.js";
import { UserModel } from "../models/User.js";

const jwksUrl = new URL(`${env.betterAuthUrl}/api/auth/jwks`);
const JWKS = createRemoteJWKSet(jwksUrl);

/**
 * Verifies the Better Auth JWT sent as `Authorization: Bearer <token>`
 * and loads the fresh user record (role + active flag) from MongoDB.
 */
export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    const header = req.headers.authorization;
    if (!header || !header.startsWith("Bearer ")) {
      throw new ApiError(401, "Authentication required. Please sign in.");
    }
    const token = header.slice(7).trim();
    if (!token) throw new ApiError(401, "Authentication required. Please sign in.");

    let sub: string | undefined;
    try {
      const { payload } = await jwtVerify(token, JWKS, {
        issuer: env.betterAuthUrl,
        audience: env.betterAuthUrl,
      });
      sub = typeof payload.sub === "string" ? payload.sub : undefined;
    } catch (err) {
      console.warn("[auth] token verification failed:", (err as Error).message);
      throw new ApiError(401, "Your session is invalid or has expired. Please sign in again.");
    }
    if (!sub) throw new ApiError(401, "Invalid token payload.");

    const user = await UserModel.findById(sub).lean();
    if (!user) throw new ApiError(401, "Account not found. Please sign in again.");
    if (user.isActive === false) {
      throw new ApiError(403, "Your account has been deactivated. Please contact support.");
    }

    req.user = {
      id: String(user._id),
      name: user.name,
      email: user.email,
      role: (user.role || "customer") as Role,
      image: user.image ?? null,
      phoneNumber: user.phoneNumber || "",
      isActive: true,
    };
    next();
  } catch (err) {
    next(err);
  }
}

/** Role gate — must be used after requireAuth. */
export function requireRole(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(new ApiError(401, "Authentication required."));
    if (!roles.includes(req.user.role)) {
      return next(new ApiError(403, "You do not have permission to access this resource."));
    }
    next();
  };
}
