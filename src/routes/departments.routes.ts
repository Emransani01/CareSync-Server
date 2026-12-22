import { Router } from "express";

import type { DiscoveryService } from "../discovery/discoveryService.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export function createDepartmentsRouter(
  discoveryService: DiscoveryService,
): Router {
  const router = Router();

  router.get(
    "/",
    asyncRoute(async (request, response) => {
      const result = await discoveryService.listDepartments(request.query);
      response.status(200).json({
        success: true,
        data: result,
      });
    }),
  );

  router.get(
    "/:idOrSlug",
    asyncRoute(async (request, response) => {
      const department = await discoveryService.getDepartment(
        request.params.idOrSlug,
      );
      response.status(200).json({
        success: true,
        data: { department },
      });
    }),
  );

  return router;
}
