import { describe, expect, it, vi } from "vitest";

import { createApp } from "../src/app.js";
import {
  bootstrapAdmin,
  loadAdminBootstrapConfig,
} from "../src/auth/adminBootstrap.js";
import { hashPassword, verifyPassword } from "../src/auth/password.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";

const ADMIN_PASSWORD = "Synthetic-Admin-Password1!";
const PATIENT_PASSWORD = "Synthetic-Patient-Password1!";
const ADMIN_EMAIL = "admin-bootstrap@example.com";

function enabledAdminEnv(
  overrides: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  return {
    ADMIN_BOOTSTRAP_ENABLED: "true",
    ADMIN_BOOTSTRAP_EMAIL: ADMIN_EMAIL,
    ADMIN_BOOTSTRAP_PASSWORD: ADMIN_PASSWORD,
    ...overrides,
  };
}

describe("admin bootstrap configuration", () => {
  it("is disabled unless explicitly enabled, and never echoes supplied credentials", () => {
    for (const enabled of [undefined, "", "false", "1", "yes", "on"]) {
      const env: NodeJS.ProcessEnv = {
        ...(enabled === undefined
          ? {}
          : { ADMIN_BOOTSTRAP_ENABLED: enabled }),
        ADMIN_BOOTSTRAP_EMAIL: ADMIN_EMAIL,
        ADMIN_BOOTSTRAP_PASSWORD: ADMIN_PASSWORD,
      };

      try {
        loadAdminBootstrapConfig(env);
        throw new Error("Expected admin bootstrap to be disabled.");
      } catch (error) {
        expect(error).toMatchObject({
          statusCode: 403,
          code: "ADMIN_BOOTSTRAP_DISABLED",
        });
        const message = (error as Error).message;
        expect(message).not.toContain(ADMIN_EMAIL);
        expect(message).not.toContain(ADMIN_PASSWORD);
      }
    }
  });

  it("validates explicit email, password, and optional name without leaking rejected values", () => {
    const invalidEmail = "not-a-valid-admin-email";
    try {
      loadAdminBootstrapConfig(
        enabledAdminEnv({ ADMIN_BOOTSTRAP_EMAIL: invalidEmail }),
      );
      throw new Error("Expected invalid email to fail.");
    } catch (error) {
      expect(error).toMatchObject({
        statusCode: 500,
        code: "ADMIN_BOOTSTRAP_INVALID_CONFIGURATION",
      });
      const message = (error as Error).message;
      expect(message).toContain("ADMIN_BOOTSTRAP_EMAIL");
      expect(message).not.toContain(invalidEmail);
      expect(message).not.toContain(ADMIN_PASSWORD);
    }

    try {
      loadAdminBootstrapConfig(
        enabledAdminEnv({ ADMIN_BOOTSTRAP_PASSWORD: undefined }),
      );
      throw new Error("Expected missing password to fail.");
    } catch (error) {
      expect(error).toMatchObject({
        code: "ADMIN_BOOTSTRAP_INVALID_CONFIGURATION",
      });
      expect((error as Error).message).toContain(
        "ADMIN_BOOTSTRAP_PASSWORD is required.",
      );
    }

    const weakPassword = "weak";
    try {
      loadAdminBootstrapConfig(
        enabledAdminEnv({ ADMIN_BOOTSTRAP_PASSWORD: weakPassword }),
      );
      throw new Error("Expected weak password to fail.");
    } catch (error) {
      expect(error).toMatchObject({
        code: "ADMIN_BOOTSTRAP_INVALID_CONFIGURATION",
      });
      const message = (error as Error).message;
      expect(message).not.toContain(weakPassword);
      expect(message).toContain("at least 8 characters");
    }

    const parsed = loadAdminBootstrapConfig(
      enabledAdminEnv({
        ADMIN_BOOTSTRAP_ENABLED: "  TRUE ",
        ADMIN_BOOTSTRAP_EMAIL: "  ADMIN@Example.com ",
        ADMIN_BOOTSTRAP_NAME: "  Synthetic Admin  ",
      }),
    );
    expect(parsed).toEqual({
      email: "admin@example.com",
      password: ADMIN_PASSWORD,
      name: "Synthetic Admin",
    });

    const defaultName = loadAdminBootstrapConfig(enabledAdminEnv());
    expect(defaultName.name).toBe("CareSync Administrator");
  });
});

