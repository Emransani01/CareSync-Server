import { AppError } from "../utils/appError.js";

/**
 * Deliberately generic: used both for a missing record and for an operator
 * without a treatment relationship to the patient, so existence is not leaked.
 */
export function clinicalRecordAccessDenied(): AppError {
  return new AppError(
    404,
    "RESOURCE_NOT_FOUND",
    "The requested resource was not found.",
  );
}
