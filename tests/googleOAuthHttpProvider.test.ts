import { describe, expect, it } from "vitest";

import { GoogleOAuthHttpProvider } from "../src/auth/googleOAuth.js";
import type { AuthConfig } from "../src/config/auth.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";

const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const USERINFO_ENDPOINT = "https://openidconnect.googleapis.com/v1/userinfo";
const CODE = "SENTINEL-AUTH-CODE";
const VERIFIER = "SENTINEL-CODE-VERIFIER";

interface FetchCall {
  url: string;
  init?: RequestInit;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function providerWith(
  responses: Array<Response | Error>,
  calls: FetchCall[] = [],
  config: AuthConfig = makeTestAuthConfig(),
): GoogleOAuthHttpProvider {
  const fetchImpl = (async (
    url: string | URL | Request,
    init?: RequestInit,
  ) => {
    calls.push({ url: String(url), ...(init ? { init } : {}) });
    const response = responses.shift();
    if (!response) {
      throw new Error("Unexpected extra fetch call");
    }
    if (response instanceof Error) {
      throw response;
    }
    return response;
  }) as typeof fetch;
  return new GoogleOAuthHttpProvider({ getConfig: () => config, fetchImpl });
}

const exchangeInput = {
  code: CODE,
  codeVerifier: VERIFIER,
  redirectUri: "http://localhost:5000/api/v1/auth/google/callback",
};

describe("GoogleOAuthHttpProvider", () => {
  it("exchanges the code with PKCE and maps the userinfo profile", async () => {
    const calls: FetchCall[] = [];
    const provider = providerWith(
      [
        jsonResponse({ access_token: "SENTINEL-ACCESS-TOKEN" }),
        jsonResponse({
          sub: "google-sub-1",
          email: "Google.Patient@Example.com",
          email_verified: true,
          name: "Synthetic Google Patient",
          picture: "https://images.example/avatar.png",
        }),
      ],
      calls,
    );

    const profile = await provider.exchangeCode(exchangeInput);

    expect(profile).toEqual({
      googleId: "google-sub-1",
      email: "Google.Patient@Example.com",
      emailVerified: true,
      name: "Synthetic Google Patient",
      avatarUrl: "https://images.example/avatar.png",
    });
    expect(JSON.stringify(profile)).not.toContain("SENTINEL-ACCESS-TOKEN");

    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toBe(TOKEN_ENDPOINT);
    expect(calls[0]?.init?.method).toBe("POST");
    const tokenBody = new URLSearchParams(String(calls[0]?.init?.body));
    expect(tokenBody.get("code")).toBe(CODE);
    expect(tokenBody.get("code_verifier")).toBe(VERIFIER);
    expect(tokenBody.get("client_id")).toBe("synthetic-test-client-id");
    expect(tokenBody.get("client_secret")).toBe(
      "synthetic-test-client-secret",
    );
    expect(tokenBody.get("redirect_uri")).toBe(exchangeInput.redirectUri);
    expect(tokenBody.get("grant_type")).toBe("authorization_code");

    expect(calls[1]?.url).toBe(USERINFO_ENDPOINT);
    const userInfoHeaders = calls[1]?.init?.headers as Record<string, string>;
    expect(userInfoHeaders.authorization).toBe("Bearer SENTINEL-ACCESS-TOKEN");
  });

  it("treats an unverified Google email as unverified and omits absent optional fields", async () => {
    const provider = providerWith([
      jsonResponse({ access_token: "token" }),
      jsonResponse({
        sub: "google-sub-2",
        email: "unverified@example.com",
        email_verified: false,
      }),
    ]);

    const profile = await provider.exchangeCode(exchangeInput);
    expect(profile).toEqual({
      googleId: "google-sub-2",
      email: "unverified@example.com",
      emailVerified: false,
    });
  });

  it("reports availability only when all Google credentials are configured", () => {
    expect(providerWith([]).isAvailable).toBe(true);
    expect(
      providerWith([], [], makeTestAuthConfig({ google: false })).isAvailable,
    ).toBe(false);
  });

  it("fails closed with 503 when Google credentials are missing", async () => {
    const provider = providerWith(
      [],
      [],
      makeTestAuthConfig({ google: false }),
    );
    await expect(provider.exchangeCode(exchangeInput)).rejects.toMatchObject({
      statusCode: 503,
      code: "GOOGLE_OAUTH_NOT_CONFIGURED",
    });
  });

  it("maps token, userinfo, malformed, and network failures to a safe 502", async () => {
    const failingResponses: Array<Array<Response | Error>> = [
      [jsonResponse({ error: `invalid_grant ${CODE}` }, 400)],
      [new Error(`token network failure ${CODE}`)],
      [jsonResponse({ nope: true })],
      [jsonResponse({ access_token: "token" }), jsonResponse({}, 500)],
      [jsonResponse({ access_token: "token" }), jsonResponse({ sub: "x" })],
      [jsonResponse({ access_token: "token" }), new Error("userinfo failure")],
      [
        jsonResponse({ access_token: "token" }),
        new Response("not-json", { status: 200 }),
      ],
    ];

    for (const responses of failingResponses) {
      const error = await providerWith(responses)
        .exchangeCode(exchangeInput)
        .catch((caught: unknown) => caught);
      expect(error).toMatchObject({
        statusCode: 502,
        code: "GOOGLE_OAUTH_FAILED",
        message: "Google sign-in could not be completed.",
      });
      expect((error as Error).message).not.toContain(CODE);
      expect((error as Error).message).not.toContain(VERIFIER);
      expect((error as Error).message).not.toContain(
        "synthetic-test-client-secret",
      );
    }
  });
});