describe("admin bootstrap execution", () => {
  it("creates the first admin with an Argon2id hash and does not print or return credentials", async () => {
    const repository = new InMemoryAuthRepository();
    const config = loadAdminBootstrapConfig(enabledAdminEnv());
    const consoleSpies = [
      vi.spyOn(console, "log").mockImplementation(() => undefined),
      vi.spyOn(console, "info").mockImplementation(() => undefined),
      vi.spyOn(console, "warn").mockImplementation(() => undefined),
      vi.spyOn(console, "error").mockImplementation(() => undefined),
    ];

    try {
      const publicUser = await bootstrapAdmin({ config, repository });

      expect(publicUser).toMatchObject({
        name: "CareSync Administrator",
        email: ADMIN_EMAIL,
        role: "admin",
        status: "active",
        emailVerified: false,
      });
      expect(publicUser).not.toHaveProperty("passwordHash");
      expect(JSON.stringify(publicUser)).not.toContain(ADMIN_PASSWORD);

      const stored = await repository.findUserByEmail(ADMIN_EMAIL, {
        includePasswordHash: true,
      });
      expect(stored?.passwordHash?.startsWith("$argon2id$")).toBe(true);
      expect(stored?.passwordHash).not.toBe(ADMIN_PASSWORD);
      expect(stored?.passwordHash).not.toContain(ADMIN_PASSWORD);
      expect(await verifyPassword(stored?.passwordHash, ADMIN_PASSWORD)).toBe(
        true,
      );
      expect(await repository.hasAdmin()).toBe(true);
      expect(repository.allSessions()).toHaveLength(0);
      for (const spy of consoleSpies) {
        expect(spy).not.toHaveBeenCalled();
      }
    } finally {
      for (const spy of consoleSpies) {
        spy.mockRestore();
      }
    }
  });

  it("fails closed once any admin exists and does not create another admin", async () => {
    const repository = new InMemoryAuthRepository();
    await bootstrapAdmin({
      config: loadAdminBootstrapConfig(enabledAdminEnv()),
      repository,
    });

    await expect(
      bootstrapAdmin({
        config: loadAdminBootstrapConfig(
          enabledAdminEnv({
            ADMIN_BOOTSTRAP_EMAIL: "second-admin@example.com",
            ADMIN_BOOTSTRAP_PASSWORD: "Synthetic-Second-Admin1!",
          }),
        ),
        repository,
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "ADMIN_BOOTSTRAP_ALREADY_COMPLETED",
    });

    expect(repository.allUsers()).toHaveLength(1);
    expect(
      await repository.findUserByEmail("second-admin@example.com"),
    ).toBeNull();
    expect((await repository.findUserByEmail(ADMIN_EMAIL))?.role).toBe(
      "admin",
    );
  });

  it("never promotes or overwrites an existing account, including a duplicate-key race", async () => {
    const repository = new InMemoryAuthRepository();
    const originalHash = await hashPassword(PATIENT_PASSWORD);
    await repository.createUser({
      name: "Synthetic Existing Patient",
      email: ADMIN_EMAIL,
      passwordHash: originalHash,
      role: "patient",
      status: "active",
      emailVerified: false,
    });
    const config = loadAdminBootstrapConfig(enabledAdminEnv());

    await expect(
      bootstrapAdmin({ config, repository }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "ADMIN_BOOTSTRAP_EMAIL_EXISTS",
    });
    const afterRefusal = await repository.findUserByEmail(ADMIN_EMAIL, {
      includePasswordHash: true,
    });
    expect(afterRefusal?.role).toBe("patient");
    expect(afterRefusal?.name).toBe("Synthetic Existing Patient");
    expect(afterRefusal?.passwordHash).toBe(originalHash);
    expect(await repository.hasAdmin()).toBe(false);

    // Simulate a race where the pre-check misses the existing account and the
    // persistence unique constraint rejects the insert.
    const findSpy = vi
      .spyOn(repository, "findUserByEmail")
      .mockResolvedValueOnce(null);
    await expect(
      bootstrapAdmin({ config, repository }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "ADMIN_BOOTSTRAP_EMAIL_EXISTS",
    });
    findSpy.mockRestore();

    expect(repository.allUsers()).toHaveLength(1);
    expect(repository.allUsers()[0]?.role).toBe("patient");
    expect(await repository.hasAdmin()).toBe(false);
  });

  it("does not run automatically when the application is assembled", async () => {
    const repository = new InMemoryAuthRepository();

    createApp({
      repository,
      config: makeTestAuthConfig(),
      authRateLimit: { limit: 1000, windowMs: 60_000 },
    });

    expect(repository.allUsers()).toHaveLength(0);
    expect(await repository.hasAdmin()).toBe(false);
  });
});
