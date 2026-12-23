import { OPERATOR_CLINIC_ASSOCIATIONS_MAX_COUNT } from "../models/OperatorProfile.model.js";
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

export function directoryApprovalRequired(): AppError {
  return new AppError(
    403,
    "DOCTOR_DIRECTORY_APPROVAL_REQUIRED",
    "Real doctor directory approval is required for public discovery.",
  );
}

export function clinicAlreadyAssociated(): AppError {
  return new AppError(
    409,
    "OPERATOR_CLINIC_ALREADY_ASSOCIATED",
    "The clinic is already associated with this operator.",
  );
}

export function clinicAssociationLimitReached(): AppError {
  return new AppError(
    409,
    "OPERATOR_CLINIC_ASSOCIATION_LIMIT_REACHED",
    `An operator may be associated with at most ${OPERATOR_CLINIC_ASSOCIATIONS_MAX_COUNT} clinics.`,
  );
}

export function verificationInvalidTransition(): AppError {
  return new AppError(
    409,
    "OPERATOR_VERIFICATION_INVALID_TRANSITION",
    "The requested verification transition is not allowed from the current verification status.",
  );
}

export function resubmissionNotAllowed(): AppError {
  return new AppError(
    409,
    "OPERATOR_RESUBMISSION_NOT_ALLOWED",
    "Only a rejected operator application can be resubmitted.",
  );
}

export function verificationEvidenceConflict(): AppError {
  return new AppError(
    409,
    "OPERATOR_VERIFICATION_EVIDENCE_CONFLICT",
    "Verification evidence changed during review. Reload and try again.",
  );
}

export function verificationConflict(): AppError {
  return new AppError(
    409,
    "OPERATOR_VERIFICATION_CONFLICT",
    "The operator verification status changed concurrently. Reload and try again.",
  );
}

export function accountInvalidTransition(): AppError {
  return new AppError(
    409,
    "OPERATOR_ACCOUNT_INVALID_TRANSITION",
    "The requested account status transition is not allowed from the current account status.",
  );
}

export function accountConflict(): AppError {
  return new AppError(
    409,
    "OPERATOR_ACCOUNT_CONFLICT",
    "The operator account status changed concurrently. Reload and try again.",
  );
}

export function bmdcRegistrationAlreadyInUse(): AppError {
  return new AppError(
    409,
    "BMDC_REGISTRATION_ALREADY_IN_USE",
    "This BM&DC registration number is already associated with another doctor profile.",
  );
}

export function bmdcConfirmationInvalidTransition(): AppError {
  return new AppError(
    409,
    "BMDC_CONFIRMATION_INVALID_TRANSITION",
    "The requested BM&DC confirmation transition is not allowed from the current status.",
  );
}

export function invalidReference(
  path: string,
  message: string,
): AppError {
  return new AppError(
    400,
    "VALIDATION_ERROR",
    "Request validation failed.",
    [{ path, code: "custom", message }],
  );
}
