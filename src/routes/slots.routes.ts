import { Router } from "express";

import type { SchedulingService } from "../scheduling/schedulingService.js";
import { asyncRoute } from "../utils/asyncRoute.js";

/**
 * Public read-only slot discovery. Only future `available` slots belonging to
 * active, verified operators and verified clinics are exposed.
 */
export function createSlotsRouter(schedulingService: SchedulingService): Router {
  const router = Router();

  router.get(
    "/",
    asyncRoute(async (request, response) => {
      const result = await schedulingService.listPublicSlots(request.query);
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/:slotId",
    asyncRoute(async (request, response) => {
      const slot = await schedulingService.getPublicSlot(request.params.slotId);
      response.status(200).json({ success: true, data: { slot } });
    }),
  );

  return router;
}
