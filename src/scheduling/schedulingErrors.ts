import { AppError } from "../utils/appError.js";

export function resourceNotFound(): AppError {
  return new AppError(
    404,
    "RESOURCE_NOT_FOUND",
    "The requested resource was not found.",
  );
}

export function operatorProfileNotFound(): AppError {
  return new AppError(
    404,
    "OPERATOR_PROFILE_NOT_FOUND",
    "The operator profile was not found.",
  );
}

export function operatorNotVerified(): AppError {
  return new AppError(
    403,
    "OPERATOR_NOT_VERIFIED",
    "Operator verification is required for this action.",
  );
}

export function invalidReference(path: string, message: string): AppError {
  return new AppError(400, "VALIDATION_ERROR", "Request validation failed.", [
    { path, code: "custom", message },
  ]);
}

export function availabilityRuleOverlap(): AppError {
  return new AppError(
    409,
    "AVAILABILITY_RULE_OVERLAP",
    "The availability rule overlaps another active rule for the same day and consultation mode.",
  );
}

export function availabilityRuleInactive(): AppError {
  return new AppError(
    409,
    "AVAILABILITY_RULE_INACTIVE",
    "The availability rule is not active.",
  );
}

export function slotOverlap(): AppError {
  return new AppError(
    409,
    "SLOT_OVERLAP",
    "The slot interval overlaps another active slot for this operator.",
  );
}

export function slotInPast(): AppError {
  return new AppError(
    400,
    "SLOT_IN_PAST",
    "A slot cannot be created or reopened in the past.",
  );
}

export function slotNotModifiable(): AppError {
  return new AppError(
    409,
    "SLOT_NOT_MODIFIABLE",
    "The slot cannot be modified in its current status.",
  );
}

export function slotAlreadyExists(): AppError {
  return new AppError(
    409,
    "SLOT_ALREADY_EXISTS",
    "A slot already starts at this time for this operator.",
  );
}

export function scheduleLockBusy(): AppError {
  return new AppError(
    409,
    "SCHEDULE_LOCK_BUSY",
    "Another scheduling operation is in progress for this operator. Try again.",
  );
}

export function scheduleLockNotOwned(): AppError {
  return new AppError(
    409,
    "SCHEDULE_LOCK_NOT_OWNED",
    "The schedule lock is not held by the supplied owner token.",
  );
}
