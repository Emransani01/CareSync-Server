import { AppError } from "../utils/appError.js";

export function refundNotFound(): AppError {
  return new AppError(
    404,
    "RESOURCE_NOT_FOUND",
    "The requested resource was not found.",
  );
}

export function refundPaymentNotRefundable(): AppError {
  return new AppError(
    409,
    "REFUND_PAYMENT_NOT_REFUNDABLE",
    "Only a verified paid or partially refunded payment can be refunded.",
  );
}

export function refundAmountExceedsRemaining(): AppError {
  return new AppError(
    409,
    "REFUND_AMOUNT_EXCEEDS_REMAINING",
    "The refund amount exceeds the remaining refundable amount.",
  );
}

export function refundIdempotencyConflict(): AppError {
  return new AppError(
    409,
    "IDEMPOTENCY_CONFLICT",
    "The idempotency key was already used with different refund details.",
  );
}

export function refundProviderFailed(): AppError {
  return new AppError(
    502,
    "REFUND_PROVIDER_FAILED",
    "The refund provider did not complete the refund. The ledger records the failed attempt.",
  );
}

export function refundInvalidAmount(): AppError {
  return new AppError(
    400,
    "VALIDATION_ERROR",
    "Request validation failed.",
    [
      {
        path: "amountPoisha",
        code: "custom",
        message: "amountPoisha must be a positive safe integer.",
      },
    ],
  );
}
