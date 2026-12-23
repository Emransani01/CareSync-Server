import { Router } from "express";

import type { DiscoveryService } from "../discovery/discoveryService.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export function createOperatorsRouter(discoveryService: DiscoveryService): Router {
  const router = Router();

  router.get(
    "/",
    asyncRoute(async (request, response) => {
      const result = await discoveryService.listOperators(request.query);
      response.status(200).json({
        success: true,
        data: result,
      });
    }),
  );

  router.get(
    "/:id",
    asyncRoute(async (request, response) => {
      const operator = await discoveryService.getOperator(request.params.id);
      response.status(200).json({
        success: true,
        data: { operator },
      });
    }),
  );

  router.get(
    "/:id/bmdc-confirmation",
    asyncRoute(async (request, response) => {
      const confirmation = await discoveryService.getBmdcConfirmation(
        request.params.id,
      );
      response.status(200).json({
        success: true,
        data: { confirmation },
      });
    }),
  );

  return router;
}
