import { AppError } from "../utils/appError.js";

/** Generic 404: missing prescription or no ownership/relationship access. */
export function prescriptionAccessDenied(): AppError {
  return new AppError(
    404,
    "RESOURCE_NOT_FOUND",
    "The requested resource was not found.",
  );
}

export function prescriptionNotAllowed(): AppError {
  return new AppError(
    409,
    "PRESCRIPTION_NOT_ALLOWED",
    "A prescription can only be issued during or after a consultation.",
  );
}
