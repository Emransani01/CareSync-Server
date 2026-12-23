import { AppError, type ErrorDetails } from "../utils/appError.js";

export function departmentNotFound(): AppError {
  return new AppError(
    404,
    "DEPARTMENT_NOT_FOUND",
    "The requested department was not found.",
  );
}

export function departmentNameAlreadyExists(): AppError {
  return new AppError(
    409,
    "DEPARTMENT_NAME_ALREADY_EXISTS",
    "A department with this name already exists.",
  );
}

export function departmentSlugAlreadyExists(): AppError {
  return new AppError(
    409,
    "DEPARTMENT_SLUG_ALREADY_EXISTS",
    "A department with this slug already exists.",
  );
}

export function departmentStatusInvalidTransition(): AppError {
  return new AppError(
    409,
    "DEPARTMENT_STATUS_INVALID_TRANSITION",
    "The requested department status transition is not allowed from the current status.",
  );
}

export function departmentStatusConflict(): AppError {
  return new AppError(
    409,
    "DEPARTMENT_STATUS_CONFLICT",
    "The department status changed concurrently. Reload and try again.",
  );
}

export function departmentUpdateConflict(): AppError {
  return new AppError(
    409,
    "DEPARTMENT_UPDATE_CONFLICT",
    "The department changed concurrently. Reload and try again.",
  );
}

export function invalidDepartmentField(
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
