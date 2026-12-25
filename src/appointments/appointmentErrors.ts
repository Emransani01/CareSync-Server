import { AppError } from "../utils/appError.js";

export function appointmentNotFound(): AppError {
  return new AppError(404, "RESOURCE_NOT_FOUND", "Resource not found.");
}

export function slotNotFound(): AppError {
  return new AppError(404, "RESOURCE_NOT_FOUND", "Resource not found.");
}

export function slotUnavailable(): AppError {
  return new AppError(
    409,
    "SLOT_NOT_AVAILABLE",
    "The selected slot is not available for booking.",
  );
}

export function slotInPast(): AppError {
  return new AppError(
    409,
    "SLOT_NOT_AVAILABLE",
    "The selected slot is not available for booking.",
  );
}

export function appointmentNotCancellable(
  message = "The appointment cannot be cancelled in its current state.",
): AppError {
  return new AppError(409, "APPOINTMENT_NOT_CANCELLABLE", message);
}

export function appointmentInvalidState(
  message = "The appointment cannot perform this action in its current state.",
): AppError {
  return new AppError(409, "APPOINTMENT_INVALID_STATE", message);
}

export function appointmentHoldExpired(): AppError {
  return new AppError(
    409,
    "APPOINTMENT_HOLD_EXPIRED",
    "The online booking hold has expired.",
  );
}

export function appointmentNotReschedulable(
  message = "The appointment cannot be rescheduled in its current state.",
): AppError {
  return new AppError(409, "APPOINTMENT_NOT_RESCHEDULABLE", message);
}

export function appointmentIdempotencyConflict(): AppError {
  return new AppError(
    409,
    "IDEMPOTENCY_CONFLICT",
    "The idempotency key was already used with different request input.",
  );
}

export function appointmentNotConfirmable(): AppError {
  return new AppError(
    409,
    "APPOINTMENT_NOT_CONFIRMABLE",
    "The appointment cannot be confirmed by a payment.",
  );
}

export function appointmentRefundRequired(): AppError {
  return new AppError(
    409,
    "APPOINTMENT_REFUND_REQUIRED",
    "This appointment has a captured payment balance. An administrator must complete the refund before the appointment can be cancelled.",
  );
}
