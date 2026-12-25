import express, { Router, type Request } from "express";

import type { AuthService } from "../auth/authService.js";
import type { AuthConfig } from "../config/auth.js";
import { createAuthenticateMiddleware } from "../middleware/authenticate.js";
import { requireRole } from "../middleware/authorize.js";
import type { PaymentService } from "../payments/paymentService.js";
import { AppError } from "../utils/appError.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export interface PaymentsRouterDependencies {
  authService: AuthService;
  config: AuthConfig;
  paymentService: PaymentService;
}

function authContext(request: Request) {
  if (!request.auth) {
    throw new AppError(401, "AUTH_REQUIRED", "Authentication is required.");
  }
  return request.auth;
}

function withIdempotencyHeader(request: Request): unknown {
  const headerKey = request.header("idempotency-key");
  if (!headerKey) {
    return request.body;
  }
  if (
    typeof request.body === "object" &&
    request.body !== null &&
    !Array.isArray(request.body)
  ) {
    return {
      ...(request.body as Record<string, unknown>),
      idempotencyKey: headerKey,
    };
  }
  return request.body;
}

/**
 * Patient payment endpoints mounted at `/api/v1/payments`.
 */
export function createPaymentsRouter(
  dependencies: PaymentsRouterDependencies,
): Router {
  const { authService, config, paymentService } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });

  router.use(authenticate, requireRole("patient"));

  router.post(
    "/initiate",
    asyncRoute(async (request, response) => {
      const result = await paymentService.initiatePayment(
        authContext(request).userId,
        withIdempotencyHeader(request),
      );
      response.status(result.checkout ? 201 : 200).json({
        success: true,
        data: result,
      });
    }),
  );

  router.get(
    "/me",
    asyncRoute(async (request, response) => {
      const result = await paymentService.listPatientPayments(
        authContext(request).userId,
        request.query,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/appointments/:appointmentId",
    asyncRoute(async (request, response) => {
      const payments = await paymentService.listPaymentsForAppointment(
        authContext(request).userId,
        "patient",
        String(request.params.appointmentId),
      );
      response.status(200).json({ success: true, data: { items: payments } });
    }),
  );

  router.get(
    "/:paymentId",
    asyncRoute(async (request, response) => {
      const payment = await paymentService.getPaymentForActor(
        authContext(request).userId,
        "patient",
        String(request.params.paymentId),
      );
      response.status(200).json({ success: true, data: { payment } });
    }),
  );

  return router;
}

/**
 * Provider-facing Stripe webhook endpoint mounted at
 * `/api/v1/payments/stripe/webhook` BEFORE the JSON body parser so Stripe
 * signature verification runs against the exact raw request bytes.
 */
export function createStripeWebhookRouter(
  dependencies: Pick<PaymentsRouterDependencies, "paymentService">,
): Router {
  const router = Router();

  router.post(
    "/",
    express.raw({ type: "application/json", limit: "1mb" }),
    asyncRoute(async (request, response) => {
      const signature = request.header("stripe-signature") ?? "";
      const rawBody = Buffer.isBuffer(request.body)
        ? request.body
        : Buffer.alloc(0);
      const result = await dependencies.paymentService.handleStripeWebhook(
        rawBody,
        signature,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  return router;
}
