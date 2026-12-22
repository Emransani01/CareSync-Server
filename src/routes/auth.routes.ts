import { Router, type Request, type RequestHandler, type Response } from "express";

import type { GoogleOAuthService } from "../auth/googleOAuth.js";
import type { AuthService, IssuedAuthResult } from "../auth/authService.js";
import {
  clearAuthCookies,
  clearOAuthStateCookie,
  generateCsrfToken,
  setAuthCookies,
  setOAuthStateCookie,
} from "../auth/cookies.js";
import type { AuthConfig } from "../config/auth.js";
import { AppError } from "../utils/appError.js";
import { createAuthenticateMiddleware } from "../middleware/authenticate.js";
import {
  createCsrfGuard,
  createTrustedOriginGuard,
  extractRequestCookie,
} from "../middleware/csrf.js";
import { validateBody } from "../middleware/validate.js";
import {
  loginSchema,
  operatorRegistrationSchema,
  patientRegistrationSchema,
} from "../validation/auth.schemas.js";

export interface AuthRouterDependencies {
  authService: AuthService;
  googleOAuthService: GoogleOAuthService;
  config: AuthConfig;
  rateLimiter: RequestHandler;
}

function asyncRoute(
  handler: (request: Request, response: Response) => Promise<void>,
): RequestHandler {
  return (request, response, next) => {
    void handler(request, response).catch(next);
  };
}

function queryString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function sendAuthResult(
  response: Response,
  statusCode: number,
  result: IssuedAuthResult,
  config: AuthConfig,
): void {
  setAuthCookies(
    response,
    {
      refreshToken: result.refreshToken,
      csrfToken: generateCsrfToken(),
    },
    config,
  );

  // Refresh tokens are intentionally excluded from the JSON body and are
  // delivered only through the HttpOnly cookie.
  response.status(statusCode).json({
    success: true,
    data: {
      user: result.user,
      accessToken: result.accessToken,
      tokenType: result.tokenType,
      expiresIn: result.expiresIn,
    },
  });
}

export function createAuthRouter(
  dependencies: AuthRouterDependencies,
): Router {
  const {
    authService,
    googleOAuthService,
    config,
    rateLimiter,
  } = dependencies;

  const router = Router();
  // Auth responses carry access tokens or set session cookies; never cache.
  router.use((_request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    next();
  });
  const authenticate = createAuthenticateMiddleware({
    authService,
    config,
  });
  const trustedOrigin = createTrustedOriginGuard(config);
  const csrfGuard = createCsrfGuard(config);

  router.post(
    "/register/patient",
    rateLimiter,
    validateBody(patientRegistrationSchema),
    asyncRoute(async (request, response) => {
      const result = await authService.registerPatient(request.body);
      sendAuthResult(response, 201, result, config);
    }),
  );

  router.post(
    "/register/operator",
    rateLimiter,
    validateBody(operatorRegistrationSchema),
    asyncRoute(async (request, response) => {
      const result = await authService.registerOperator(request.body);
      sendAuthResult(response, 201, result, config);
    }),
  );

  router.post(
    "/login",
    rateLimiter,
    validateBody(loginSchema),
    asyncRoute(async (request, response) => {
      const result = await authService.login(request.body);
      sendAuthResult(response, 200, result, config);
    }),
  );

  router.post(
    "/refresh",
    rateLimiter,
    trustedOrigin,
    csrfGuard,
    asyncRoute(async (request, response) => {
      const refreshToken = extractRequestCookie(
        request,
        config.refreshCookieName,
      );
      if (!refreshToken) {
        throw new AppError(
          401,
          "AUTH_INVALID_REFRESH_TOKEN",
          "Refresh session cookie is missing.",
        );
      }

      const result = await authService.refresh(refreshToken);
      sendAuthResult(response, 200, result, config);
    }),
  );

  router.post(
    "/logout",
    rateLimiter,
    trustedOrigin,
    csrfGuard,
    asyncRoute(async (request, response) => {
      const refreshToken = extractRequestCookie(
        request,
        config.refreshCookieName,
      );
      await authService.logout(refreshToken);
      clearAuthCookies(response, config);
      response.status(204).send();
    }),
  );

  router.get("/me", authenticate, (request, response) => {
    if (!request.auth) {
      throw new AppError(401, "AUTH_REQUIRED", "Authentication is required.");
    }
    response.status(200).json({
      success: true,
      data: {
        user: request.auth.user,
      },
    });
  });

  // Self-service profile update. Ownership is derived exclusively from the
  // authenticated session; the request body cannot address another user.
  router.patch(
    "/me",
    authenticate,
    asyncRoute(async (request, response) => {
      if (!request.auth) {
        throw new AppError(401, "AUTH_REQUIRED", "Authentication is required.");
      }
      const user = await authService.updateProfile(
        request.auth.userId,
        request.body,
      );
      response.status(200).json({ success: true, data: { user } });
    }),
  );

  router.get(
    "/google/start",
    rateLimiter,
    asyncRoute(async (_request, response) => {
      const authorization = googleOAuthService.createLoginRequest();
      setOAuthStateCookie(response, authorization.signedState, config);
      response.redirect(302, authorization.authorizationUrl);
    }),
  );

  router.post(
    "/google/link/start",
    authenticate,
    rateLimiter,
    asyncRoute(async (request, response) => {
      if (!request.auth) {
        throw new AppError(401, "AUTH_REQUIRED", "Authentication is required.");
      }
      const authorization = googleOAuthService.createLinkRequest(
        request.auth.userId,
      );
      setOAuthStateCookie(response, authorization.signedState, config);
      response.status(200).json({
        success: true,
        data: {
          authorizationUrl: authorization.authorizationUrl,
        },
      });
    }),
  );

  router.get(
    "/google/callback",
    rateLimiter,
    asyncRoute(async (request, response) => {
      const error = queryString(request.query.error);
      if (error) {
        clearOAuthStateCookie(response, config);
        if (error === "access_denied") {
          throw new AppError(
            400,
            "AUTH_OAUTH_DENIED",
            "Google sign-in was cancelled.",
          );
        }
        throw new AppError(
          400,
          "AUTH_OAUTH_CALLBACK_INVALID",
          "OAuth callback failed.",
        );
      }

      const code = queryString(request.query.code);
      const state = queryString(request.query.state);
      const signedState = extractRequestCookie(
        request,
        config.oauthStateCookieName,
      );

      const result = await googleOAuthService.handleCallback({
        code,
        state,
        signedState,
      });

      clearOAuthStateCookie(response, config);
      sendAuthResult(response, 200, result.auth, config);
    }),
  );

  return router;
}
