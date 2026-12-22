import type { ClientSession } from "mongoose";
import { describe, expect, it, vi } from "vitest";

import {
  withTransaction,
  type TransactionConnection,
} from "../src/config/database.js";
import { AppError } from "../src/utils/appError.js";

function createSession(overrides: Partial<Record<keyof ClientSession, unknown>> = {}) {
  const session = {
    startTransaction: vi.fn(),
    commitTransaction: vi.fn().mockResolvedValue(undefined),
    abortTransaction: vi.fn().mockResolvedValue(undefined),
    endSession: vi.fn().mockResolvedValue(undefined),
    inTransaction: vi.fn().mockReturnValue(true),
    ...overrides,
  };
  return session;
}

function createConnection(session: ReturnType<typeof createSession>, readyState = 1) {
  return {
    readyState,
    startSession: vi.fn().mockResolvedValue(session),
  };
}

function createLabeledError(
  labels: readonly string[],
  message = "labeled transaction error",
) {
  const error = new Error(message) as Error & { errorLabels: string[] };
  error.errorLabels = [...labels];
  return error;
}

describe("withTransaction", () => {
  it("commits and always ends the session on success", async () => {
    const session = createSession();
    const connection = createConnection(session);
    const operation = vi.fn().mockResolvedValue("result");

    const result = await withTransaction(operation, {
      connection: connection as unknown as TransactionConnection,
    });

    expect(result).toBe("result");
    expect(session.startTransaction).toHaveBeenCalledTimes(1);
    expect(operation).toHaveBeenCalledTimes(1);
    expect(operation).toHaveBeenCalledWith(session);
    expect(session.commitTransaction).toHaveBeenCalledTimes(1);
    expect(session.abortTransaction).not.toHaveBeenCalled();
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it("aborts, ends the session, and does not retry when the operation fails", async () => {
    const session = createSession();
    const connection = createConnection(session);
    const originalError = new Error("synthetic operation failure");
    const operation = vi.fn().mockRejectedValue(originalError);

    await expect(
      withTransaction(operation, {
        connection: connection as unknown as TransactionConnection,
      }),
    ).rejects.toBe(originalError);

    expect(operation).toHaveBeenCalledTimes(1);
    expect(session.commitTransaction).not.toHaveBeenCalled();
    expect(session.abortTransaction).toHaveBeenCalledTimes(1);
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it("preserves the operation error even if aborting fails", async () => {
    const session = createSession({
      abortTransaction: vi.fn().mockRejectedValue(new Error("abort failed")),
    });
    const connection = createConnection(session);
    const originalError = new Error("original failure");

    await expect(
      withTransaction(
        async () => {
          throw originalError;
        },
        { connection: connection as unknown as TransactionConnection },
      ),
    ).rejects.toBe(originalError);

    expect(session.abortTransaction).toHaveBeenCalledTimes(1);
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it("does not start a session when the database is not connected", async () => {
    const session = createSession();
    const connection = createConnection(session, 0);

    await expect(
      withTransaction(async () => "unreachable", {
        connection: connection as unknown as TransactionConnection,
      }),
    ).rejects.toMatchObject<Partial<AppError>>({
      statusCode: 503,
      code: "DATABASE_NOT_CONNECTED",
    });

    expect(connection.startSession).not.toHaveBeenCalled();
    expect(session.endSession).not.toHaveBeenCalled();
  });

  it("aborts and ends the session when commit fails", async () => {
    const commitError = new Error("commit failed");
    const session = createSession({
      commitTransaction: vi.fn().mockRejectedValue(commitError),
    });
    const connection = createConnection(session);

    await expect(
      withTransaction(async () => "result", {
        connection: connection as unknown as TransactionConnection,
      }),
    ).rejects.toBe(commitError);

    expect(session.abortTransaction).toHaveBeenCalledTimes(1);
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it("retries a transient operation failure with a fresh session and backoff", async () => {
    const firstSession = createSession();
    const secondSession = createSession();
    const connection = {
      readyState: 1,
      startSession: vi
        .fn()
        .mockResolvedValueOnce(firstSession)
        .mockResolvedValueOnce(secondSession),
    };
    const transient = createLabeledError(["TransientTransactionError"]);
    const operation = vi
      .fn()
      .mockRejectedValueOnce(transient)
      .mockResolvedValueOnce("retried-result");
    const sleep = vi.fn().mockResolvedValue(undefined);

    const result = await withTransaction(operation, {
      connection: connection as unknown as TransactionConnection,
      sleep,
      retryBaseDelayMs: 10,
    });

    expect(result).toBe("retried-result");
    expect(connection.startSession).toHaveBeenCalledTimes(2);
    expect(operation).toHaveBeenCalledTimes(2);
    expect(operation).toHaveBeenNthCalledWith(2, secondSession);
    expect(firstSession.abortTransaction).toHaveBeenCalledTimes(1);
    expect(firstSession.commitTransaction).not.toHaveBeenCalled();
    expect(firstSession.endSession).toHaveBeenCalledTimes(1);
    expect(secondSession.commitTransaction).toHaveBeenCalledTimes(1);
    expect(secondSession.endSession).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(10);
  });

  it("detects transient labels through hasErrorLabel and bounds retry attempts", async () => {
    const firstSession = createSession();
    const secondSession = createSession();
    const connection = {
      readyState: 1,
      startSession: vi
        .fn()
        .mockResolvedValueOnce(firstSession)
        .mockResolvedValueOnce(secondSession),
    };
    const transient = Object.assign(new Error("transient"), {
      hasErrorLabel(label: string) {
        return label === "TransientTransactionError";
      },
    });
    const sleep = vi.fn().mockResolvedValue(undefined);
    const operation = vi.fn().mockRejectedValue(transient);

    await expect(
      withTransaction(operation, {
        connection: connection as unknown as TransactionConnection,
        maxAttempts: 2,
        sleep,
      }),
    ).rejects.toBe(transient);

    expect(operation).toHaveBeenCalledTimes(2);
    expect(connection.startSession).toHaveBeenCalledTimes(2);
    expect(firstSession.endSession).toHaveBeenCalledTimes(1);
    expect(secondSession.endSession).toHaveBeenCalledTimes(1);
    expect(firstSession.abortTransaction).toHaveBeenCalledTimes(1);
    expect(secondSession.abortTransaction).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it("does not retry duplicate-key or business errors", async () => {
    const session = createSession();
    const connection = createConnection(session);
    const duplicateError = Object.assign(new Error("duplicate key"), {
      code: 11000,
    });
    const operation = vi.fn().mockRejectedValue(duplicateError);
    const sleep = vi.fn().mockResolvedValue(undefined);

    await expect(
      withTransaction(operation, {
        connection: connection as unknown as TransactionConnection,
        sleep,
      }),
    ).rejects.toBe(duplicateError);

    expect(operation).toHaveBeenCalledTimes(1);
    expect(connection.startSession).toHaveBeenCalledTimes(1);
    expect(session.abortTransaction).toHaveBeenCalledTimes(1);
    expect(session.endSession).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("retries only commitTransaction on UnknownTransactionCommitResult", async () => {
    const unknownCommit = createLabeledError([
      "UnknownTransactionCommitResult",
    ]);
    const session = createSession({
      commitTransaction: vi
        .fn()
        .mockRejectedValueOnce(unknownCommit)
        .mockResolvedValueOnce(undefined),
    });
    const connection = createConnection(session);
    const operation = vi.fn().mockResolvedValue("committed-result");
    const sleep = vi.fn().mockResolvedValue(undefined);

    const result = await withTransaction(operation, {
      connection: connection as unknown as TransactionConnection,
      sleep,
      retryBaseDelayMs: 5,
    });

    expect(result).toBe("committed-result");
    expect(operation).toHaveBeenCalledTimes(1);
    expect(connection.startSession).toHaveBeenCalledTimes(1);
    expect(session.startTransaction).toHaveBeenCalledTimes(1);
    expect(session.commitTransaction).toHaveBeenCalledTimes(2);
    expect(session.abortTransaction).not.toHaveBeenCalled();
    expect(session.endSession).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(5);
  });

  it("bounds unknown commit retries without rerunning the operation or aborting", async () => {
    const unknownCommit = createLabeledError([
      "UnknownTransactionCommitResult",
    ]);
    const session = createSession({
      commitTransaction: vi.fn().mockRejectedValue(unknownCommit),
    });
    const connection = createConnection(session);
    const operation = vi.fn().mockResolvedValue("result");
    const sleep = vi.fn().mockResolvedValue(undefined);

    await expect(
      withTransaction(operation, {
        connection: connection as unknown as TransactionConnection,
        maxCommitAttempts: 3,
        maxAttempts: 3,
        sleep,
      }),
    ).rejects.toBe(unknownCommit);

    expect(operation).toHaveBeenCalledTimes(1);
    expect(session.commitTransaction).toHaveBeenCalledTimes(3);
    expect(session.abortTransaction).not.toHaveBeenCalled();
    expect(session.endSession).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it("retries the whole transaction when commit reports a transient error", async () => {
    const transient = createLabeledError(["TransientTransactionError"]);
    const firstSession = createSession({
      commitTransaction: vi.fn().mockRejectedValue(transient),
    });
    const secondSession = createSession();
    const connection = {
      readyState: 1,
      startSession: vi
        .fn()
        .mockResolvedValueOnce(firstSession)
        .mockResolvedValueOnce(secondSession),
    };
    const operation = vi.fn().mockResolvedValue("result");
    const sleep = vi.fn().mockResolvedValue(undefined);

    await expect(
      withTransaction(operation, {
        connection: connection as unknown as TransactionConnection,
        sleep,
      }),
    ).resolves.toBe("result");

    expect(operation).toHaveBeenCalledTimes(2);
    expect(connection.startSession).toHaveBeenCalledTimes(2);
    expect(firstSession.abortTransaction).toHaveBeenCalledTimes(1);
    expect(firstSession.endSession).toHaveBeenCalledTimes(1);
    expect(secondSession.commitTransaction).toHaveBeenCalledTimes(1);
    expect(secondSession.endSession).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it("rejects invalid retry options before starting a session", async () => {
    const session = createSession();
    const connection = createConnection(session);

    await expect(
      withTransaction(async () => "unreachable", {
        connection: connection as unknown as TransactionConnection,
        maxAttempts: 0,
      }),
    ).rejects.toBeInstanceOf(RangeError);

    expect(connection.startSession).not.toHaveBeenCalled();
  });
});
