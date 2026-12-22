import { AppError } from "../utils/appError.js";

/** Generic 404: missing note or no patient/operator ownership access. */
export function consultationNoteAccessDenied(): AppError {
  return new AppError(
    404,
    "RESOURCE_NOT_FOUND",
    "The requested resource was not found.",
  );
}

export function consultationNoteNotAllowed(): AppError {
  return new AppError(
    409,
    "CONSULTATION_NOTE_NOT_ALLOWED",
    "A consultation note can only be written during or after a consultation.",
  );
}

export function consultationNoteAlreadyExists(): AppError {
  return new AppError(
    409,
    "CONSULTATION_NOTE_ALREADY_EXISTS",
    "A consultation note already exists for this appointment; update it instead.",
  );
}
