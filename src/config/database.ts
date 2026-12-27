import { randomUUID } from "node:crypto";

import mongoose, { type ClientSession, type Connection } from "mongoose";

import { AppError } from "../utils/appError.js";
import { logger } from "../utils/logger.js";

export type DatabaseConnectionState =
  | "disconnected"
  | "connected"
  | "connecting"
  | "disconnecting"
  | "unknown";

export type DatabaseTopology = "replica_set" | "standalone" | "unknown";

export interface DatabaseTopologyReadiness {
  topology: DatabaseTopology;
  writablePrimary: boolean;
}

const CONNECTION_STATES: Record<number, DatabaseConnectionState> = {
  0: "disconnected",
  1: "connected",
  2: "connecting",
  3: "disconnecting",
};

type DatabaseLifecycleEvent =
  | "connected"
  | "disconnected"
  | "disconnecting"
  | "reconnected"
  | "close"
  | "error";

type LifecycleEventConnection = Pick<Connection, "on" | "readyState">;
type LifecycleLogger = Pick<typeof logger, "error" | "info" | "warn">;

export interface DatabaseLifecycleMetadata {
  runtimeInstanceId: string;
  pid: number;
  processStartedAt: string;
  dbNameConfigured: boolean;
}

interface DatabaseLifecycleState {
  listenersRegistered: boolean;
  metadata: DatabaseLifecycleMetadata;
}

interface RegisterDatabaseLifecycleLoggingOptions {
  connection?: LifecycleEventConnection;
  log?: LifecycleLogger;
  metadata?: Partial<DatabaseLifecycleMetadata>;
}

const DEFAULT_DB_NAME_CONFIGURED = false;

const databaseLifecycleState: DatabaseLifecycleState = {
  listenersRegistered: false,
  metadata: {
    runtimeInstanceId: randomUUID(),
    pid: process.pid,
    processStartedAt: new Date().toISOString(),
    dbNameConfigured: DEFAULT_DB_NAME_CONFIGURED,
  },
};

function normalizeLifecycleMetadata(
  metadata: Partial<DatabaseLifecycleMetadata> = {},
): DatabaseLifecycleMetadata {
  return {
    runtimeInstanceId:
      typeof metadata.runtimeInstanceId === "string" &&
      metadata.runtimeInstanceId.length > 0
        ? metadata.runtimeInstanceId
        : databaseLifecycleState.metadata.runtimeInstanceId,
    pid:
      typeof metadata.pid === "number" && Number.isInteger(metadata.pid)
        ? metadata.pid
        : databaseLifecycleState.metadata.pid,
    processStartedAt:
      typeof metadata.processStartedAt === "string" &&
      metadata.processStartedAt.length > 0
        ? metadata.processStartedAt
        : databaseLifecycleState.metadata.processStartedAt,
    dbNameConfigured:
      typeof metadata.dbNameConfigured === "boolean"
        ? metadata.dbNameConfigured
        : databaseLifecycleState.metadata.dbNameConfigured,
  };
}

function getConnectionState(
  connection: Pick<Connection, "readyState">,
): DatabaseConnectionState {
  return CONNECTION_STATES[connection.readyState] ?? "unknown";
}

function logDatabaseLifecycleEvent(
  event: DatabaseLifecycleEvent,
  connection: Pick<Connection, "readyState">,
  log: LifecycleLogger,
  metadata: DatabaseLifecycleMetadata,
  error?: unknown,
): void {
  const payload: Record<string, unknown> = {
    event,
    readyState: getConnectionState(connection),
    ...metadata,
  };

  if (error !== undefined) {
    payload.errorName = error instanceof Error ? error.name : "UnknownError";
    log.error("MongoDB connection lifecycle event", payload);
    return;
  }

  if (event === "disconnected" || event === "disconnecting") {
    log.warn("MongoDB connection lifecycle event", payload);
    return;
  }

  log.info("MongoDB connection lifecycle event", payload);
}

export function registerDatabaseConnectionLifecycleLogging(
  options: RegisterDatabaseLifecycleLoggingOptions = {},
): void {
  if (databaseLifecycleState.listenersRegistered) {
    return;
  }

  const connection = options.connection ?? mongoose.connection;
  const log = options.log ?? logger;
  databaseLifecycleState.metadata = normalizeLifecycleMetadata(
    options.metadata,
  );

  const events: DatabaseLifecycleEvent[] = [
    "connected",
    "disconnected",
    "disconnecting",
    "reconnected",
    "close",
  ];

  for (const event of events) {
    connection.on(event, () => {
      logDatabaseLifecycleEvent(
        event,
        connection,
        log,
        databaseLifecycleState.metadata,
      );
    });
  }

  connection.on("error", (error: unknown) => {
    logDatabaseLifecycleEvent(
      "error",
      connection,
      log,
      databaseLifecycleState.metadata,
      error,
    );
  });

  databaseLifecycleState.listenersRegistered = true;
}

export function _resetDatabaseConnectionLifecycleForTests(): void {
  databaseLifecycleState.listenersRegistered = false;
  databaseLifecycleState.metadata = {
    runtimeInstanceId: randomUUID(),
    pid: process.pid,
    processStartedAt: new Date().toISOString(),
    dbNameConfigured: DEFAULT_DB_NAME_CONFIGURED,
  };
}

