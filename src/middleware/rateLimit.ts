import type { RequestHandler } from "express";
import {
  MemoryStore,
  rateLimit,
  type Store,
} from "express-rate-limit";

import { AppError } from "../utils/appError.js";

export const RATE_LIMIT_BUCKETS = [
  "auth",
  "api",
  "write",
  "payment",
  "refund",
  "upload",
  "verification-upload",
  "support",
  "review",
] as const;
export type RateLimitBucket = (typeof RATE_LIMIT_BUCKETS)[number];

export interface RateLimitStoreContext {
  /** Logical limiter name so a shared store can namespace its keys. */
  bucket: RateLimitBucket;
  windowMs: number;
  limit: number;
}

/**
 * Optional factory for a rate-limit store. Each mounted limiter calls it once
 * with its bucket/window/limit so an adapter can return an isolated store
 * instance (or a shared store that namespaces keys by `bucket`).
 *
 * When omitted, every limiter uses its own in-memory store. That default is
 * secure for the current single-instance deployment, but counters are local to
 * one process and reset on restart; multi-instance deployments must supply a
 * shared store adapter.
 */
export type RateLimitStoreFactory = (
  context: RateLimitStoreContext,
) => Store;

export interface AuthRateLimitOptions {
  windowMs?: number;
  limit?: number;
  storeFactory?: RateLimitStoreFactory;
}

export interface ApiRateLimitOptions {
  windowMs?: number;
  limit?: number;
  code?: string;
  message?: string;
  bucket?: RateLimitBucket;
  storeFactory?: RateLimitStoreFactory;
}

export interface AppRateLimitOptions {
  /** Default store factory applied to every limiter unless a bucket overrides it. */
  storeFactory?: RateLimitStoreFactory;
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

function resolveStore(
  storeFactory: RateLimitStoreFactory | undefined,
  context: RateLimitStoreContext,
): Store {
  if (!storeFactory) {
    return new MemoryStore();
  }
  const store = storeFactory(context);
  if (!store) {
    throw new Error(
      `Rate-limit store factory returned no store for "${context.bucket}".`,
    );
  }
  return store;
}

export function createAuthRateLimiter(
  options: AuthRateLimitOptions = {},
): RequestHandler {
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
  const limit = options.limit ?? DEFAULT_LIMIT;
  return rateLimit({
    windowMs,
    limit,
    store: resolveStore(options.storeFactory, {
      bucket: "auth",
      windowMs,
      limit,
    }),
    // Fail closed: if a configured shared store is unavailable, the request
    // is rejected instead of bypassing brute-force protection.
    passOnStoreError: false,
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
 * General-purpose API limiter. Each mounted limiter keeps its own store; by
 * default that is an in-memory counter. Supply `storeFactory` (or the app-level
 * `rateLimitStoreFactory`) to use a shared store across multiple instances.
 */
export function createApiRateLimiter(
  options: ApiRateLimitOptions = {},
): RequestHandler {
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
  const limit = options.limit ?? 300;
  const bucket = options.bucket ?? "api";
  return rateLimit({
    windowMs,
    limit,
    store: resolveStore(options.storeFactory, {
      bucket,
      windowMs,
      limit,
    }),
    // Fail closed when the store errors; the standardized error envelope is
    // returned by the application error handler.
    passOnStoreError: false,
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
