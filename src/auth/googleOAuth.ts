import { createHash, randomBytes } from "node:crypto";

import { z } from "zod";

import type { AuthConfig } from "../config/auth.js";
import { normalizeEmail } from "../models/User.model.js";
import { AppError } from "../utils/appError.js";
import type {
  AuthRepository,
  AuthUserRecord,
} from "./authRepository.js";
import type { AuthService, IssuedAuthResult } from "./authService.js";
import {
  createSignedOAuthState,
  timingSafeEqualString,
  verifySignedOAuthState,
  type OAuthStateMode,
} from "./cookies.js";

const GOOGLE_AUTHORIZATION_ENDPOINT =
  "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_ENDPOINT =
  "https://openidconnect.googleapis.com/v1/userinfo";
const GOOGLE_HTTP_TIMEOUT_MS = 10_000;

const googleTokenResponseSchema = z.object({
  access_token: z.string().min(1),
});

const googleUserInfoSchema = z.object({
  sub: z.string().min(1),
  email: z.string().min(1),
  email_verified: z.boolean().optional(),
  name: z.string().optional(),
  picture: z.string().optional(),
});

function googleOAuthFailed(): AppError {
  return new AppError(
    502,
    "GOOGLE_OAUTH_FAILED",
    "Google sign-in could not be completed.",
  );
}

function googleOAuthNotConfigured(): AppError {
  return new AppError(
    503,
    "GOOGLE_OAUTH_NOT_CONFIGURED",
    "Google OAuth is not configured for this environment.",
  );
}

export interface GoogleOAuthProfile {
  googleId: string;
  email: string;
  emailVerified: boolean;
  name?: string;
  avatarUrl?: string;
}

export interface GoogleCodeExchangeInput {
  code: string;
  codeVerifier: string;
  redirectUri: string;
}

export interface GoogleOAuthProvider {
  /**
   * Optional explicit availability flag. A provider that reports `false`
   * fails closed before any authorization redirect or code exchange occurs.
   */
  readonly isAvailable?: boolean;
  exchangeCode(input: GoogleCodeExchangeInput): Promise<GoogleOAuthProfile>;
}

export interface GoogleAuthorizationRequest {
  authorizationUrl: string;
  signedState: string;
}

export interface GoogleCallbackInput {
  code: string | undefined;
  state: string | undefined;
  signedState: string | undefined;
  expectedMode?: OAuthStateMode;
}

export interface GoogleCallbackResult {
  mode: OAuthStateMode;
  auth: IssuedAuthResult;
  /** Allowlisted browser origin for popup completion messaging (no redirect). */
  clientOrigin?: string;
}

export interface GoogleOAuthServiceDependencies {
  provider: GoogleOAuthProvider;
  authService: AuthService;
  repository: AuthRepository;
  config: AuthConfig;
  now?: () => Date;
}

/**
 * Default provider boundary. Until Google credentials and external access are
 * explicitly authorized, the server fails closed and never contacts Google.
 */
export function createDisabledGoogleOAuthProvider(): GoogleOAuthProvider {
  return {
    isAvailable: false,
    async exchangeCode() {
      throw new AppError(
        503,
        "GOOGLE_OAUTH_NOT_CONFIGURED",
        "Google OAuth is not configured for this environment.",
      );
    },
  };
}

export interface GoogleOAuthHttpProviderDependencies {
  getConfig: () => AuthConfig;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Real Google OAuth provider implementing the Authorization Code + PKCE
 * exchange against Google's token endpoint, followed by a userinfo lookup.
 *
 * Client credentials stay server-side. Error messages never include the
 * authorization code, code verifier, client secret, access token, or provider
 * response bodies.
 */
export class GoogleOAuthHttpProvider implements GoogleOAuthProvider {
  private readonly getConfig: () => AuthConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(dependencies: GoogleOAuthHttpProviderDependencies) {
    this.getConfig = dependencies.getConfig;
    this.fetchImpl = dependencies.fetchImpl ?? fetch;
    this.timeoutMs = dependencies.timeoutMs ?? GOOGLE_HTTP_TIMEOUT_MS;
  }

  get isAvailable(): boolean {
    const config = this.getConfig();
    return Boolean(
      config.googleClientId &&
        config.googleClientSecret &&
        config.googleRedirectUri,
    );
  }

