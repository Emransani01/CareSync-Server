import { Router } from "express";

import { getDatabaseConnectionState } from "../config/database.js";

export const healthRouter = Router();

// Readiness endpoint: 200 only when the database dependency is connected.
// Render (and load balancers) use this path, so a disconnected database must
// report unhealthy instead of a misleading 200 "ok".
healthRouter.get("/", (_request, response) => {
  const database = getDatabaseConnectionState();
  const ready = database === "connected";
  response.status(ready ? 200 : 503).json({
    success: ready,
    data: {
      status: ready ? "ok" : "degraded",
      database,
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    },
  });
});
