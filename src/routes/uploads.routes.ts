import { Router, type Request } from "express";

import type { AuthService } from "../auth/authService.js";
import type { AuthConfig } from "../config/auth.js";
import { createAuthenticateMiddleware } from "../middleware/authenticate.js";
import type { ImageUploadService } from "../uploads/imageUploadService.js";
import { AppError } from "../utils/appError.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export interface UploadsRouterDependencies {
  authService: AuthService;
  config: AuthConfig;
  imageUploadService: ImageUploadService;
}

function authContext(request: Request) {
  if (!request.auth) {
    throw new AppError(401, "AUTH_REQUIRED", "Authentication is required.");
  }
  return request.auth;
}

/**
 * Authenticated image-upload endpoints. Uploads are performed server-side with
 * a server-only provider key; responses contain only the resulting public URL.
 */
export function createUploadsRouter(
  dependencies: UploadsRouterDependencies,
): Router {
  const { authService, config, imageUploadService } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });

  router.use(authenticate);

  router.post(
    "/profile-image",
    asyncRoute(async (request, response) => {
      const result = await imageUploadService.uploadProfileImage(
        authContext(request).userId,
        request.body ?? {},
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  return router;
}
