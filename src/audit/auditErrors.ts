import { AppError } from "../utils/appError.js";

export function auditLogNotFound(): AppError {
  return new AppError(
    404,
    "RESOURCE_NOT_FOUND",
    "The requested resource was not found.",
  );
}
