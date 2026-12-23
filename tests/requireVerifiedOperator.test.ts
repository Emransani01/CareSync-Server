import type { NextFunction, Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";

import { createRequireVerifiedOperatorMiddleware } from "../src/middleware/requireVerifiedOperator.js";
import type { OperatorProfileRecord } from "../src/operators/operatorRepository.js";
import { AppError } from "../src/utils/appError.js";

function profile(
  verificationStatus: OperatorProfileRecord["verificationStatus"],
): OperatorProfileRecord {
  return {
    id: "670000000000000000000001",
    userId: "670000000000000000000002",
    licenseNumber: "SYNTHETIC-LICENSE",
    qualifications: [],
    departmentId: "670000000000000000000003",
    clinicIds: [],
    verificationStatus,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  };
}

function makeRequest(role: string): Request {
  return {
    auth: {
      userId: "670000000000000000000002",
      role,
      user: {},
    },
  } as unknown as Request;
}

async function invoke(
  middleware: ReturnType<typeof createRequireVerifiedOperatorMiddleware>,
  request: Request,
): Promise<{ next: ReturnType<typeof vi.fn>; error: AppError | undefined }> {
  const next = vi.fn();
  await middleware(request, {} as Response, next as unknown as NextFunction);
  return {
    next,
    error: next.mock.calls[0]?.[0] as AppError | undefined,
  };
}

describe("requireVerifiedOperator middleware", () => {
  it("rejects unauthenticated and non-operator requests", async () => {
    const middleware = createRequireVerifiedOperatorMiddleware({
      repository: { findProfileByUserId: vi.fn() },
    });

    const unauthenticated = await invoke(middleware, {} as Request);
    expect(unauthenticated.error).toMatchObject({
      statusCode: 401,
      code: "AUTH_REQUIRED",
    });

    const patient = await invoke(middleware, makeRequest("patient"));
    expect(patient.error).toMatchObject({
      statusCode: 403,
      code: "AUTH_FORBIDDEN",
    });
  });

  it("rejects operators without a profile or without verification", async () => {
    const findProfileByUserId = vi.fn();
    const middleware = createRequireVerifiedOperatorMiddleware({
      repository: { findProfileByUserId },
    });

    findProfileByUserId.mockResolvedValueOnce(null);
    expect((await invoke(middleware, makeRequest("operator"))).error)
      .toMatchObject({
        statusCode: 404,
        code: "OPERATOR_PROFILE_NOT_FOUND",
      });

    for (const status of ["pending", "rejected"] as const) {
      findProfileByUserId.mockResolvedValueOnce(profile(status));
      expect((await invoke(middleware, makeRequest("operator"))).error)
        .toMatchObject({
          statusCode: 403,
          code: "OPERATOR_NOT_VERIFIED",
        });
    }
  });

  it("allows verified operators through", async () => {
    const middleware = createRequireVerifiedOperatorMiddleware({
      repository: {
        findProfileByUserId: vi.fn().mockResolvedValue(profile("verified")),
      },
    });

    const result = await invoke(middleware, makeRequest("operator"));
    expect(result.next).toHaveBeenCalledWith();
    expect(result.error).toBeUndefined();
  });
});
