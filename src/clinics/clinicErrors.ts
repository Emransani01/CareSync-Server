import { AppError, type ErrorDetails } from "../utils/appError.js";

export function clinicNotFound(): AppError {
  return new AppError(
    404,
    "CLINIC_NOT_FOUND",
    "The requested clinic was not found.",
  );
}

export function clinicSlugAlreadyExists(): AppError {
  return new AppError(
    409,
    "CLINIC_SLUG_ALREADY_EXISTS",
    "A clinic with this slug already exists.",
  );
}

export function clinicVerificationInvalidTransition(): AppError {
  return new AppError(
    409,
    "CLINIC_VERIFICATION_INVALID_TRANSITION",
    "The requested clinic verification transition is not allowed from the current status.",
  );
}

export function clinicVerificationConflict(): AppError {
  return new AppError(
    409,
    "CLINIC_VERIFICATION_CONFLICT",
    "The clinic verification status changed concurrently. Reload and try again.",
  );
}

export function clinicUpdateConflict(): AppError {
  return new AppError(
    409,
    "CLINIC_UPDATE_CONFLICT",
    "The clinic changed concurrently. Reload and try again.",
  );
}

export function invalidClinicField(
  path: string,
  message: string,
): AppError {
  const details: ErrorDetails = [{ path, code: "custom", message }];
  return new AppError(
    400,
    "VALIDATION_ERROR",
    "Request validation failed.",
    details,
  );
}
