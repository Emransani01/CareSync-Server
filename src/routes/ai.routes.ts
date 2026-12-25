import { Router, type Request } from "express";

import type { AuthService } from "../auth/authService.js";
import type { AIConversationService } from "../ai/aiConversationService.js";
import type { AuthConfig } from "../config/auth.js";
import { createAuthenticateMiddleware } from "../middleware/authenticate.js";
import { requireRole } from "../middleware/authorize.js";
import { AppError } from "../utils/appError.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export interface AIConversationsRouterDependencies {
  authService: AuthService;
  config: AuthConfig;
  aiService: AIConversationService;
}

function authContext(request: Request) {
  if (!request.auth) {
    throw new AppError(401, "AUTH_REQUIRED", "Authentication is required.");
  }
  return request.auth;
}

/**
 * Patient-owned AI conversations at `/api/v1/ai/conversations`.
 * Conversations are private; missing and non-owned ids both return 404.
 */
export function createAIConversationsRouter(
  dependencies: AIConversationsRouterDependencies,
): Router {
  const { authService, config, aiService } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });
  router.use(authenticate, requireRole("patient"));

  router.post(
    "/",
    asyncRoute(async (request, response) => {
      const conversation = await aiService.createConversation(
        authContext(request).userId,
        request.body ?? {},
      );
      response.status(201).json({ success: true, data: { conversation } });
    }),
  );

  router.get(
    "/",
    asyncRoute(async (request, response) => {
      const result = await aiService.listMyConversations(
        authContext(request).userId,
        request.query,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/:conversationId",
    asyncRoute(async (request, response) => {
      const conversation = await aiService.getMyConversation(
        authContext(request).userId,
        request.params.conversationId,
      );
      response.status(200).json({ success: true, data: { conversation } });
    }),
  );

  router.post(
    "/:conversationId/messages",
    asyncRoute(async (request, response) => {
      const conversation = await aiService.sendMessage(
        authContext(request).userId,
        request.params.conversationId,
        request.body ?? {},
      );
      response.status(201).json({ success: true, data: { conversation } });
    }),
  );

  router.delete(
    "/:conversationId",
    asyncRoute(async (request, response) => {
      const result = await aiService.deleteMyConversation(
        authContext(request).userId,
        request.params.conversationId,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  return router;
}
