import { AppError } from "../utils/appError.js";

export function aiConversationNotFound(): AppError {
  return new AppError(
    404,
    "RESOURCE_NOT_FOUND",
    "The requested resource was not found.",
  );
}

export function aiConversationMessageLimitReached(): AppError {
  return new AppError(
    409,
    "AI_CONVERSATION_MESSAGE_LIMIT_REACHED",
    "This conversation has reached its maximum number of messages. Start a new conversation.",
  );
}

export function aiRateLimited(): AppError {
  return new AppError(
    429,
    "AI_RATE_LIMITED",
    "Too many AI requests. Please wait before trying again.",
  );
}

export function aiProviderUnavailable(): AppError {
  return new AppError(
    502,
    "AI_PROVIDER_UNAVAILABLE",
    "The AI assistant is temporarily unavailable. Please try again later.",
  );
}

export function aiExternalProviderNotApproved(): AppError {
  return new AppError(
    503,
    "AI_EXTERNAL_PROVIDER_NOT_APPROVED",
    "The external AI provider is disabled until privacy approval is granted.",
  );
}
