import { Router, type Request } from "express";

import type { AuthService } from "../auth/authService.js";
import type { AuthConfig } from "../config/auth.js";
import { DoctorDirectoryImportService } from "../doctorDirectoryImport/doctorDirectoryImport.js";
import { createAuthenticateMiddleware } from "../middleware/authenticate.js";
import { requireRole } from "../middleware/authorize.js";
import { AppError } from "../utils/appError.js";
import { asyncRoute } from "../utils/asyncRoute.js";

interface AdminDoctorDirectoryImportDependencies {
  authService: AuthService;
  config: AuthConfig;
  service: DoctorDirectoryImportService;
}

export function createAdminDoctorDirectoryImportRouter(
  dependencies: AdminDoctorDirectoryImportDependencies,
): Router {
  const router = Router();
  router.use(createAuthenticateMiddleware(dependencies), requireRole("admin"));

  const actorId = (request: Request): string => {
    if (!request.auth || request.auth.role !== "admin") {
      throw new AppError(
        403,
        "AUTH_FORBIDDEN",
        "Admin access is required.",
      );
    }
    return request.auth.userId;
  };

  router.post(
    "/preview",
    asyncRoute(async (request, response) => {
      if (typeof request.body?.csv !== "string") {
        throw new AppError(
          400,
          "CSV_REQUIRED",
          "Provide CSV text in the csv field.",
        );
      }
      const result = await dependencies.service.preview(
        request.body.csv,
        actorId(request),
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.post(
    "/:importId/confirm",
    asyncRoute(async (request, response) => {
      const importId = request.params.importId;
      if (typeof importId !== "string") {
        throw new AppError(400, "IMPORT_ID_INVALID", "Import id is invalid.");
      }
      const result = await dependencies.service.confirm(
        importId,
        actorId(request),
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/history",
    asyncRoute(async (request, response) => {
      const history = await dependencies.service.history(actorId(request));
      response.status(200).json({ success: true, data: { history } });
    }),
  );

  router.get(
    "/candidates",
    asyncRoute(async (request, response) => {
      const rawStatus = request.query.status;
      const status = rawStatus === undefined ? "pending" : rawStatus;
      if (
        status !== "pending" &&
        status !== "approved" &&
        status !== "rejected"
      ) {
        throw new AppError(
          400,
          "CANDIDATE_STATUS_INVALID",
          "Candidate status filter is invalid.",
        );
      }
      const candidates = await dependencies.service.listCandidates(status);
      response.status(200).json({ success: true, data: { candidates } });
    }),
  );

  router.get(
    "/candidates/:candidateId",
    asyncRoute(async (request, response) => {
      const candidate = await dependencies.service.getCandidate(
        request.params.candidateId as string,
      );
      response.status(200).json({ success: true, data: { candidate } });
    }),
  );

  router.patch(
    "/candidates/:candidateId/decision",
    asyncRoute(async (request, response) => {
      const { decision, reason } = request.body ?? {};
      if (decision !== "approved" && decision !== "rejected") {
        throw new AppError(
          400,
          "CANDIDATE_DECISION_INVALID",
          "Decision must be approved or rejected.",
        );
      }
      if (
        typeof reason !== "string" ||
        reason.trim().length < 3 ||
        reason.trim().length > 500
      ) {
        throw new AppError(
          400,
          "CANDIDATE_REASON_INVALID",
          "A decision reason of 3 to 500 characters is required.",
        );
      }
      const candidate = await dependencies.service.decideCandidate(
        request.params.candidateId as string,
        actorId(request),
        decision,
        reason.trim(),
      );
      response.status(200).json({ success: true, data: { candidate } });
    }),
  );

  return router;
}
