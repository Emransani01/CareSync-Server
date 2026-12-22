import { describe, expect, it, vi } from "vitest";

import { AuthService } from "../src/auth/authService.js";
import { hashRefreshToken, verifyAccessToken } from "../src/auth/tokens.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";

const PASSWORD = "Synthetic-Password1!";

function createRefreshContext() {
  let current = new Date("2026-03-01T10:00:00.000Z");
  const repository = new InMemoryAuthRepository(() => current);
  const config = makeTestAuthConfig();
  const authService = new AuthService({
    repository,
    config,
    now: () => current,
  });

  return {
    repository,
    config,
    authService,
    now: () => current,
    advance(ms: number) {
      current = new Date(current.getTime() + ms);
    },
  };
}

async function registerPatient(
  authService: AuthService,
  email = "refresh@example.com",
) {
  return authService.registerPatient({
    name: "Synthetic Patient",
    email,
    password: PASSWORD,
  });
}

describe("refresh-token rotation and reuse detection", () => {
  it("rotates refresh tokens, stores only hashes, and links old/new sessions in one family", async () => {
    const { repository, config, authService, now, advance } =
      createRefreshContext();
    const registration = await registerPatient(authService);

    const originalSession = repository.allSessions()[0];
    if (!originalSession) {
      throw new Error("Expected registration to create a session.");
    }
    advance(60_000);

    const rotated = await authService.refresh(registration.refreshToken);

    expect(rotated.user.id).toBe(registration.user.id);
    expect(rotated.refreshToken).not.toBe(registration.refreshToken);
    expect(rotated.refreshExpiresAt.getTime()).toBe(
      now().getTime() + config.refreshTokenTtlSeconds * 1000,
    );
    expect(verifyAccessToken(rotated.accessToken, config)).toEqual({
      userId: registration.user.id,
      role: "patient",
    });

    const sessions = repository.allSessions();
    expect(sessions).toHaveLength(2);
    const oldSession = sessions.find(
      (session) => session.id === originalSession.id,
    );
    const newSession = sessions.find(
      (session) => session.id !== originalSession.id,
    );
    if (!oldSession || !newSession) {
      throw new Error("Expected old and rotated sessions.");
    }

    expect(oldSession.revokedAt?.getTime()).toBe(now().getTime());
    expect(oldSession.replacedBySessionId).toBe(newSession.id);
    expect(newSession.familyId).toBe(originalSession.familyId);
    expect(newSession.expiresAt.getTime()).toBe(rotated.refreshExpiresAt.getTime());
    expect(newSession.tokenHash).toBe(hashRefreshToken(rotated.refreshToken));
    expect(newSession.tokenHash).not.toBe(rotated.refreshToken);
    expect(JSON.stringify(sessions)).not.toContain(
      registration.refreshToken,
    );
    expect(JSON.stringify(sessions)).not.toContain(rotated.refreshToken);

    // The rotated token can itself be rotated again in the same family.
    advance(60_000);
    const secondRotation = await authService.refresh(rotated.refreshToken);
    expect(secondRotation.refreshToken).not.toBe(rotated.refreshToken);
    const finalSessions = repository.allSessions();
    expect(finalSessions).toHaveLength(3);
    expect(
      new Set(finalSessions.map((session) => session.familyId)),
    ).toEqual(new Set([originalSession.familyId]));
  });

  it("revokes the entire session family when an already-rotated token is replayed", async () => {
    const { repository, authService } = createRefreshContext();
    const registration = await registerPatient(authService);
    const rotated = await authService.refresh(registration.refreshToken);

    await expect(
      authService.refresh(registration.refreshToken),
    ).rejects.toMatchObject({
      statusCode: 401,
      code: "AUTH_REFRESH_REUSED",
    });

    const sessionsAfterReuse = repository.allSessions();
    expect(sessionsAfterReuse).toHaveLength(2);
    expect(
      sessionsAfterReuse.every((session) => session.revokedAt !== undefined),
    ).toBe(true);

    // The rotated descendant is revoked too and cannot be exchanged.
    await expect(
      authService.refresh(rotated.refreshToken),
    ).rejects.toMatchObject({
      statusCode: 401,
      code: "AUTH_REFRESH_REUSED",
    });
    expect(repository.allSessions()).toHaveLength(2);

    // A fresh login creates a new family and still works.
    const freshLogin = await authService.login({
      email: registration.user.email,
      password: PASSWORD,
    });
    const freshSession = repository
      .allSessions()
      .find(
        (session) => session.tokenHash === hashRefreshToken(freshLogin.refreshToken),
      );
    expect(freshSession).toBeDefined();
    expect(freshSession?.familyId).not.toBe(sessionsAfterReuse[0]?.familyId);
    const exchanged = await authService.refresh(freshLogin.refreshToken);
    expect(exchanged.user.id).toBe(registration.user.id);
  });

  it("rejects unknown, missing, and expired refresh tokens and revokes expired sessions", async () => {
    const { repository, config, authService, advance } =
      createRefreshContext();

    await expect(
      authService.refresh("unknown-refresh-token-value"),
    ).rejects.toMatchObject({
      statusCode: 401,
      code: "AUTH_INVALID_REFRESH_TOKEN",
    });

    const registration = await registerPatient(authService);
    advance(config.refreshTokenTtlSeconds * 1000 + 1);

    await expect(
      authService.refresh(registration.refreshToken),
    ).rejects.toMatchObject({
      statusCode: 401,
      code: "AUTH_INVALID_REFRESH_TOKEN",
    });

    const sessions = repository.allSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.revokedAt).toBeDefined();
  });

  it("fails closed and revokes the family when rotation loses a compare-and-set race", async () => {
    const { repository, authService } = createRefreshContext();
    const registration = await registerPatient(authService);
    const rotateSpy = vi
      .spyOn(repository, "rotateRefreshSession")
      .mockResolvedValueOnce(false);

    await expect(
      authService.refresh(registration.refreshToken),
    ).rejects.toMatchObject({
      statusCode: 401,
      code: "AUTH_REFRESH_REUSED",
    });
    rotateSpy.mockRestore();

    const sessions = repository.allSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.revokedAt).toBeDefined();
  });

  it("blocks refresh and revokes the family for suspended accounts", async () => {
    const { repository, authService } = createRefreshContext();
    const registration = await registerPatient(authService);
    repository.setUserStatus(registration.user.id, "suspended");

    await expect(
      authService.refresh(registration.refreshToken),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: "AUTH_ACCOUNT_SUSPENDED",
    });

    expect(
      repository
        .allSessions()
        .every((session) => session.revokedAt !== undefined),
    ).toBe(true);
  });

  it("blocks refresh when the session's user no longer exists", async () => {
    const { repository, authService } = createRefreshContext();
    const registration = await registerPatient(authService);
    await repository.deleteUserById(registration.user.id);

    await expect(
      authService.refresh(registration.refreshToken),
    ).rejects.toMatchObject({
      statusCode: 401,
      code: "AUTH_INVALID_REFRESH_TOKEN",
    });
    expect(repository.allSessions()[0]?.revokedAt).toBeDefined();
  });

  it("issues refreshed access tokens with the current database role", async () => {
    const { repository, config, authService } = createRefreshContext();
    const registration = await registerPatient(authService);
    repository.setUserRole(registration.user.id, "operator");

    const refreshed = await authService.refresh(registration.refreshToken);

    expect(refreshed.user.role).toBe("operator");
    expect(verifyAccessToken(refreshed.accessToken, config)).toEqual({
      userId: registration.user.id,
      role: "operator",
    });
  });
});

