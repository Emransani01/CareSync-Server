import { Router } from "express";

import { listBangladeshLocationTree } from "../locations/bangladeshLocations.js";

/**
 * Public read-only Bangladesh location reference data. It is intentionally
 * stateless: the canonical dataset is the server-side module, so the Client
 * never needs to maintain a second copy.
 */
export function createLocationsRouter(): Router {
  const router = Router();

  router.get("/", (_request, response) => {
    response.status(200).json({
      success: true,
      data: { divisions: listBangladeshLocationTree() },
    });
  });

  return router;
}
