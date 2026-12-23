import { Router, type Request } from "express";

import type { AuthService } from "../auth/authService.js";
import type { AuthConfig } from "../config/auth.js";
import { createAuthenticateMiddleware } from "../middleware/authenticate.js";
import { requireRole } from "../middleware/authorize.js";
import type {
  VerificationDocumentAdminActor,
  VerificationDocumentService,
} from "../verification/verificationDocumentService.js";
import { AppError } from "../utils/appError.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export interface VerificationDocumentsRouterDependencies {
  authService: AuthService;
  config: AuthConfig;
  documentService: VerificationDocumentService;
}

function authContext(request: Request) {
  if (!request.auth) {
    throw new AppError(401, "AUTH_REQUIRED", "Authentication is required.");
  }
  return request.auth;
}

function adminActor(request: Request): VerificationDocumentAdminActor {
  return { actorId: authContext(request).userId, actorRole: "admin" };
}

/**
 * Operator-owned private verification documents, mounted at
 * `/api/v1/operators/me/verification-documents`. Operators can only act on
 * documents they own; ownership comes from the session, never the body.
 */
export function createOperatorVerificationDocumentsRouter(
  dependencies: VerificationDocumentsRouterDependencies,
): Router {
  const { authService, config, documentService } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });

  router.use(authenticate, requireRole("operator"));

  router.post(
    "/",
    asyncRoute(async (request, response) => {
      const document = await documentService.uploadOwnDocument(
        authContext(request).userId,
        request.body ?? {},
      );
      response.status(201).json({ success: true, data: { document } });
    }),
  );

  router.get(
    "/",
    asyncRoute(async (request, response) => {
      const result = await documentService.listOwnDocuments(
        authContext(request).userId,
        request.query,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/:documentId",
    asyncRoute(async (request, response) => {
      const document = await documentService.getOwnDocument(
        authContext(request).userId,
        request.params.documentId,
      );
      response.status(200).json({ success: true, data: { document } });
    }),
  );

  router.delete(
    "/:documentId",
    asyncRoute(async (request, response) => {
      const document = await documentService.deleteOwnDocument(
        authContext(request).userId,
        request.params.documentId,
      );
      response.status(200).json({ success: true, data: { document } });
    }),
  );

  return router;
}

/**
 * Admin-only verification-document inspection, mounted at `/api/v1/admin`.
 * Every metadata view and download is audited; bytes are served only through
 * the private storage abstraction with no public URLs.
 */
export function createAdminVerificationDocumentsRouter(
  dependencies: VerificationDocumentsRouterDependencies,
): Router {
  const { authService, config, documentService } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });

  router.use(authenticate, requireRole("admin"));

  router.get(
    "/operators/:operatorId/verification-documents",
    asyncRoute(async (request, response) => {
      const result = await documentService.listOperatorDocuments(
        adminActor(request),
        request.params.operatorId,
        request.query,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/verification-documents/:documentId",
    asyncRoute(async (request, response) => {
      const document = await documentService.inspectDocument(
        adminActor(request),
        request.params.documentId,
      );
      response.status(200).json({ success: true, data: { document } });
    }),
  );

  router.get(
    "/verification-documents/:documentId/download",
    asyncRoute(async (request, response) => {
      const file = await documentService.downloadDocument(
        adminActor(request),
        request.params.documentId,
      );
      response.setHeader("Content-Type", file.mimeType);
      const asciiFileName = file.fileName
        .replace(/[^\x20-\x7e]/g, "_")
        .replace(/["\\]/g, "_");
      response.setHeader(
        "Content-Disposition",
        `attachment; filename="${asciiFileName}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
      );
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("X-Content-Type-Options", "nosniff");
      response.status(200).send(file.bytes);
    }),
  );

  return router;
}
