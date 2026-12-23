import { Router, type Request, type RequestHandler } from "express";

import type { AuthService } from "../auth/authService.js";
import type { ClinicalRecordService } from "../clinical/clinicalRecordService.js";
import type { AuthConfig } from "../config/auth.js";
import { createAuthenticateMiddleware } from "../middleware/authenticate.js";
import { requireRole } from "../middleware/authorize.js";
import { AppError } from "../utils/appError.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export interface ClinicalRecordsRouterDependencies {
  authService: AuthService;
  config: AuthConfig;
  clinicalRecordService: ClinicalRecordService;
}

function authContext(request: Request) {
  if (!request.auth) {
    throw new AppError(401, "AUTH_REQUIRED", "Authentication is required.");
  }
  return request.auth;
}

/**
 * Patient clinical records, mounted at `/api/v1/clinical-records`. Patients
 * can only create and read records for their own session user.
 */
export function createPatientClinicalRecordsRouter(
  dependencies: ClinicalRecordsRouterDependencies,
): Router {
  const { authService, config, clinicalRecordService } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });

  router.use(authenticate, requireRole("patient"));

  router.post(
    "/",
    asyncRoute(async (request, response) => {
      const record = await clinicalRecordService.createForPatient(
        authContext(request).userId,
        request.body ?? {},
      );
      response.status(201).json({ success: true, data: { record } });
    }),
  );

  router.get(
    "/",
    asyncRoute(async (request, response) => {
      const result = await clinicalRecordService.listForPatient(
        authContext(request).userId,
        request.query,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/:recordId",
    asyncRoute(async (request, response) => {
      const record = await clinicalRecordService.getForPatient(
        authContext(request).userId,
        request.params.recordId,
      );
      response.status(200).json({ success: true, data: { record } });
    }),
  );

  return router;
}

/**
 * Operator clinical-record access, mounted at `/api/v1/operators/me`.
 * Operators can only reach patients with a non-cancelled appointment
 * relationship; ownership is derived from the session operator id.
 */
export function createOperatorClinicalRecordsRouter(
  dependencies: ClinicalRecordsRouterDependencies & {
    requireVerifiedOperator: RequestHandler;
  },
): Router {
  const {
    authService,
    config,
    clinicalRecordService,
    requireVerifiedOperator,
  } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });

  router.use(authenticate, requireRole("operator"), requireVerifiedOperator);

  router.get(
    "/patients/:patientId/clinical-records",
    asyncRoute(async (request, response) => {
      const result = await clinicalRecordService.listForOperator(
        authContext(request).userId,
        request.params.patientId,
        request.query,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.post(
    "/patients/:patientId/clinical-records",
    asyncRoute(async (request, response) => {
      const record = await clinicalRecordService.createForOperator(
        authContext(request).userId,
        request.params.patientId,
        request.body ?? {},
      );
      response.status(201).json({ success: true, data: { record } });
    }),
  );

  router.get(
    "/clinical-records/:recordId",
    asyncRoute(async (request, response) => {
      const record = await clinicalRecordService.getForOperator(
        authContext(request).userId,
        request.params.recordId,
      );
      response.status(200).json({ success: true, data: { record } });
    }),
  );

  return router;
}
