import { AppError } from "../utils/appError.js";

export function medicalDocumentNotFound(): AppError {
  return new AppError(
    404,
    "RESOURCE_NOT_FOUND",
    "The requested resource was not found.",
  );
}

export function medicalDocumentStorageUnavailable(): AppError {
  return new AppError(
    502,
    "MEDICAL_DOCUMENT_STORAGE_UNAVAILABLE",
    "Private document storage is temporarily unavailable.",
  );
}

export function medicalDocumentUploadRejected(
  path: string,
  message: string,
): AppError {
  return new AppError(400, "VALIDATION_ERROR", "Request validation failed.", [
    { path, code: "custom", message },
  ]);
}
