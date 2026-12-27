import { EventEmitter } from "node:events";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  _resetDatabaseConnectionLifecycleForTests,
  registerDatabaseConnectionLifecycleLogging,
} from "../src/config/database.js";

type FakeConnection = EventEmitter & { readyState: number };

function createFakeConnection(readyState = 0): FakeConnection {
  const emitter = new EventEmitter() as FakeConnection;
  emitter.readyState = readyState;
  return emitter;
}

function createLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

describe("registerDatabaseConnectionLifecycleLogging", () => {
  afterEach(() => {
    _resetDatabaseConnectionLifecycleForTests();
    vi.restoreAllMocks();
  });

  it("registers lifecycle listeners once (idempotent)", () => {
    const connection = createFakeConnection();
    const log = createLogger();
    const onSpy = vi.spyOn(connection, "on");

    registerDatabaseConnectionLifecycleLogging({
      connection,
      log,
      metadata: {
        runtimeInstanceId: "instance-1",
        pid: 4242,
        processStartedAt: "2026-12-26T00:00:00.000Z",
        dbNameConfigured: true,
      },
    });
    registerDatabaseConnectionLifecycleLogging({
      connection,
      log,
      metadata: {
        runtimeInstanceId: "instance-2",
        pid: 9999,
        processStartedAt: "2099-01-01T00:00:00.000Z",
        dbNameConfigured: false,
      },
    });

    const events = onSpy.mock.calls.map(([event]) => event);
    expect(events.filter((event) => event === "connected")).toHaveLength(1);
    expect(events.filter((event) => event === "disconnected")).toHaveLength(1);
    expect(events.filter((event) => event === "disconnecting")).toHaveLength(1);
    expect(events.filter((event) => event === "reconnected")).toHaveLength(1);
    expect(events.filter((event) => event === "close")).toHaveLength(1);
    expect(events.filter((event) => event === "error")).toHaveLength(1);
    expect(onSpy).toHaveBeenCalledTimes(6);
  });

  it("logs safe metadata for connection state events", () => {
    const connection = createFakeConnection(2);
    const log = createLogger();

    registerDatabaseConnectionLifecycleLogging({
      connection,
      log,
      metadata: {
        runtimeInstanceId: "instance-1",
        pid: 4242,
        processStartedAt: "2026-12-26T00:00:00.000Z",
        dbNameConfigured: true,
      },
    });

    connection.readyState = 1;
    connection.emit("connected");
    connection.readyState = 0;
    connection.emit("disconnected");
    connection.readyState = 3;
    connection.emit("disconnecting");
    connection.readyState = 1;
    connection.emit("reconnected");
    connection.readyState = 0;
    connection.emit("close");

    expect(log.info).toHaveBeenCalledWith("MongoDB connection lifecycle event", {
      event: "connected",
      readyState: "connected",
      runtimeInstanceId: "instance-1",
      pid: 4242,
      processStartedAt: "2026-12-26T00:00:00.000Z",
      dbNameConfigured: true,
    });
    expect(log.info).toHaveBeenCalledWith("MongoDB connection lifecycle event", {
      event: "reconnected",
      readyState: "connected",
      runtimeInstanceId: "instance-1",
      pid: 4242,
      processStartedAt: "2026-12-26T00:00:00.000Z",
      dbNameConfigured: true,
    });
    expect(log.info).toHaveBeenCalledWith("MongoDB connection lifecycle event", {
      event: "close",
      readyState: "disconnected",
      runtimeInstanceId: "instance-1",
      pid: 4242,
      processStartedAt: "2026-12-26T00:00:00.000Z",
      dbNameConfigured: true,
    });

    expect(log.warn).toHaveBeenCalledWith("MongoDB connection lifecycle event", {
      event: "disconnected",
      readyState: "disconnected",
      runtimeInstanceId: "instance-1",
      pid: 4242,
      processStartedAt: "2026-12-26T00:00:00.000Z",
      dbNameConfigured: true,
    });
    expect(log.warn).toHaveBeenCalledWith("MongoDB connection lifecycle event", {
      event: "disconnecting",
      readyState: "disconnecting",
      runtimeInstanceId: "instance-1",
      pid: 4242,
      processStartedAt: "2026-12-26T00:00:00.000Z",
      dbNameConfigured: true,
    });
  });

  it("logs error events without exposing sensitive error details", () => {
    const connection = createFakeConnection(1);
    const log = createLogger();

    registerDatabaseConnectionLifecycleLogging({
      connection,
      log,
      metadata: {
        runtimeInstanceId: "instance-1",
        pid: 4242,
        processStartedAt: "2026-12-26T00:00:00.000Z",
        dbNameConfigured: false,
      },
    });

    const sensitiveError = Object.assign(
      new Error("mongodb+srv://user:secret@cluster.example.com/care?retryWrites=true"),
      {
        name: "MongoServerSelectionError",
        reason: { uri: "mongodb+srv://user:secret@cluster.example.com" },
        connectionString: "mongodb+srv://user:secret@cluster.example.com",
      },
    );

    connection.emit("error", sensitiveError);

    expect(log.error).toHaveBeenCalledTimes(1);
    const [message, payload] = log.error.mock.calls[0] as [string, Record<string, unknown>];
    expect(message).toBe("MongoDB connection lifecycle event");
    expect(payload).toEqual({
      event: "error",
      readyState: "connected",
      runtimeInstanceId: "instance-1",
      pid: 4242,
      processStartedAt: "2026-12-26T00:00:00.000Z",
      dbNameConfigured: false,
      errorName: "MongoServerSelectionError",
    });

    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain("mongodb+srv");
    expect(serialized).not.toContain("secret");
    expect(serialized).not.toContain("cluster.example.com");
    expect(serialized).not.toContain("retryWrites");
    expect(serialized).not.toContain("connectionString");
    expect(serialized).not.toContain("stack");
    expect(payload).not.toHaveProperty("message");
    expect(payload).not.toHaveProperty("stack");
    expect(payload).not.toHaveProperty("reason");
  });
});