describe("logout and session-family isolation", () => {
  it("revokes only the current session on logout and leaves other device families usable", async () => {
    const { repository, authService } = createRefreshContext();
    const firstSession = await registerPatient(authService);
    const secondSession = await authService.login({
      email: "refresh@example.com",
      password: PASSWORD,
    });

    const initialSessions = repository.allSessions();
    expect(initialSessions).toHaveLength(2);
    expect(initialSessions[0]?.familyId).not.toBe(
      initialSessions[1]?.familyId,
    );

    await authService.logout(firstSession.refreshToken);
    await authService.logout(firstSession.refreshToken);
    await authService.logout(undefined);

    const loggedOutHash = hashRefreshToken(firstSession.refreshToken);
    const otherHash = hashRefreshToken(secondSession.refreshToken);
    expect(
      repository
        .allSessions()
        .find((session) => session.tokenHash === loggedOutHash)?.revokedAt,
    ).toBeDefined();
    expect(
      repository
        .allSessions()
        .find((session) => session.tokenHash === otherHash)?.revokedAt,
    ).toBeUndefined();

    await expect(
      authService.refresh(firstSession.refreshToken),
    ).rejects.toMatchObject({
      statusCode: 401,
      code: "AUTH_REFRESH_REUSED",
    });

    // Reuse in the logged-out family must not revoke a different device family.
    expect(
      repository
        .allSessions()
        .find((session) => session.tokenHash === otherHash)?.revokedAt,
    ).toBeUndefined();

    const otherFamily = repository.allSessions().find(
      (session) => session.tokenHash === otherHash,
    )?.familyId;
    const otherDeviceResult = await authService.refresh(
      secondSession.refreshToken,
    );
    expect(otherDeviceResult.user.id).toBe(secondSession.user.id);
    expect(otherDeviceResult.refreshToken).not.toBe(
      secondSession.refreshToken,
    );

    const newOtherHash = hashRefreshToken(otherDeviceResult.refreshToken);
    const rotatedOtherSession = repository
      .allSessions()
      .find((session) => session.tokenHash === newOtherHash);
    expect(rotatedOtherSession?.familyId).toBe(otherFamily);
    expect(rotatedOtherSession?.revokedAt).toBeUndefined();
    expect(
      repository
        .allSessions()
        .find((session) => session.tokenHash === otherHash)?.revokedAt,
    ).toBeDefined();
  });
});
