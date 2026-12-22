import { randomBytes } from "node:crypto";

import { loadAuthConfig, type AuthConfig } from "../../src/config/auth.js";
import type {
  GoogleCodeExchangeInput,
  GoogleOAuthProfile,
  GoogleOAuthProvider,
} from "../../src/auth/googleOAuth.js";

export const TEST_CORS_ORIGIN = "http://localhost:3000";

export interface TestAuthConfigOptions {
  nodeEnv?: "development" | "test" | "production";
  corsOrigins?: string;
  google?: boolean;
  jwtAccessSecret?: string;
  cookieSecret?: string;
}

export function makeTestAuthConfig(
  options: TestAuthConfigOptions = {},
): AuthConfig {
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: options.nodeEnv ?? "test",
    JWT_ACCESS_SECRET:
      options.jwtAccessSecret ?? randomBytes(48).toString("base64url"),
    AUTH_COOKIE_SECRET:
      options.cookieSecret ?? randomBytes(48).toString("base64url"),
    CORS_ORIGINS: options.corsOrigins ?? TEST_CORS_ORIGIN,
  };

  if (options.google !== false) {
    env.GOOGLE_OAUTH_CLIENT_ID = "synthetic-test-client-id";
    env.GOOGLE_OAUTH_CLIENT_SECRET = "synthetic-test-client-secret";
    env.GOOGLE_OAUTH_REDIRECT_URI =
      "http://localhost:5000/api/v1/auth/google/callback";
  }

  return loadAuthConfig(env);
}

export class MockGoogleOAuthProvider implements GoogleOAuthProvider {
  public readonly calls: GoogleCodeExchangeInput[] = [];
  private response: GoogleOAuthProfile | Error;

  constructor(response: GoogleOAuthProfile | Error) {
    this.response = response;
  }

  setResponse(response: GoogleOAuthProfile | Error): void {
    this.response = response;
  }

  async exchangeCode(
    input: GoogleCodeExchangeInput,
  ): Promise<GoogleOAuthProfile> {
    this.calls.push({ ...input });
    if (this.response instanceof Error) {
      throw this.response;
    }
    return { ...this.response };
  }
}

export function parseSetCookies(response: Response): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const header of response.headers.getSetCookie()) {
    const firstPart = header.split(";")[0];
    if (!firstPart) {
      continue;
    }
    const separatorIndex = firstPart.indexOf("=");
    if (separatorIndex <= 0) {
      continue;
    }
    const name = firstPart.slice(0, separatorIndex).trim();
    const value = firstPart.slice(separatorIndex + 1).trim();
    cookies[name] = value;
  }
  return cookies;
}

export function parseSetCookieHeaders(response: Response): string[] {
  return response.headers.getSetCookie();
}

export function buildCookieHeader(
  cookies: Readonly<Record<string, string>>,
): string {
  return Object.entries(cookies)
    .filter(([, value]) => value.length > 0)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}
