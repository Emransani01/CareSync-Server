import { Router, type Request } from "express";

import type { AuthConfig } from "../config/auth.js";
import type { AuthService } from "../auth/authService.js";
import type { MedicalDocumentService } from "../documents/medicalDocumentService.js";
import { createAuthenticateMiddleware } from "../middleware/authenticate.js";
import { requireRole } from "../middleware/authorize.js";
import { AppError } from "../utils/appError.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export interface MedicalDocumentsRouterDependencies {
  authService: AuthService;
  config: AuthConfig;
  documentService: MedicalDocumentService;
}

function authContext(request: Request) {
  if (!request.auth) {
    throw new AppError(401, "AUTH_REQUIRED", "Authentication is required.");
  }
  return request.auth;
}

function actorRole(role: "patient" | "operator"): "patient" | "operator" {
  return role;
}

/**
 * Private medical documents. Files are stored only through the private storage
 * abstraction; metadata DTOs never include storage keys or URLs. Patients own
 * their documents. Operators may access only documents explicitly linked to an
 * appointment assigned to them. Administrators have no implicit data access.
 */
export function createMedicalDocumentsRouter(
  dependencies: MedicalDocumentsRouterDependencies,
): Router {
  const { authService, config, documentService } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });
  router.use(authenticate);

  router.post(
    "/",
    requireRole("patient"),
    asyncRoute(async (request, response) => {
      const document = await documentService.uploadDocument(
        authContext(request).userId,
        request.body ?? {},
      );
      response.status(201).json({ success: true, data: { document } });
    }),
  );

  router.get(
    "/",
    requireRole("patient"),
    asyncRoute(async (request, response) => {
      const result = await documentService.listMyDocuments(
        authContext(request).userId,
        request.query,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/:documentId/download",
    requireRole("patient", "operator"),
    asyncRoute(async (request, response) => {
      const auth = authContext(request);
      const file = await documentService.downloadDocumentForActor(
        auth.userId,
        actorRole(auth.role === "operator" ? "operator" : "patient"),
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

  router.get(
    "/:documentId",
    requireRole("patient", "operator"),
    asyncRoute(async (request, response) => {
      const auth = authContext(request);
      const document = await documentService.getDocumentForActor(
        auth.userId,
        actorRole(auth.role === "operator" ? "operator" : "patient"),
        request.params.documentId,
      );
      response.status(200).json({ success: true, data: { document } });
    }),
  );

  router.delete(
    "/:documentId",
    requireRole("patient"),
    asyncRoute(async (request, response) => {
      const document = await documentService.deleteMyDocument(
        authContext(request).userId,
        request.params.documentId,
      );
      response.status(200).json({ success: true, data: { document } });
    }),
  );

  return router;
}
