import { AppError } from "../utils/appError.js";

export function paymentNotFound(): AppError {
  return new AppError(
    404,
    "RESOURCE_NOT_FOUND",
    "The requested resource was not found.",
  );
}

export function paymentNotEligible(message?: string): AppError {
  return new AppError(
    409,
    "PAYMENT_NOT_ELIGIBLE",
    message ??
      "Only a pending online appointment within its hold window can be paid online.",
  );
}

export function paymentVerificationFailed(): AppError {
  return new AppError(
    400,
    "PAYMENT_VERIFICATION_FAILED",
    "Payment verification failed.",
  );
}

export function paymentWebhookSignatureInvalid(): AppError {
  return new AppError(
    400,
    "PAYMENT_WEBHOOK_SIGNATURE_INVALID",
    "The payment webhook signature could not be verified.",
  );
}

export function paymentGatewayUnavailable(): AppError {
  return new AppError(
    502,
    "PAYMENT_GATEWAY_UNAVAILABLE",
    "The payment provider is temporarily unavailable. Please try again.",
  );
}

export function paymentIdempotencyConflict(): AppError {
  return new AppError(
    409,
    "IDEMPOTENCY_CONFLICT",
    "The idempotency key was already used with different request details.",
  );
}

export function paymentAlreadyCompleted(): AppError {
  return new AppError(
    409,
    "PAYMENT_ALREADY_COMPLETED",
    "A verified payment already exists for this appointment.",
  );
}
