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

function isAllowedBrowserOrigin(origin: string, config: AuthConfig): boolean {
  try {
    const parsed = new URL(origin);
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.username ||
      parsed.password
    ) {
      return false;
    }
    return config.corsOrigins.includes(parsed.origin);
  } catch {
    return false;
  }
}

function resolveTrustedClientOrigin(
  request: Request,
  config: AuthConfig,
): string | undefined {
  const originHeader = request.header("origin")?.trim();
  if (originHeader && isAllowedBrowserOrigin(originHeader, config)) {
    return new URL(originHeader).origin;
  }

  const referer = request.header("referer")?.trim();
  if (referer) {
    try {
      const refererOrigin = new URL(referer).origin;
      if (isAllowedBrowserOrigin(refererOrigin, config)) {
        return refererOrigin;
      }
    } catch {
      return undefined;
    }
  }

  return undefined;
}

function wantsHtml(request: Request): boolean {
  const accept = request.header("accept") ?? "";
  return accept.includes("text/html");
}

// Scoped COOP relaxation for the popup-completion document only. Global Helmet
// default is same-origin, which severs window.opener for cross-origin
// frontend->API popups (unsafe-none opener). same-origin-allow-popups does NOT
// preserve opener when opener is unsafe-none, so this endpoint uses unsafe-none.
const GOOGLE_CALLBACK_COOP = "unsafe-none";

function sendGoogleCallbackHtml(
  response: Response,
  statusCode: number,
  page: Parameters<typeof renderGoogleCallbackCompletionPage>[0],
): void {
  response.setHeader("Cross-Origin-Opener-Policy", GOOGLE_CALLBACK_COOP);
  response.status(statusCode).type("html").send(
    renderGoogleCallbackCompletionPage(page),
  );
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderGoogleCallbackCompletionPage(input: {
  clientOrigin?: string;
  ok: boolean;
  mode?: "login" | "link";
  message: string;
  code?: string;
}): string {
  const payload = {
    type: "caresync:google-oauth",
    ok: input.ok,
    ...(input.mode ? { mode: input.mode } : {}),
    ...(!input.ok && input.code ? { code: input.code } : {}),
  };
  const targetOrigin = input.clientOrigin
    ? JSON.stringify(input.clientOrigin)
    : "null";
  const payloadJson = JSON.stringify(payload)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
  const title = input.ok ? "Sign-in complete" : "Sign-in not completed";
  const safeMessage = escapeHtml(input.message);

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex,nofollow" />
    <title>${escapeHtml(title)}</title>
  </head>
  <body>
    <p>${safeMessage}</p>
    <script>
      (function () {
        var payload = ${payloadJson};
        var targetOrigin = ${targetOrigin};
        try {
          if (window.opener && targetOrigin) {
            window.opener.postMessage(payload, targetOrigin);
          }
        } catch (e) {}
        try { window.close(); } catch (e) {}
      })();
    </script>
  </body>
</html>`;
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
    asyncRoute(async (request, response) => {
      const clientOrigin = resolveTrustedClientOrigin(request, config);
      const authorization = googleOAuthService.createLoginRequest(clientOrigin);
      setOAuthStateCookie(response, authorization.signedState, config);
      // Scoped COOP relaxation: this endpoint is the popup's first navigation
      // (opened cross-origin by a frontend with default unsafe-none COOP). The
      // global Helmet same-origin COOP would sever window.opener before the
      // callback page can postMessage back.
      response.setHeader("Cross-Origin-Opener-Policy", GOOGLE_CALLBACK_COOP);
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
      const clientOrigin = resolveTrustedClientOrigin(request, config);
      const authorization = googleOAuthService.createLinkRequest(
        request.auth.userId,
        clientOrigin,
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
      const html = wantsHtml(request);
      const error = queryString(request.query.error);
      if (error) {
        clearOAuthStateCookie(response, config);
        const appError =
          error === "access_denied"
            ? new AppError(
                400,
                "AUTH_OAUTH_DENIED",
                "Google sign-in was cancelled.",
              )
            : new AppError(
                400,
                "AUTH_OAUTH_CALLBACK_INVALID",
                "OAuth callback failed.",
              );
        if (html) {
          sendGoogleCallbackHtml(response, appError.statusCode, {
            ok: false,
            message: appError.message,
            code: appError.code,
          });
          return;
        }
        throw appError;
      }

      const code = queryString(request.query.code);
      const state = queryString(request.query.state);
      const signedState = extractRequestCookie(
        request,
        config.oauthStateCookieName,
      );

      let result;
      try {
        result = await googleOAuthService.handleCallback({
          code,
          state,
          signedState,
        });
      } catch (callbackError) {
        clearOAuthStateCookie(response, config);
        if (html) {
          const appError =
            callbackError instanceof AppError ? callbackError : undefined;
          sendGoogleCallbackHtml(response, appError?.statusCode ?? 502, {
            ok: false,
            message:
              appError?.message ??
              "Google sign-in could not be completed. Please try again.",
            code: appError?.code ?? "GOOGLE_OAUTH_FAILED",
          });
          return;
        }
        throw callbackError;
      }

      clearOAuthStateCookie(response, config);

      // Scoped relaxation: only the Google callback sets Lax so the browser
      // accepts these cookies on the cross-site top-level return from Google.
      // Normal auth flows keep Strict SameSite by default.
      setAuthCookies(
        response,
        {
          refreshToken: result.auth.refreshToken,
          csrfToken: generateCsrfToken(),
        },
        config,
        { sameSite: "lax" },
      );

      if (html) {
        sendGoogleCallbackHtml(response, 200, {
          ...(result.clientOrigin ? { clientOrigin: result.clientOrigin } : {}),
          ok: true,
          mode: result.mode,
          message: "Sign-in complete. You can close this window.",
        });
        return;
      }

      // Preserve existing JSON contract for non-HTML clients/tests.
      response.status(200).json({
        success: true,
        data: {
          user: result.auth.user,
          accessToken: result.auth.accessToken,
          tokenType: result.auth.tokenType,
          expiresIn: result.auth.expiresIn,
        },
      });
    }),
  );

  return router;
}
