import { AppError } from "../utils/appError.js";

export function paymentRecoveryNotFound(): AppError {
  return new AppError(
    404,
    "PAYMENT_RECOVERY_NOT_FOUND",
    "The requested payment recovery record was not found.",
  );
}

export function paymentRecoveryInvalidTransition(): AppError {
  return new AppError(
    409,
    "PAYMENT_RECOVERY_INVALID_TRANSITION",
    "The payment recovery record is no longer open.",
  );
}

export function paymentRecoveryAcknowledgementRequired(
  message: string,
): AppError {
  return new AppError(400, "VALIDATION_ERROR", "Request validation failed.", [
    { path: "acknowledge", code: "custom", message },
  ]);
}

export function paymentRecoveryUnresolved(): AppError {
  return new AppError(
    409,
    "PAYMENT_RECOVERY_UNRESOLVED",
    "The linked payment is not financially resolved. Verify the provider-side refund, then retry with an explicit manual override and note.",
  );
}

export function paymentNotReconcilable(
  message = "Only a pending online payment can be reconciled.",
): AppError {
  return new AppError(409, "PAYMENT_NOT_RECONCILABLE", message);
}
