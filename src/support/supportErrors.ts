import { AppError } from "../utils/appError.js";

export function supportTicketNotFound(): AppError {
  return new AppError(
    404,
    "RESOURCE_NOT_FOUND",
    "The requested resource was not found.",
  );
}

export function supportTicketClosed(): AppError {
  return new AppError(
    409,
    "SUPPORT_TICKET_CLOSED",
    "Messages cannot be added to a closed support ticket.",
  );
}

export function supportTicketMessageLimitReached(): AppError {
  return new AppError(
    409,
    "SUPPORT_TICKET_MESSAGE_LIMIT_REACHED",
    "The support ticket has reached its maximum number of messages.",
  );
}

export function supportTicketInvalidTransition(): AppError {
  return new AppError(
    409,
    "SUPPORT_TICKET_INVALID_TRANSITION",
    "The support ticket cannot transition to the requested status.",
  );
}

export function supportTicketAssigneeInvalid(): AppError {
  return new AppError(
    400,
    "VALIDATION_ERROR",
    "Request validation failed.",
    [
      {
        path: "assignedTo",
        code: "custom",
        message: "assignedTo must reference an active admin user.",
      },
    ],
  );
}