  async exchangeCode(
    input: GoogleCodeExchangeInput,
  ): Promise<GoogleOAuthProfile> {
    const config = this.getConfig();
    if (!config.googleClientId || !config.googleClientSecret) {
      throw googleOAuthNotConfigured();
    }

    const body = new URLSearchParams({
      code: input.code,
      client_id: config.googleClientId,
      client_secret: config.googleClientSecret,
      redirect_uri: input.redirectUri,
      grant_type: "authorization_code",
      code_verifier: input.codeVerifier,
    });

    let tokenResponse: Response;
    try {
      tokenResponse = await this.fetchImpl(GOOGLE_TOKEN_ENDPOINT, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body: body.toString(),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw googleOAuthFailed();
    }
    if (!tokenResponse.ok) {
      throw googleOAuthFailed();
    }

    let tokens: z.infer<typeof googleTokenResponseSchema>;
    try {
      tokens = googleTokenResponseSchema.parse(await tokenResponse.json());
    } catch {
      throw googleOAuthFailed();
    }

    let userInfoResponse: Response;
    try {
      userInfoResponse = await this.fetchImpl(GOOGLE_USERINFO_ENDPOINT, {
        method: "GET",
        headers: {
          authorization: `Bearer ${tokens.access_token}`,
          accept: "application/json",
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw googleOAuthFailed();
    }
    if (!userInfoResponse.ok) {
      throw googleOAuthFailed();
    }

    let userInfo: z.infer<typeof googleUserInfoSchema>;
    try {
      userInfo = googleUserInfoSchema.parse(await userInfoResponse.json());
    } catch {
      throw googleOAuthFailed();
    }

    return {
      googleId: userInfo.sub,
      email: userInfo.email,
      emailVerified: userInfo.email_verified === true,
      ...(userInfo.name ? { name: userInfo.name } : {}),
      ...(userInfo.picture ? { avatarUrl: userInfo.picture } : {}),
    };
  }
}

function base64UrlSha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("base64url");
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

function stateInvalid(): AppError {
  return new AppError(
    400,
    "AUTH_OAUTH_STATE_INVALID",
    "OAuth state is invalid or expired. Start the sign-in flow again.",
  );
}

export class GoogleOAuthService {
  private readonly provider: GoogleOAuthProvider;
  private readonly authService: AuthService;
  private readonly repository: AuthRepository;
  private readonly config: AuthConfig;
  private readonly now: () => Date;

  constructor(dependencies: GoogleOAuthServiceDependencies) {
    this.provider = dependencies.provider;
    this.authService = dependencies.authService;
    this.repository = dependencies.repository;
    this.config = dependencies.config;
    this.now = dependencies.now ?? (() => new Date());
  }

  private getRequiredGoogleConfig(): {
    clientId: string;
    redirectUri: string;
  } {
    if (
      this.provider.isAvailable === false ||
      !this.config.googleClientId ||
      !this.config.googleRedirectUri
    ) {
      throw new AppError(
        503,
        "GOOGLE_OAUTH_NOT_CONFIGURED",
        "Google OAuth is not configured for this environment.",
      );
    }
    return {
      clientId: this.config.googleClientId,
      redirectUri: this.config.googleRedirectUri,
    };
  }

  private createAuthorizationRequest(
    mode: OAuthStateMode,
    userId?: string,
    clientOrigin?: string,
  ): GoogleAuthorizationRequest {
    const { clientId, redirectUri } =
      this.getRequiredGoogleConfig();

    const now = this.now();
    const state = randomBytes(32).toString("base64url");
    const codeVerifier = randomBytes(32).toString("base64url");
    const codeChallenge = base64UrlSha256(codeVerifier);

    const signedState = createSignedOAuthState(
      {
        state,
        codeVerifier,
        mode,
        ...(userId ? { userId } : {}),
        ...(clientOrigin ? { clientOrigin } : {}),
        issuedAt: now.getTime(),
      },
      this.config.cookieSecret,
    );

    const url = new URL(GOOGLE_AUTHORIZATION_ENDPOINT);
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", "openid email profile");
    url.searchParams.set("state", state);
    url.searchParams.set("code_challenge", codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");

    return {
      authorizationUrl: url.toString(),
      signedState,
    };
  }

  createLoginRequest(clientOrigin?: string): GoogleAuthorizationRequest {
    return this.createAuthorizationRequest("login", undefined, clientOrigin);
  }

  /**
   * Must only be called after Bearer access-token authentication of the user
   * who is linking their Google identity.
   */
  createLinkRequest(
    userId: string,
    clientOrigin?: string,
  ): GoogleAuthorizationRequest {
    return this.createAuthorizationRequest("link", userId, clientOrigin);
  }

  async handleCallback(
    input: GoogleCallbackInput,
  ): Promise<GoogleCallbackResult> {
    if (!input.code || !input.state || !input.signedState) {
      throw new AppError(
        400,
        "AUTH_OAUTH_CALLBACK_INVALID",
        "OAuth callback is missing required parameters.",
      );
    }

    const now = this.now();
    const payload = verifySignedOAuthState(
      input.signedState,
      this.config,
      now.getTime(),
    );

    if (!timingSafeEqualString(payload.state, input.state)) {
      throw stateInvalid();
    }

    if (input.expectedMode && payload.mode !== input.expectedMode) {
      throw stateInvalid();
    }

    const { redirectUri } = this.getRequiredGoogleConfig();

    let profile: GoogleOAuthProfile;
    try {
      profile = await this.provider.exchangeCode({
        code: input.code,
        codeVerifier: payload.codeVerifier,
        redirectUri,
      });
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      throw new AppError(
        502,
        "GOOGLE_OAUTH_FAILED",
        "Google sign-in could not be completed.",
      );
    }

    const googleId = profile.googleId?.trim();
    const email = normalizeEmail(profile.email ?? "");

    if (!googleId || !email) {
      throw new AppError(
        400,
        "AUTH_GOOGLE_PROFILE_INVALID",
        "Google account profile is missing required identity information.",
      );
    }

    if (profile.emailVerified !== true) {
      throw new AppError(
        403,
        "AUTH_GOOGLE_EMAIL_UNVERIFIED",
        "Google account email must be verified before signing in.",
      );
    }

    if (payload.mode === "link") {
      return this.handleLinkCallback(
        payload.userId as string,
        { ...profile, googleId, email },
        now,
        payload.clientOrigin,
      );
    }

    return this.handleLoginCallback(
      { ...profile, googleId, email },
      now,
      payload.clientOrigin,
    );
  }

  private async handleLoginCallback(
    profile: GoogleOAuthProfile & { googleId: string; email: string },
    now: Date,
    clientOrigin?: string,
  ): Promise<GoogleCallbackResult> {
    const linkedUser =
      await this.repository.findUserByGoogleId(profile.googleId);

    if (linkedUser) {
      if (linkedUser.status !== "active") {
        throw new AppError(
          403,
          "AUTH_ACCOUNT_SUSPENDED",
          "This account is suspended.",
        );
      }
      return {
        mode: "login",
        auth: await this.authService.issueSessionForUser(linkedUser),
        ...(clientOrigin ? { clientOrigin } : {}),
      };
    }

    // Never auto-link solely because the verified Google email matches an
    // existing account. The user must sign in and use the authenticated link
    // flow from `/api/v1/auth/google/link/start`.
    const existingByEmail = await this.repository.findUserByEmail(profile.email);
    if (existingByEmail) {
      throw new AppError(
        409,
        "AUTH_ACCOUNT_LINK_REQUIRED",
        "An account with this email already exists. Sign in and link Google from the authenticated account-linking flow.",
      );
    }

    let newUser: AuthUserRecord;
    try {
      newUser = await this.repository.createUser({
        name: profile.name?.trim() || "CareSync User",
        email: profile.email,
        googleId: profile.googleId,
        role: "patient",
        status: "active",
        emailVerified: true,
        emailVerifiedAt: now,
        ...(profile.avatarUrl ? { avatarUrl: profile.avatarUrl } : {}),
      });
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new AppError(
          409,
          "AUTH_ACCOUNT_LINK_REQUIRED",
          "An account with this email or Google identity already exists. Sign in and use the authenticated account-linking flow.",
        );
      }
      throw error;
    }

    return {
      mode: "login",
      auth: await this.authService.issueSessionForUser(newUser),
      ...(clientOrigin ? { clientOrigin } : {}),
    };
  }

  private async handleLinkCallback(
    userId: string,
    profile: GoogleOAuthProfile & { googleId: string; email: string },
    now: Date,
    clientOrigin?: string,
  ): Promise<GoogleCallbackResult> {
    const user = await this.repository.findUserById(userId);
    if (!user || user.status !== "active") {
      throw new AppError(
        403,
        "AUTH_ACCOUNT_LINK_INVALID",
        "Account linking requires an active authenticated account.",
      );
    }

    if (normalizeEmail(user.email) !== profile.email) {
      throw new AppError(
        403,
        "AUTH_GOOGLE_LINK_EMAIL_MISMATCH",
        "Google account email must match the authenticated account email.",
      );
    }

    if (user.googleId) {
      if (user.googleId !== profile.googleId) {
        throw new AppError(
          409,
          "AUTH_GOOGLE_ACCOUNT_ALREADY_LINKED",
          "This account is already linked to a different Google identity.",
        );
      }
      return {
      mode: "link",
      auth: await this.authService.issueSessionForUser(user),
      ...(clientOrigin ? { clientOrigin } : {}),
    };
    }

    let linked: AuthUserRecord | null;
    try {
      linked = await this.repository.linkGoogleAccount(
        user.id,
        profile.googleId,
        now,
      );
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new AppError(
          409,
          "AUTH_GOOGLE_ACCOUNT_ALREADY_LINKED",
          "This account or Google identity is already linked.",
        );
      }
      throw error;
    }

    if (!linked) {
      throw new AppError(
        409,
        "AUTH_GOOGLE_ACCOUNT_ALREADY_LINKED",
        "This account or Google identity is already linked.",
      );
    }

    return {
      mode: "link",
      auth: await this.authService.issueSessionForUser(linked),
      ...(clientOrigin ? { clientOrigin } : {}),
    };
  }
}