export type TransactionConnection = Pick<
  Connection,
  "readyState" | "startSession"
>;

export const DEFAULT_TRANSACTION_MAX_ATTEMPTS = 3;
export const DEFAULT_TRANSACTION_MAX_COMMIT_ATTEMPTS = 5;
export const DEFAULT_TRANSACTION_RETRY_BASE_DELAY_MS = 20;

const TRANSIENT_TRANSACTION_ERROR = "TransientTransactionError";
const UNKNOWN_TRANSACTION_COMMIT_RESULT =
  "UnknownTransactionCommitResult";

export type TransactionOptions = {
  connection?: TransactionConnection;
  /** Total transaction callback attempts on transient errors (default 3). */
  maxAttempts?: number;
  /** Total commit attempts on unknown commit results (default 5). */
  maxCommitAttempts?: number;
  /** Base exponential-backoff delay in milliseconds (default 20). */
  retryBaseDelayMs?: number;
  /** Test/operations hook for deterministic backoff. */
  sleep?: (delayMs: number) => Promise<void>;
};

export function getDatabaseConnectionState(): DatabaseConnectionState {
  return CONNECTION_STATES[mongoose.connection.readyState] ?? "unknown";
}

type InternalMongooseConnection = {
  _readyState?: number;
  db?: {
    admin(): {
      command(doc: Record<string, unknown>): Promise<unknown>;
    };
  };
};

/**
 * Confirms the observable Mongoose connection state without creating a new
 * connection or pool.
 *
 * Mongoose 9's `readyState` getter can report `disconnected` after a missed
 * heartbeat window (for example when a serverless instance is frozen/thawed),
 * even while the underlying client is still internally connected. In that
 * specific case we issue a read-only `ping` on the existing client. A
 * successful ping means the connection is usable; a failed ping keeps the
 * reported disconnected state. This does not create duplicate connections.
 */
export async function getConfirmedDatabaseConnectionState(): Promise<DatabaseConnectionState> {
  const reported = getDatabaseConnectionState();
  if (reported !== "disconnected") {
    return reported;
  }

  const connection = mongoose.connection as unknown as InternalMongooseConnection & {
    _lastHeartbeatAt?: number | null;
  };
  if (connection._readyState !== 1 || !connection.db) {
    return reported;
  }

  try {
    await connection.db.admin().command({ ping: 1 });
    // Refresh internal heartbeat marker so Mongoose's stale-heartbeat getter
    // does not keep reporting disconnected after a successful liveness check.
    connection._lastHeartbeatAt = Date.now();
    return "connected";
  } catch {
    return reported;
  }
}

/**
 * Read-only topology probe used by readiness checks. Multi-document
 * transactions require a replica set whose primary is writable; a standalone
 * MongoDB (or a secondary) is reported as not transaction-ready. The driver's
 * `hello` command is harmless and does not expose connection details to
 * callers. Failures degrade to `unknown` rather than throwing.
 */
export async function getDatabaseTopology(): Promise<DatabaseTopologyReadiness> {
  const connectionState = await getConfirmedDatabaseConnectionState();
  if (connectionState !== "connected" || !mongoose.connection.db) {
    return { topology: "unknown", writablePrimary: false };
  }
  try {
    const hello = (await mongoose.connection.db.admin().command({
      hello: 1,
    })) as {
      setName?: unknown;
      isWritablePrimary?: unknown;
      ismaster?: unknown;
      ok?: unknown;
    };
    if (typeof hello.setName === "string" && hello.setName.length > 0) {
      return {
        topology: "replica_set",
        writablePrimary:
          hello.isWritablePrimary === true || hello.ismaster === true,
      };
    }
    if (hello.ok === 1 || hello.ok === true) {
      return { topology: "standalone", writablePrimary: true };
    }
    return { topology: "unknown", writablePrimary: false };
  } catch {
    return { topology: "unknown", writablePrimary: false };
  }
}

export interface ConnectDatabaseOptions {
  /**
   * Explicit database name. Callers pass the validated configuration value;
   * tests omit it so their isolated URI database names remain authoritative.
   */
  dbName?: string;
}

export async function connectDatabase(
  uri: string,
  options: ConnectDatabaseOptions = {},
): Promise<void> {
  registerDatabaseConnectionLifecycleLogging({
    metadata: {
      dbNameConfigured:
        typeof options.dbName === "string" && options.dbName.length > 0,
    },
  });

  try {
    await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 10_000,
      ...(options.dbName ? { dbName: options.dbName } : {}),
    });

    console.log("\x1b[32m%s\x1b[0m", "✓ MongoDB connected successfully");
  } catch {
    // Deliberately avoid surfacing driver details that could contain connection info.
    throw new AppError(
      503,
      "DATABASE_CONNECTION_FAILED",
      "Unable to connect to MongoDB. Check the connection string and database availability.",
    );
  }
}

