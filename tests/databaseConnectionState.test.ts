import { afterEach, describe, expect, it, vi } from "vitest";
import mongoose from "mongoose";

import {
  getConfirmedDatabaseConnectionState,
} from "../src/config/database.js";

type MutableConnection = {
  readyState: number;
  _readyState?: number;
  db?: { admin: () => { command: (doc: Record<string, unknown>) => Promise<unknown> } };
};

describe("getConfirmedDatabaseConnectionState", () => {
  const connection = mongoose.connection as unknown as MutableConnection;
  const originalDescriptor = Object.getOwnPropertyDescriptor(connection, "readyState");
  const originalInternalReadyState = connection._readyState;
  const originalDb = connection.db;

  function setReportedReadyState(value: number): void {
    Object.defineProperty(connection, "readyState", {
      configurable: true,
      get: () => value,
    });
  }

  afterEach(() => {
    if (originalDescriptor) {
      Object.defineProperty(connection, "readyState", originalDescriptor);
    }
    connection._readyState = originalInternalReadyState;
    connection.db = originalDb;
    vi.restoreAllMocks();
  });

  it("returns reported state when connection is already connected", async () => {
    setReportedReadyState(1);
    connection._readyState = 1;
    const command = vi.fn().mockResolvedValue({ ok: 1 });
    connection.db = { admin: () => ({ command }) } as MutableConnection["db"];

    await expect(getConfirmedDatabaseConnectionState()).resolves.toBe("connected");
    expect(command).not.toHaveBeenCalled();
  });

  it("confirms stale disconnected reports with a read-only ping", async () => {
    setReportedReadyState(0);
    connection._readyState = 1;
    const command = vi.fn().mockResolvedValue({ ok: 1 });
    connection.db = { admin: () => ({ command }) } as MutableConnection["db"];

    await expect(getConfirmedDatabaseConnectionState()).resolves.toBe("connected");
    expect(command).toHaveBeenCalledWith({ ping: 1 });
  });

  it("keeps disconnected when ping fails (no new connection)", async () => {
    setReportedReadyState(0);
    connection._readyState = 1;
    const command = vi.fn().mockRejectedValue(new Error("ping failed"));
    connection.db = { admin: () => ({ command }) } as MutableConnection["db"];

    await expect(getConfirmedDatabaseConnectionState()).resolves.toBe("disconnected");
    expect(command).toHaveBeenCalledWith({ ping: 1 });
  });

  it("does not ping when internal state is not connected", async () => {
    setReportedReadyState(0);
    connection._readyState = 0;
    const command = vi.fn().mockResolvedValue({ ok: 1 });
    connection.db = { admin: () => ({ command }) } as MutableConnection["db"];

    await expect(getConfirmedDatabaseConnectionState()).resolves.toBe("disconnected");
    expect(command).not.toHaveBeenCalled();
  });
});
