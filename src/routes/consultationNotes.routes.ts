import { Router, type Request, type RequestHandler, type Response } from "express";

import type { AuthService } from "../auth/authService.js";
import type { ConsultationNoteService } from "../clinical/consultationNoteService.js";
import type { AuthConfig } from "../config/auth.js";
import { createAuthenticateMiddleware } from "../middleware/authenticate.js";
import { requireRole } from "../middleware/authorize.js";
import { AppError } from "../utils/appError.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export interface ConsultationNotesRouterDependencies {
  authService: AuthService;
  config: AuthConfig;
  consultationNoteService: ConsultationNoteService;
}

function authContext(request: Request) {
  if (!request.auth) {
    throw new AppError(401, "AUTH_REQUIRED", "Authentication is required.");
  }
  return request.auth;
}

function sendDownload(
  response: Response,
  file: { text: string; fileName: string },
): void {
  const asciiFileName = file.fileName
    .replace(/[^\x20-\x7e]/g, "_")
    .replace(/["\\]/g, "_");
  response.setHeader("Content-Type", "text/plain; charset=utf-8");
  response.setHeader(
    "Content-Disposition",
    `attachment; filename="${asciiFileName}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
  );
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.status(200).send(file.text);
}

/**
 * Patient consultation-note retrieval, mounted at
 * `/api/v1/consultation-notes`. Patients can only access notes recorded for
 * themselves.
 */
export function createPatientConsultationNotesRouter(
  dependencies: ConsultationNotesRouterDependencies,
): Router {
  const { authService, config, consultationNoteService } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });

  router.use(authenticate, requireRole("patient"));

  router.get(
    "/",
    asyncRoute(async (request, response) => {
      const result = await consultationNoteService.listForPatient(
        authContext(request).userId,
        request.query,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/:noteId",
    asyncRoute(async (request, response) => {
      const note = await consultationNoteService.getForPatient(
        authContext(request).userId,
        request.params.noteId,
      );
      response.status(200).json({ success: true, data: { note } });
    }),
  );

  router.get(
    "/:noteId/download",
    asyncRoute(async (request, response) => {
      const file = await consultationNoteService.downloadForPatient(
        authContext(request).userId,
        request.params.noteId,
      );
      sendDownload(response, file);
    }),
  );

  return router;
}

/**
 * Operator consultation-note authoring and retrieval, mounted at
 * `/api/v1/operators/me`. Notes belong to the operator's own appointment.
 */
export function createOperatorConsultationNotesRouter(
  dependencies: ConsultationNotesRouterDependencies & {
    requireVerifiedOperator: RequestHandler;
  },
): Router {
  const {
    authService,
    config,
    consultationNoteService,
    requireVerifiedOperator,
  } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });

  router.use(authenticate, requireRole("operator"), requireVerifiedOperator);

  router.post(
    "/appointments/:appointmentId/consultation-notes",
    asyncRoute(async (request, response) => {
      const note = await consultationNoteService.createForOperator(
        authContext(request).userId,
        request.params.appointmentId,
        request.body ?? {},
      );
      response.status(201).json({ success: true, data: { note } });
    }),
  );

  router.patch(
    "/consultation-notes/:noteId",
    asyncRoute(async (request, response) => {
      const note = await consultationNoteService.updateForOperator(
        authContext(request).userId,
        request.params.noteId,
        request.body ?? {},
      );
      response.status(200).json({ success: true, data: { note } });
    }),
  );

  router.get(
    "/consultation-notes",
    asyncRoute(async (request, response) => {
      const result = await consultationNoteService.listForOperator(
        authContext(request).userId,
        request.query,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/consultation-notes/:noteId",
    asyncRoute(async (request, response) => {
      const note = await consultationNoteService.getForOperator(
        authContext(request).userId,
        request.params.noteId,
      );
      response.status(200).json({ success: true, data: { note } });
    }),
  );

  router.get(
    "/consultation-notes/:noteId/download",
    asyncRoute(async (request, response) => {
      const file = await consultationNoteService.downloadForOperator(
        authContext(request).userId,
        request.params.noteId,
      );
      sendDownload(response, file);
    }),
  );

  return router;
}
