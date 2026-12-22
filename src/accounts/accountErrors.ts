import { AppError } from "../utils/appError.js";

export function accountNotFound(): AppError {
  return new AppError(
    404,
    "RESOURCE_NOT_FOUND",
    "The requested resource was not found.",
  );
}

export function adminAccountProtected(): AppError {
  return new AppError(
    403,
    "ADMIN_ACCOUNT_PROTECTED",
    "Administrator accounts cannot be suspended, deactivated, deleted, or have their role changed.",
  );
}

export function accountInvalidTransition(): AppError {
  return new AppError(
    409,
    "ACCOUNT_INVALID_TRANSITION",
    "The requested account transition is not allowed from the current state.",
  );
}

export function accountConflict(): AppError {
  return new AppError(
    409,
    "ACCOUNT_CONFLICT",
    "The account changed concurrently. Reload and try again.",
  );
}

export function accountOperatorProfileRequired(): AppError {
  return new AppError(
    409,
    "ACCOUNT_OPERATOR_PROFILE_REQUIRED",
    "An operator profile is required before an account can be assigned the operator role.",
  );
}
