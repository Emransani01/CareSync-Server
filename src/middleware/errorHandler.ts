import type { ErrorRequestHandler } from "express";

import { AppError, type ErrorDetails } from "../utils/appError.js";
import { logger } from "../utils/logger.js";
import { mapMongooseError } from "../utils/mongooseErrorMapper.js";

type ErrorResponseBody = {
  success: false;
  error: {
    code: string;
    message: string;
    details?: ErrorDetails;
  };
};

function isJsonParseError(error: unknown): boolean {
  return (
    error instanceof SyntaxError &&
    "status" in error &&
    (error as { status?: unknown }).status === 400
  );
}

function isPayloadTooLargeError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (("type" in error &&
      (error as { type?: unknown }).type === "entity.too.large") ||
      ("status" in error && (error as { status?: unknown }).status === 413))
  );
}

function isMalformedPathEncodingError(error: unknown): boolean {
  return (
    error instanceof URIError &&
    ((error as { status?: unknown }).status === 400 ||
      (error as { statusCode?: unknown }).statusCode === 400)
  );
}

export const errorHandler: ErrorRequestHandler = (
  error: unknown,
  _request,
  response,
  next,
) => {
  if (response.headersSent) {
    next(error);
    return;
  }

  let statusCode = 500;
  let code = "INTERNAL_SERVER_ERROR";
  let message = "An unexpected error occurred.";
  let details: ErrorDetails;

  if (error instanceof AppError) {
    statusCode = error.statusCode;
    code = error.code;
    message = error.message;
    details = error.details;
  } else if (isJsonParseError(error)) {
    statusCode = 400;
    code = "INVALID_JSON";
    message = "Request body contains invalid JSON.";
  } else if (isPayloadTooLargeError(error)) {
    statusCode = 413;
    code = "PAYLOAD_TOO_LARGE";
    message = "Request body exceeds the allowed size.";
  } else if (isMalformedPathEncodingError(error)) {
    statusCode = 400;
    code = "VALIDATION_ERROR";
    message = "Request validation failed.";
  } else {
    const mappedError = mapMongooseError(error);
    if (mappedError) {
      statusCode = mappedError.statusCode;
      code = mappedError.code;
      message = mappedError.message;
      details = mappedError.details;
    } else {
      logger.error("Unhandled server error", {
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }

  // Stack traces and raw error messages are never included in responses.
  const body: ErrorResponseBody = {
    success: false,
    error: {
      code,
      message,
      ...(details !== undefined ? { details } : {}),
    },
  };

  response.status(statusCode).json(body);
};
