import cors, { type CorsOptions } from "cors";
import type { RequestHandler } from "express";
import * as helmet from "helmet";

import { AppError } from "../utils/appError.js";

export function createHelmetMiddleware(): RequestHandler {
  return helmet.default();
}

export function createCorsMiddleware(
  allowedOrigins: readonly string[],
): RequestHandler {
  const allowed = new Set(allowedOrigins);

  const options: CorsOptions = {
    origin(origin, callback) {
      // Requests without an Origin header are non-browser/same-origin calls;
      // CORS response headers are only needed when an Origin is present.
      if (!origin) {
        callback(null, true);
        return;
      }
      if (allowed.has(origin)) {
        callback(null, true);
        return;
      }
      callback(
        new AppError(403, "AUTH_ORIGIN_DENIED", "Request origin is not allowed."),
      );
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "X-CSRF-Token",
      "Idempotency-Key",
    ],
    maxAge: 600,
  };

  return cors(options);
}