export async function disconnectDatabase(): Promise<void> {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

function hasErrorLabel(error: unknown, label: string): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const candidate = error as {
    hasErrorLabel?: unknown;
    errorLabels?: unknown;
  };
  if (typeof candidate.hasErrorLabel === "function") {
    try {
      if (
        (candidate.hasErrorLabel as (value: string) => unknown).call(
          error,
          label,
        ) === true
      ) {
        return true;
      }
    } catch {
      // Fall back to the errorLabels array if hasErrorLabel is unusable.
    }
  }
  return (
    Array.isArray(candidate.errorLabels) &&
    candidate.errorLabels.includes(label)
  );
}

function readPositiveIntegerOption(
  value: number | undefined,
  fallback: number,
  name: string,
): number {
  if (value === undefined) {
    return fallback;
  }
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer.`);
  }
  return value;
}

function readNonNegativeNumberOption(
  value: number | undefined,
  fallback: number,
  name: string,
): number {
  if (value === undefined) {
    return fallback;
  }
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative number.`);
  }
  return value;
}

function retryDelay(baseDelayMs: number, ordinal: number): number {
  return baseDelayMs * 2 ** Math.max(0, ordinal - 1);
}

function defaultSleep(delayMs: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, delayMs);
  });
}

async function safeAbort(session: ClientSession): Promise<void> {
  if (!session.inTransaction()) {
    return;
  }
  try {
    await session.abortTransaction();
  } catch {
    // Preserve the original operation/transaction error.
  }
}

/**
 * Runs a database-only operation inside a MongoDB transaction with bounded
 * retry handling for MongoDB's transaction error labels:
 *
 * - `TransientTransactionError` during the callback or commit aborts the
 *   transaction and retries the whole callback up to `maxAttempts` times, each
 *   with a fresh session and exponential backoff.
 * - `UnknownTransactionCommitResult` retries only `commitTransaction` on the
 *   same session up to `maxCommitAttempts` times; the callback is not rerun.
 * - Every other error (validation, duplicate key, business errors, etc.) aborts
 *   and is rethrown immediately without retrying.
 *
 * The callback must be safe to rerun and must contain only database work.
 * Never perform non-idempotent external provider calls (for example Stripe
 * Checkout/Refund API requests) inside the callback: call them before or after
 * the transaction and persist their outcome separately.
 *
 * Requires a MongoDB replica-set deployment such as MongoDB Atlas. Standalone
 * MongoDB does not support multi-document transactions. Every session is ended
 * in a finally block.
 */
export async function withTransaction<T>(
  operation: (session: ClientSession) => Promise<T>,
  options: TransactionOptions = {},
): Promise<T> {
  const connection = options.connection ?? mongoose.connection;
  const maxAttempts = readPositiveIntegerOption(
    options.maxAttempts,
    DEFAULT_TRANSACTION_MAX_ATTEMPTS,
    "maxAttempts",
  );
  const maxCommitAttempts = readPositiveIntegerOption(
    options.maxCommitAttempts,
    DEFAULT_TRANSACTION_MAX_COMMIT_ATTEMPTS,
    "maxCommitAttempts",
  );
  const retryBaseDelayMs = readNonNegativeNumberOption(
    options.retryBaseDelayMs,
    DEFAULT_TRANSACTION_RETRY_BASE_DELAY_MS,
    "retryBaseDelayMs",
  );
  const sleep = options.sleep ?? defaultSleep;

  if (connection.readyState !== 1) {
    throw new AppError(
      503,
      "DATABASE_NOT_CONNECTED",
      "Database connection is not ready for a transaction.",
    );
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const session = await connection.startSession();

    try {
      session.startTransaction();

      let result: T;
      try {
        result = await operation(session);
      } catch (error) {
        await safeAbort(session);
        if (
          hasErrorLabel(error, TRANSIENT_TRANSACTION_ERROR) &&
          attempt < maxAttempts
        ) {
          await sleep(retryDelay(retryBaseDelayMs, attempt));
          continue;
        }
        throw error;
      }

      let retryWholeTransaction = false;
      let committed = false;
      let commitAttempt = 0;

      while (!committed) {
        commitAttempt += 1;
        try {
          await session.commitTransaction();
          committed = true;
        } catch (error) {
          const unknownCommitResult = hasErrorLabel(
            error,
            UNKNOWN_TRANSACTION_COMMIT_RESULT,
          );
          if (unknownCommitResult) {
            if (commitAttempt < maxCommitAttempts) {
              await sleep(retryDelay(retryBaseDelayMs, commitAttempt));
              continue;
            }
            // Commit outcome is unknown; do not attempt to abort a transaction
            // that may already have committed.
            throw error;
          }

          await safeAbort(session);
          if (
            hasErrorLabel(error, TRANSIENT_TRANSACTION_ERROR) &&
            attempt < maxAttempts
          ) {
            await sleep(retryDelay(retryBaseDelayMs, attempt));
            retryWholeTransaction = true;
            break;
          }
          throw error;
        }
      }

      if (retryWholeTransaction) {
        continue;
      }
      return result;
    } finally {
      await session.endSession();
    }
  }

  // The loop always returns or throws on its final attempt.
  throw new Error("Transaction retry loop exhausted.");
}
