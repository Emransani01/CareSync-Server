import { AppError } from "../utils/appError.js";

export function verificationDocumentNotFound(): AppError {
  return new AppError(
    404,
    "RESOURCE_NOT_FOUND",
    "The requested resource was not found.",
  );
}

export function verificationDocumentStorageUnavailable(): AppError {
  return new AppError(
    502,
    "VERIFICATION_DOCUMENT_STORAGE_UNAVAILABLE",
    "Private document storage is temporarily unavailable.",
  );
}

export function verificationDocumentUploadRejected(
  path: string,
  message: string,
): AppError {
  return new AppError(400, "VALIDATION_ERROR", "Request validation failed.", [
    { path, code: "custom", message },
  ]);
}

export function verificationDocumentInUse(): AppError {
  return new AppError(
    409,
    "VERIFICATION_DOCUMENT_IN_USE",
    "The document is referenced by a verification decision and cannot be removed.",
  );
}
