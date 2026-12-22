import { z } from "zod";
import { describe, expect, it, vi } from "vitest";

import { validateBody } from "../src/middleware/validate.js";
import { AppError } from "../src/utils/appError.js";
import { parseWithZod } from "../src/utils/validation.js";

const testRequestSchema = z.object({
  email: z.string().trim().email(),
});

describe("Zod request validation convention", () => {
  it("returns parsed data on success", () => {
    const result = parseWithZod(testRequestSchema, {
      email: "  synthetic@example.test  ",
    });

    expect(result).toEqual({ email: "synthetic@example.test" });
  });

  it("throws a safe AppError validation response on failure", () => {
    const invalidValue = "not-a-valid-email";
    let thrown: unknown;
    try {
      parseWithZod(testRequestSchema, { email: invalidValue });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(AppError);
    const appError = thrown as AppError;
    expect(appError.statusCode).toBe(400);
    expect(appError.code).toBe("VALIDATION_ERROR");
    expect(appError.message).toBe("Request validation failed.");
    expect(appError.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "email" }),
      ]),
    );
    expect(JSON.stringify(appError.details)).not.toContain(invalidValue);
  });

  it("validates and replaces request.body in middleware", () => {
    const middleware = validateBody(testRequestSchema);
    const request = { body: { email: "synthetic@example.test" } };
    const next = vi.fn();

    middleware(request as never, {} as never, next);

    expect(next).toHaveBeenCalledWith();
    expect(request.body).toEqual({ email: "synthetic@example.test" });
  });

  it("forwards validation errors to next()", () => {
    const middleware = validateBody(testRequestSchema);
    const request = { body: { email: "invalid" } };
    const next = vi.fn();

    middleware(request as never, {} as never, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0]?.[0]).toBeInstanceOf(AppError);
  });
});
