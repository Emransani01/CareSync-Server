import { Router, type Request } from "express";

import type { AuthService } from "../auth/authService.js";
import type { AuthConfig } from "../config/auth.js";
import type { FavoriteService } from "../favorites/favoriteService.js";
import { createAuthenticateMiddleware } from "../middleware/authenticate.js";
import { requireRole } from "../middleware/authorize.js";
import { AppError } from "../utils/appError.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export interface FavoritesRouterDependencies {
  authService: AuthService;
  config: AuthConfig;
  favoriteService: FavoriteService;
}

function authContext(request: Request) {
  if (!request.auth) {
    throw new AppError(401, "AUTH_REQUIRED", "Authentication is required.");
  }
  return request.auth;
}

export function createFavoritesRouter(
  dependencies: FavoritesRouterDependencies,
): Router {
  const { authService, config, favoriteService } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });
  router.use(authenticate, requireRole("patient"));

  router.post(
    "/",
    asyncRoute(async (request, response) => {
      const favorite = await favoriteService.addFavorite(
        authContext(request).userId,
        request.body ?? {},
      );
      response.status(201).json({ success: true, data: { favorite } });
    }),
  );

  router.get(
    "/",
    asyncRoute(async (request, response) => {
      const result = await favoriteService.listFavorites(
        authContext(request).userId,
        request.query,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.delete(
    "/:targetType/:targetId",
    asyncRoute(async (request, response) => {
      const result = await favoriteService.removeFavorite(
        authContext(request).userId,
        request.params,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  return router;
}
