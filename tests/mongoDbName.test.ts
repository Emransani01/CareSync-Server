import mongoose from "mongoose";
import { afterEach, describe, expect, it, vi } from "vitest";

import { connectDatabase } from "../src/config/database.js";
import {
  MONGODB_DB_NAME_DEFAULT,
  resolveMongodbDbName,
} from "../src/config/mongoDbName.js";
import { AppError } from "../src/utils/appError.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("resolveMongodbDbName", () => {
  it("defaults to caresync", () => {
    expect(MONGODB_DB_NAME_DEFAULT).toBe("caresync");
    expect(resolveMongodbDbName({})).toBe("caresync");
  });

  it("accepts an explicit safe name", () => {
    expect(
      resolveMongodbDbName({ MONGODB_DB_NAME: " caresync_staging-1 " }),
    ).toBe("caresync_staging-1");
  });

  it("rejects unsafe names without echoing them", () => {
    for (const value of [
      "",
      "a".repeat(64),
      "bad/name",
      "bad.name",
      "bad name",
    ]) {
      let caught: unknown;
      try {
        resolveMongodbDbName({ MONGODB_DB_NAME: value });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(AppError);
      expect((caught as AppError).code).toBe("INVALID_ENVIRONMENT");
      expect((caught as Error).message).toContain("MONGODB_DB_NAME");
      expect((caught as Error).message).not.toContain("mongodb://");
      if (value.length > 0) {
        expect((caught as Error).message).not.toContain(value);
      }
    }
  });
});

describe("connectDatabase database selection", () => {
  it("forwards dbName only when explicitly provided", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const connectSpy = vi
      .spyOn(mongoose, "connect")
      .mockResolvedValue(mongoose as never);

    await connectDatabase("mongodb://127.0.0.1:27017/isolated", {
      dbName: "caresync",
    });
    expect(connectSpy).toHaveBeenLastCalledWith(
      "mongodb://127.0.0.1:27017/isolated",
      { serverSelectionTimeoutMS: 10_000, dbName: "caresync" },
    );

    // Isolated integration tests keep relying on their own URI database.
    await connectDatabase("mongodb://127.0.0.1:27017/isolated_test");
    expect(connectSpy).toHaveBeenLastCalledWith(
      "mongodb://127.0.0.1:27017/isolated_test",
      { serverSelectionTimeoutMS: 10_000 },
    );
  });
});
