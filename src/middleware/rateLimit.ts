import type { RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";

import { AppError } from "../utils/appError.js";

export interface AuthRateLimitOptions {
  windowMs?: number;
  limit?: number;
}

export interface ApiRateLimitOptions {
  windowMs?: number;
  limit?: number;
  code?: string;
  message?: string;
}

export interface AppRateLimitOptions {
  api?: ApiRateLimitOptions;
  write?: ApiRateLimitOptions;
  payment?: ApiRateLimitOptions;
  refund?: ApiRateLimitOptions;
  upload?: ApiRateLimitOptions;
  support?: ApiRateLimitOptions;
  review?: ApiRateLimitOptions;
}

const DEFAULT_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_LIMIT = 20;

export function createAuthRateLimiter(
  options: AuthRateLimitOptions = {},
): RequestHandler {
  return rateLimit({
    windowMs: options.windowMs ?? DEFAULT_WINDOW_MS,
    limit: options.limit ?? DEFAULT_LIMIT,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_request, _response, next) => {
      next(
        new AppError(
          429,
          "AUTH_RATE_LIMITED",
          "Too many authentication attempts. Please try again later.",
        ),
      );
    },
  });
}

/**
 * General-purpose API limiter. Each mounted limiter keeps its own in-memory
 * counter; a shared store is required before relying on limits across multiple
 * server instances.
 */
export function createApiRateLimiter(
  options: ApiRateLimitOptions = {},
): RequestHandler {
  return rateLimit({
    windowMs: options.windowMs ?? DEFAULT_WINDOW_MS,
    limit: options.limit ?? 300,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_request, _response, next) => {
      next(
        new AppError(
          429,
          options.code ?? "RATE_LIMITED",
          options.message ?? "Too many requests. Please try again later.",
        ),
      );
    },
  });
}
