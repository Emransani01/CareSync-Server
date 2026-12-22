import { Router } from "express";

import type { DiscoveryService } from "../discovery/discoveryService.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export function createClinicsRouter(discoveryService: DiscoveryService): Router {
  const router = Router();

  router.get(
    "/",
    asyncRoute(async (request, response) => {
      const result = await discoveryService.listClinics(request.query);
      response.status(200).json({
        success: true,
        data: result,
      });
    }),
  );

  router.get(
    "/:idOrSlug",
    asyncRoute(async (request, response) => {
      const clinic = await discoveryService.getClinic(request.params.idOrSlug);
      response.status(200).json({
        success: true,
        data: { clinic },
      });
    }),
  );

  return router;
}
