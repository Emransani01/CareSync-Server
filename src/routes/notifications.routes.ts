import { Router, type Request } from "express";

import type { AuthService } from "../auth/authService.js";
import type { AuthConfig } from "../config/auth.js";
import { createAuthenticateMiddleware } from "../middleware/authenticate.js";
import type { NotificationService } from "../notifications/notificationService.js";
import { AppError } from "../utils/appError.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export interface NotificationsRouterDependencies {
  authService: AuthService;
  config: AuthConfig;
  notificationService: NotificationService;
}

function authContext(request: Request) {
  if (!request.auth) {
    throw new AppError(401, "AUTH_REQUIRED", "Authentication is required.");
  }
  return request.auth;
}

/**
 * In-app notification polling endpoints at `/api/v1/notifications`.
 * All roles are scoped to their own notifications.
 */
export function createNotificationsRouter(
  dependencies: NotificationsRouterDependencies,
): Router {
  const { authService, config, notificationService } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });
  router.use(authenticate);

  router.get(
    "/",
    asyncRoute(async (request, response) => {
      const result = await notificationService.listMyNotifications(
        authContext(request).userId,
        request.query,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/unread-count",
    asyncRoute(async (request, response) => {
      const result = await notificationService.getUnreadCount(
        authContext(request).userId,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.post(
    "/read-all",
    asyncRoute(async (request, response) => {
      const result = await notificationService.markAllMyNotificationsRead(
        authContext(request).userId,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/:notificationId",
    asyncRoute(async (request, response) => {
      const notification = await notificationService.getMyNotification(
        authContext(request).userId,
        request.params.notificationId,
      );
      response.status(200).json({ success: true, data: { notification } });
    }),
  );

  router.patch(
    "/:notificationId/read",
    asyncRoute(async (request, response) => {
      const notification = await notificationService.markMyNotificationRead(
        authContext(request).userId,
        request.params.notificationId,
      );
      response.status(200).json({ success: true, data: { notification } });
    }),
  );

  return router;
}
