import { Router } from "express";

import {
  getHealthReadiness,
  type HealthReadinessSnapshot,
} from "../health/readiness.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export interface HealthRouterOptions {
  /** Injectable readiness probe for isolated HTTP tests. */
  readinessProbe?: () => Promise<HealthReadinessSnapshot>;
}

export function createHealthRouter(options: HealthRouterOptions = {}): Router {
  const router = Router();
  const readinessProbe = options.readinessProbe ?? getHealthReadiness;

  // Readiness endpoint: 200 only when MongoDB is connected, transaction-ready
  // (writable replica-set primary), and all schema-declared indexes are
  // present with no conflicts/duplicate blockers. Index checks are read-only
  // and cached; the endpoint never exposes connection strings or index names.
  router.get(
    "/",
    asyncRoute(async (_request, response) => {
      let snapshot: HealthReadinessSnapshot;
      try {
        snapshot = await readinessProbe();
      } catch {
        snapshot = {
          database: "unknown",
          topology: { topology: "unknown", writablePrimary: false },
          indexes: {
            status: "unknown",
            declaredIndexes: 0,
            present: 0,
            missing: 0,
            conflicts: 0,
            duplicateBlockers: 0,
            checkedAt: new Date().toISOString(),
          },
          ready: false,
        };
      }
      response.status(snapshot.ready ? 200 : 503).json({
        success: snapshot.ready,
        data: {
          status: snapshot.ready ? "ok" : "degraded",
          database: snapshot.database,
          topology: snapshot.topology,
          indexes: snapshot.indexes,
          uptimeSeconds: Math.round(process.uptime()),
          timestamp: new Date().toISOString(),
        },
      });
    }),
  );

  return router;
}

export const healthRouter = createHealthRouter();
