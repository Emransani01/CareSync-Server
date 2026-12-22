import { Router, type Request } from "express";

import type { AuthService } from "../auth/authService.js";
import type { AuthConfig } from "../config/auth.js";
import { createAuthenticateMiddleware } from "../middleware/authenticate.js";
import { requireRole } from "../middleware/authorize.js";
import type { SupportService } from "../support/supportService.js";
import { AppError } from "../utils/appError.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export interface SupportRouterDependencies {
  authService: AuthService;
  config: AuthConfig;
  supportService: SupportService;
}

function authContext(request: Request) {
  if (!request.auth) {
    throw new AppError(401, "AUTH_REQUIRED", "Authentication is required.");
  }
  return request.auth;
}

/**
 * Authenticated self-service support endpoints at
 * `/api/v1/support-tickets`. Only the ticket owner can read or post.
 */
export function createSupportRouter(
  dependencies: SupportRouterDependencies,
): Router {
  const { authService, config, supportService } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });
  router.use(authenticate, requireRole("patient", "operator"));

  router.post(
    "/",
    asyncRoute(async (request, response) => {
      const auth = authContext(request);
      const ticket = await supportService.createTicket(
        auth.userId,
        auth.role === "operator" ? "operator" : "patient",
        request.body ?? {},
      );
      response.status(201).json({ success: true, data: { ticket } });
    }),
  );

  router.get(
    "/",
    asyncRoute(async (request, response) => {
      const result = await supportService.listMyTickets(
        authContext(request).userId,
        request.query,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/:ticketId",
    asyncRoute(async (request, response) => {
      const ticket = await supportService.getMyTicket(
        authContext(request).userId,
        request.params.ticketId,
      );
      response.status(200).json({ success: true, data: { ticket } });
    }),
  );

  router.post(
    "/:ticketId/messages",
    asyncRoute(async (request, response) => {
      const auth = authContext(request);
      const ticket = await supportService.addMyMessage(
        auth.userId,
        auth.role === "operator" ? "operator" : "patient",
        request.params.ticketId,
        request.body ?? {},
      );
      response.status(201).json({ success: true, data: { ticket } });
    }),
  );

  return router;
}

export function createAdminSupportRouter(
  dependencies: SupportRouterDependencies,
): Router {
  const { authService, config, supportService } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });
  router.use(authenticate, requireRole("admin"));

  router.get(
    "/",
    asyncRoute(async (request, response) => {
      const result = await supportService.listTicketsForAdmin(request.query);
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/:ticketId",
    asyncRoute(async (request, response) => {
      const ticket = await supportService.getTicketForAdmin(
        request.params.ticketId,
      );
      response.status(200).json({ success: true, data: { ticket } });
    }),
  );

  router.patch(
    "/:ticketId",
    asyncRoute(async (request, response) => {
      const ticket = await supportService.updateTicketForAdmin(
        authContext(request).userId,
        request.params.ticketId,
        request.body ?? {},
      );
      response.status(200).json({ success: true, data: { ticket } });
    }),
  );

  router.post(
    "/:ticketId/messages",
    asyncRoute(async (request, response) => {
      const ticket = await supportService.addAdminMessage(
        authContext(request).userId,
        request.params.ticketId,
        request.body ?? {},
      );
      response.status(201).json({ success: true, data: { ticket } });
    }),
  );

  return router;
}
