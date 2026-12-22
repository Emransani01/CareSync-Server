import { AppError } from "../utils/appError.js";

export function reviewNotFound(): AppError {
  return new AppError(
    404,
    "RESOURCE_NOT_FOUND",
    "The requested resource was not found.",
  );
}

export function reviewAppointmentNotCompleted(): AppError {
  return new AppError(
    409,
    "REVIEW_APPOINTMENT_NOT_COMPLETED",
    "A review can only be submitted for a completed appointment.",
  );
}

export function reviewAlreadyExists(): AppError {
  return new AppError(
    409,
    "REVIEW_ALREADY_EXISTS",
    "A review already exists for this appointment.",
  );
}

export function reviewInvalidTransition(): AppError {
  return new AppError(
    409,
    "REVIEW_INVALID_TRANSITION",
    "The review cannot be moderated from its current status.",
  );
}
