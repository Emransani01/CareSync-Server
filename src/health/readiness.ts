import {
  getConfirmedDatabaseConnectionState,
  getDatabaseTopology,
  type DatabaseConnectionState,
  type DatabaseTopologyReadiness,
} from "../config/database.js";
import { logger } from "../utils/logger.js";
import type { IndexReadinessSummary } from "../indexes/indexReadiness.js";

export interface HealthReadinessSnapshot {
  database: DatabaseConnectionState;
  topology: DatabaseTopologyReadiness;
  indexes: IndexReadinessSummary;
  ready: boolean;
}

function unknownIndexes(): IndexReadinessSummary {
  return {
    status: "unknown",
    declaredIndexes: 0,
    present: 0,
    missing: 0,
    conflicts: 0,
    duplicateBlockers: 0,
    checkedAt: new Date().toISOString(),
  };
}

/**
 * Lazily load the index readiness module so the reviewed 24-model index
 * catalog is never imported during normal application startup. The import
 * runs read-only checks only when a connected health probe requests it.
 */
async function probeIndexes(): Promise<IndexReadinessSummary> {
  try {
    const readiness = await import("../indexes/indexReadiness.js");
    return await readiness.getIndexReadiness();
  } catch (error) {
    logger.warn("Unable to evaluate index readiness", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    return unknownIndexes();
  }
}

/**
 * Readiness snapshot for the health endpoint.
 *
 * Ready requires: connected MongoDB, a writable replica-set primary for
 * transactions, and every schema-declared index present without conflicts or
 * duplicate-data blockers. Index verification is strictly read-only.
 */
export async function getHealthReadiness(): Promise<HealthReadinessSnapshot> {
  const database = await getConfirmedDatabaseConnectionState();
  if (database !== "connected") {
    return {
      database,
      topology: { topology: "unknown", writablePrimary: false },
      indexes: unknownIndexes(),
      ready: false,
    };
  }

  const [topology, indexes] = await Promise.all([
    getDatabaseTopology(),
    probeIndexes(),
  ]);
  const ready =
    topology.topology === "replica_set" &&
    topology.writablePrimary &&
    indexes.status === "ready";

  return { database, topology, indexes, ready };
}
