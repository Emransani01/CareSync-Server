import { Types } from "mongoose";
import { describe, expect, it, vi } from "vitest";

import {
  AuthService,
  type PatientRegistrationInput,
} from "../src/auth/authService.js";
import { verifyPassword } from "../src/auth/password.js";
import { hashRefreshToken, verifyAccessToken } from "../src/auth/tokens.js";
import { AppError } from "../src/utils/appError.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";

const PASSWORD = "Synthetic-Password1!";
const WRONG_PASSWORD = "Synthetic-Password2!";

function createServiceContext() {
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

async function captureError(operation: Promise<unknown>): Promise<AppError> {
  try {
    await operation;
  } catch (error) {
    if (error instanceof AppError) {
      return error;
    }
    throw error;
  }
  throw new Error("Expected operation to fail.");
}

describe("AuthService registration", () => {
  it("registers a patient with an Argon2id hash, access token, and hashed refresh session", async () => {
    const { repository, config, authService, now } = createServiceContext();

    const result = await authService.registerPatient({
      name: "  Synthetic Patient  ",
      email: " Synthetic.Patient@Example.com ",
      password: PASSWORD,
    });

    expect(result.user).toMatchObject({
      name: "Synthetic Patient",
      email: "synthetic.patient@example.com",
      role: "patient",
      status: "active",
      emailVerified: false,
    });
    expect(result.user).not.toHaveProperty("passwordHash");
    expect(result.tokenType).toBe("Bearer");
    expect(result.expiresIn).toBe(config.accessTokenTtlSeconds);
    expect(
      verifyAccessToken(result.accessToken, config),
    ).toEqual({
      userId: result.user.id,
      role: "patient",
    });
    expect(result.refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(result.refreshExpiresAt.getTime()).toBe(
      now().getTime() + config.refreshTokenTtlSeconds * 1000,
    );

    const stored = await repository.findUserByEmail(result.user.email, {
      includePasswordHash: true,
    });
    expect(stored?.passwordHash).toBeDefined();
    expect(stored?.passwordHash?.startsWith("$argon2id$")).toBe(true);
    expect(stored?.passwordHash).not.toBe(PASSWORD);
    expect(stored?.passwordHash).not.toContain(PASSWORD);
    expect(await verifyPassword(stored?.passwordHash, PASSWORD)).toBe(true);

    const sessions = repository.allSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.tokenHash).toBe(
      hashRefreshToken(result.refreshToken),
    );
    expect(sessions[0]?.tokenHash).not.toBe(result.refreshToken);
    expect(JSON.stringify(sessions)).not.toContain(result.refreshToken);
    expect(JSON.stringify(result.user)).not.toContain(PASSWORD);
    expect(JSON.stringify(result.user)).not.toContain(
      stored?.passwordHash ?? "missing-hash",
    );
  });

  it("registers an operator user and a pending operator profile", async () => {
    const { repository, authService } = createServiceContext();
    const departmentId = repository.addDepartment({ name: "Cardiology" });
    const clinicIds = [
      new Types.ObjectId().toHexString(),
      new Types.ObjectId().toHexString(),
    ];

    const result = await authService.registerOperator({
      name: "Synthetic Operator",
      email: "operator@example.com",
      password: PASSWORD,
      licenseNumber: "SYNTHETIC-LIC-9001",
      departmentId,
      clinicIds,
      bio: "Synthetic professional bio",
      qualifications: ["MBBS", "FCPS"],
      experienceYears: 12,
    });

    expect(result.user.role).toBe("operator");
    expect(result.user).not.toHaveProperty("passwordHash");
    expect(repository.operatorProfileFor(result.user.id)).toEqual({
      userId: result.user.id,
      licenseNumber: "SYNTHETIC-LIC-9001",
      departmentId,
      clinicIds,
      bio: "Synthetic professional bio",
      qualifications: ["MBBS", "FCPS"],
      experienceYears: 12,
      verificationStatus: "pending",
      verificationSubmittedAt: new Date("2026-03-01T10:00:00.000Z"),
    });
  });

  it("ignores injected role fields at the service boundary and always creates a patient or operator", async () => {
    const { repository, authService } = createServiceContext();

    const patientResult = await authService.registerPatient({
      name: "Synthetic Patient",
      email: "patient-role@example.com",
      password: PASSWORD,
      role: "admin",
    } as unknown as PatientRegistrationInput);

    const operatorDepartmentId = repository.addDepartment({
      name: "Neurology",
    });
    const operatorResult = await authService.registerOperator({
      name: "Synthetic Operator",
      email: "operator-role@example.com",
      password: PASSWORD,
      role: "admin",
      licenseNumber: "SYNTHETIC-LIC-9002",
      departmentId: operatorDepartmentId,
      clinicIds: [],
    } as unknown as Parameters<AuthService["registerOperator"]>[0]);

    expect(patientResult.user.role).toBe("patient");
    expect(operatorResult.user.role).toBe("operator");
    expect(repository.allUsers().map((user) => user.role)).toEqual([
      "patient",
      "operator",
    ]);
  });

  it("prevents duplicate accounts and maps a concurrent duplicate-key race safely", async () => {
    const { repository, authService } = createServiceContext();
    const input = {
      name: "Synthetic Patient",
      email: "duplicate@example.com",
      password: PASSWORD,
    };
    await authService.registerPatient(input);

    await expect(
      authService.registerPatient({
        ...input,
        email: "  DUPLICATE@example.com ",
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "AUTH_EMAIL_ALREADY_REGISTERED",
    });

    const findSpy = vi
      .spyOn(repository, "findUserByEmail")
      .mockResolvedValueOnce(null);
    await expect(authService.registerPatient(input)).rejects.toMatchObject({
      statusCode: 409,
      code: "AUTH_EMAIL_ALREADY_REGISTERED",
    });
    findSpy.mockRestore();

    expect(repository.allUsers()).toHaveLength(1);
    expect(repository.allSessions()).toHaveLength(1);
  });

  it("rolls back the user if operator profile creation fails", async () => {
    const { repository, authService } = createServiceContext();
    repository.failNextOperatorProfileCreation = true;
    const departmentId = repository.addDepartment({ name: "Dermatology" });

    await expect(
      authService.registerOperator({
        name: "Synthetic Operator",
        email: "rollback@example.com",
        password: PASSWORD,
        licenseNumber: "SYNTHETIC-LIC-9003",
        departmentId,
        clinicIds: [],
      }),
    ).rejects.toThrow("Synthetic operator profile failure");

    expect(repository.allUsers()).toHaveLength(0);
    expect(repository.deletedUserIds).toHaveLength(1);
    expect(repository.allSessions()).toHaveLength(0);
  });

  it("rejects operator registration when the department is missing or inactive", async () => {
    const { repository, authService } = createServiceContext();

    await expect(
      authService.registerOperator({
        name: "Synthetic Operator",
        email: "missing-department@example.com",
        password: PASSWORD,
        licenseNumber: "SYNTHETIC-LIC-MISSING",
        departmentId: new Types.ObjectId().toHexString(),
        clinicIds: [],
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      code: "VALIDATION_ERROR",
    });

    const inactiveDepartmentId = repository.addDepartment({
      name: "Inactive Department",
      isActive: false,
    });
    await expect(
      authService.registerOperator({
        name: "Synthetic Operator",
        email: "inactive-department@example.com",
        password: PASSWORD,
        licenseNumber: "SYNTHETIC-LIC-INACTIVE",
        departmentId: inactiveDepartmentId,
        clinicIds: [],
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      code: "VALIDATION_ERROR",
    });

    expect(repository.allUsers()).toHaveLength(0);
    expect(repository.allSessions()).toHaveLength(0);
  });
});

describe("AuthService login and active-account checks", () => {
  it("logs in with normalized email and does not distinguish unknown email from a wrong password", async () => {
    const { repository, authService } = createServiceContext();
    const registration = await authService.registerPatient({
      name: "Synthetic Patient",
      email: "login@example.com",
      password: PASSWORD,
    });

    const loginResult = await authService.login({
      email: "  LOGIN@Example.com ",
      password: PASSWORD,
    });
    expect(loginResult.user.id).toBe(registration.user.id);
    expect(loginResult.user).not.toHaveProperty("passwordHash");
    expect(repository.allSessions()).toHaveLength(2);

    const unknownEmailError = await captureError(
      authService.login({
        email: "missing@example.com",
        password: PASSWORD,
      }),
    );
    const wrongPasswordError = await captureError(
      authService.login({
        email: "login@example.com",
        password: WRONG_PASSWORD,
      }),
    );

    expect(unknownEmailError).toMatchObject({
      statusCode: 401,
      code: "AUTH_INVALID_CREDENTIALS",
    });
    expect(wrongPasswordError).toMatchObject({
      statusCode: 401,
      code: "AUTH_INVALID_CREDENTIALS",
    });
    expect(unknownEmailError.message).toBe(wrongPasswordError.message);
    expect(unknownEmailError.message).toBe("Invalid email or password.");

    // Failed logins must not create refresh sessions.
    expect(repository.allSessions()).toHaveLength(2);
  });

  it("rejects login for a Google-only account without a password using the generic error", async () => {
    const { repository, authService } = createServiceContext();
    await repository.createUser({
      name: "Synthetic Google Patient",
      email: "google-only@example.com",
      googleId: "google-sub-no-password",
      role: "patient",
      status: "active",
      emailVerified: true,
    });

    await expect(
      authService.login({
        email: "google-only@example.com",
        password: PASSWORD,
      }),
    ).rejects.toMatchObject({
      statusCode: 401,
      code: "AUTH_INVALID_CREDENTIALS",
    });
    expect(repository.allSessions()).toHaveLength(0);
  });

  it("blocks suspended accounts on login, session issuance, and current-user resolution", async () => {
    const { repository, authService } = createServiceContext();
    const registration = await authService.registerPatient({
      name: "Synthetic Patient",
      email: "suspended@example.com",
      password: PASSWORD,
    });
    repository.setUserStatus(registration.user.id, "suspended");

    await expect(
      authService.login({
        email: "suspended@example.com",
        password: PASSWORD,
      }),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: "AUTH_ACCOUNT_SUSPENDED",
    });

    // A wrong password for a suspended account still uses the generic 401,
    // so the suspended status is only revealed to someone with credentials.
    await expect(
      authService.login({
        email: "suspended@example.com",
        password: WRONG_PASSWORD,
      }),
    ).rejects.toMatchObject({
      statusCode: 401,
      code: "AUTH_INVALID_CREDENTIALS",
    });

    await expect(
      authService.getActiveUser(registration.user.id),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: "AUTH_ACCOUNT_SUSPENDED",
    });

    const stored = await repository.findUserById(registration.user.id);
    if (!stored) {
      throw new Error("Expected synthetic user to exist.");
    }
    await expect(
      authService.issueSessionForUser(stored),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: "AUTH_ACCOUNT_SUSPENDED",
    });

    expect(repository.allSessions()).toHaveLength(1);
    expect(
      (await repository.findUserByEmail("suspended@example.com"))
        ?.status,
    ).toBe("suspended");
  });

  it("returns 401 when the access-token subject no longer exists", async () => {
    const { authService } = createServiceContext();

    await expect(
      authService.getActiveUser(new Types.ObjectId().toHexString()),
    ).rejects.toMatchObject({
      statusCode: 401,
      code: "AUTH_INVALID_TOKEN",
    });
  });
});

describe("AuthService self-service profile updates", () => {
  it("updates personal fields for the authenticated user and persists them", async () => {
    const { repository, authService } = createServiceContext();
    const registration = await authService.registerPatient({
      name: "Synthetic Patient",
      email: "profile@example.com",
      password: PASSWORD,
    });

    const updated = await authService.updateProfile(registration.user.id, {
      name: "  Updated Patient  ",
      phone: " +880 1700-000000 ",
      bio: "  Telehealth patient  ",
      avatarUrl: "https://images.example.test/avatar.png",
    });

    expect(updated).toMatchObject({
      id: registration.user.id,
      name: "Updated Patient",
      phone: "+880 1700-000000",
      bio: "Telehealth patient",
      avatarUrl: "https://images.example.test/avatar.png",
      role: "patient",
      status: "active",
    });
    const stored = await repository.findUserById(registration.user.id);
    expect(stored).toMatchObject({
      name: "Updated Patient",
      phone: "+880 1700-000000",
      bio: "Telehealth patient",
      avatarUrl: "https://images.example.test/avatar.png",
    });
  });

  it("clears optional fields with explicit null", async () => {
    const { authService } = createServiceContext();
    const registration = await authService.registerPatient({
      name: "Synthetic Patient",
      email: "clear@example.com",
      password: PASSWORD,
    });
    await authService.updateProfile(registration.user.id, {
      phone: "+8801700000000",
      bio: "Temporary bio",
      avatarUrl: "https://images.example.test/avatar.png",
    });

    const cleared = await authService.updateProfile(registration.user.id, {
      phone: null,
      bio: null,
      avatarUrl: null,
    });
    expect(cleared).not.toHaveProperty("phone");
    expect(cleared).not.toHaveProperty("bio");
    expect(cleared).not.toHaveProperty("avatarUrl");
  });

  it("rejects empty updates, invalid values, and non-allowlisted fields without leaking input", async () => {
    const { repository, authService } = createServiceContext();
    const registration = await authService.registerPatient({
      name: "Synthetic Patient",
      email: "invalid-profile@example.com",
      password: PASSWORD,
    });

    for (const invalid of [
      {},
      { phone: "abc" },
      { bio: "x".repeat(1001) },
      { avatarUrl: "javascript:alert(1)" },
      { avatarUrl: "https://user:secret@images.example.test/avatar.png" },
      { role: "admin" },
      { status: "suspended" },
      { email: "attacker@example.com" },
      { userId: new Types.ObjectId().toHexString() },
      { passwordHash: "injected" },
    ]) {
      const error = await captureError(
        authService.updateProfile(registration.user.id, invalid),
      );
      expect(error).toMatchObject({
        statusCode: 400,
        code: "VALIDATION_ERROR",
      });
      expect(JSON.stringify(error.details)).not.toContain("attacker");
      expect(JSON.stringify(error.details)).not.toContain("injected");
    }

    const stored = await repository.findUserById(registration.user.id);
    expect(stored).toMatchObject({
      name: "Synthetic Patient",
      email: "invalid-profile@example.com",
      role: "patient",
      status: "active",
    });
    expect(stored).not.toHaveProperty("phone");
    expect(stored).not.toHaveProperty("bio");
  });

  it("only modifies the addressed user and rejects unknown users", async () => {
    const { repository, authService } = createServiceContext();
    const first = await authService.registerPatient({
      name: "First Patient",
      email: "first-profile@example.com",
      password: PASSWORD,
    });
    const second = await authService.registerPatient({
      name: "Second Patient",
      email: "second-profile@example.com",
      password: PASSWORD,
    });
    const secondBefore = await repository.findUserById(second.user.id);

    await authService.updateProfile(first.user.id, { bio: "Only mine" });

    expect((await repository.findUserById(second.user.id))?.bio).toBeUndefined();
    expect(await repository.findUserById(second.user.id)).toEqual(
      secondBefore,
    );

    await expect(
      authService.updateProfile(new Types.ObjectId().toHexString(), {
        bio: "Nobody",
      }),
    ).rejects.toMatchObject({
      statusCode: 401,
      code: "AUTH_INVALID_TOKEN",
    });
  });

  it("persists a server-side avatar URL through updateAvatar", async () => {
    const { repository, authService } = createServiceContext();
    const registration = await authService.registerPatient({
      name: "Synthetic Patient",
      email: "avatar@example.com",
      password: PASSWORD,
    });

    const updated = await authService.updateAvatar(
      registration.user.id,
      "https://images.example.test/uploaded.png",
    );
    expect(updated.avatarUrl).toBe(
      "https://images.example.test/uploaded.png",
    );
    expect(
      (await repository.findUserById(registration.user.id))?.avatarUrl,
    ).toBe("https://images.example.test/uploaded.png");
  });
});
