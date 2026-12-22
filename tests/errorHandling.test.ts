import mongoose, { Schema } from "mongoose";
import { afterEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "../src/middleware/errorHandler.js";
import { AppError } from "../src/utils/appError.js";

function createResponse() {
  const json = vi.fn();
  const status = vi.fn().mockReturnValue({ json });
  return {
    headersSent: false,
    status,
    json,
  };
}

function runHandler(error: unknown) {
  const response = createResponse();
  const next = vi.fn();
  errorHandler(
    error,
    {} as never,
    response as never,
    next,
  );
  return { response, next };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("centralized error mapping", () => {
  it("preserves AppError status, code, message, and details", () => {
    const { response } = runHandler(
      new AppError(403, "FORBIDDEN", "Access denied.", { reason: "role" }),
    );

    expect(response.status).toHaveBeenCalledWith(403);
    expect(response.json).toHaveBeenCalledWith({
      success: false,
      error: {
        code: "FORBIDDEN",
        message: "Access denied.",
        details: { reason: "role" },
      },
    });
  });

  it("maps MongoDB duplicate-key errors without exposing field values", () => {
    const { response } = runHandler({
      name: "MongoServerError",
      code: 11000,
      keyValue: { email: "synthetic-private@example.test" },
    });

    expect(response.status).toHaveBeenCalledWith(409);
    expect(response.json).toHaveBeenCalledWith({
      success: false,
      error: {
        code: "DUPLICATE_RESOURCE",
        message: "A resource with the same unique value already exists.",
        details: { fields: ["email"] },
      },
    });
    expect(JSON.stringify(response.json.mock.calls[0]?.[0])).not.toContain(
      "synthetic-private@example.test",
    );
  });

  it("maps Mongoose ValidationError without echoing values", async () => {
    const schema = new Schema({ email: { type: String, required: true } });
    const Model = mongoose.models.TestValidationErrorWidget ??
      mongoose.model("TestValidationErrorWidget", schema);
    const validationError = await new Model({})
      .validate()
      .catch((error: unknown) => error);
    expect(validationError).toBeInstanceOf(mongoose.Error.ValidationError);

    const { response } = runHandler(validationError);

    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith({
      success: false,
      error: {
        code: "VALIDATION_ERROR",
        message: "One or more fields failed validation.",
        details: [{ path: "email", kind: "required" }],
      },
    });

    mongoose.deleteModel("TestValidationErrorWidget");
  });

  it("maps Mongoose CastError without exposing the invalid value", () => {
    const castError = new mongoose.Error.CastError(
      "ObjectId",
      "synthetic-invalid-id",
      "patientId",
    );
    const { response } = runHandler(castError);

    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith({
      success: false,
      error: {
        code: "INVALID_FIELD_VALUE",
        message: "One or more fields have an invalid value.",
        details: { path: "patientId", expectedType: "ObjectId" },
      },
    });
    expect(JSON.stringify(response.json.mock.calls[0]?.[0])).not.toContain(
      "synthetic-invalid-id",
    );
  });

  it("preserves malformed JSON handling", () => {
    const syntaxError = new SyntaxError("Unexpected end of JSON input") as SyntaxError & {
      status?: number;
    };
    syntaxError.status = 400;

    const { response } = runHandler(syntaxError);

    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith({
      success: false,
      error: {
        code: "INVALID_JSON",
        message: "Request body contains invalid JSON.",
      },
    });
  });

  it("maps known router URI decoding errors to a generic 400 without echoing input", () => {
    const uriError = new URIError(
      "Failed to decode param '%E0%A4%A'",
    ) as URIError & { status?: number; statusCode?: number };
    uriError.status = 400;
    uriError.statusCode = 400;
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    const { response } = runHandler(uriError);

    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith({
      success: false,
      error: {
        code: "VALIDATION_ERROR",
        message: "Request validation failed.",
      },
    });
    expect(JSON.stringify(response.json.mock.calls[0]?.[0])).not.toContain(
      "%E0%A4%A",
    );
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("does not treat a URIError with a different status as a path validation error", () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const uriError = new URIError("internal uri detail") as URIError & {
      status?: number;
    };
    uriError.status = 500;

    const { response } = runHandler(uriError);

    expect(response.status).toHaveBeenCalledWith(500);
    expect(response.json).toHaveBeenCalledWith({
      success: false,
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "An unexpected error occurred.",
      },
    });
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(response.json.mock.calls[0]?.[0])).not.toContain(
      "internal uri detail",
    );
  });

  it("returns a generic 500 and logs no raw error message for unexpected errors", () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const { response } = runHandler(
      new Error("sensitive internal detail that must not be logged"),
    );

    expect(response.status).toHaveBeenCalledWith(500);
    expect(response.json).toHaveBeenCalledWith({
      success: false,
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "An unexpected error occurred.",
      },
    });
    expect(consoleError).toHaveBeenCalledTimes(1);
    const logged = String(consoleError.mock.calls[0]?.[0]);
    expect(logged).not.toContain("sensitive internal detail");
    expect(JSON.stringify(response.json.mock.calls[0]?.[0])).not.toContain(
      "sensitive internal detail",
    );
  });
});
