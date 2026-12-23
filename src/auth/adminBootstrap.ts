import type { AuthRepository } from "./authRepository.js";
import { toPublicUser, type PublicUser } from "./authService.js";
import { hashPassword, getPasswordPolicyIssues } from "./password.js";
import { emailSchema, personNameSchema } from "../validation/auth.schemas.js";
import { AppError } from "../utils/appError.js";

export interface AdminBootstrapConfig {
  email: string;
  password: string;
  name: string;
}

export interface BootstrapAdminDependencies {
  config: AdminBootstrapConfig;
  repository: AuthRepository;
}

function bootstrapConfigError(message: string): AppError {
  return new AppError(
    500,
    "ADMIN_BOOTSTRAP_INVALID_CONFIGURATION",
    `Invalid admin bootstrap configuration: ${message}`,
  );
}

/**
 * Loads explicit, operator-supplied admin bootstrap credentials. There are no
 * default credentials, and no values are echoed in error messages. This
 * configuration is only read by the manual admin bootstrap CLI, never by
 * normal application startup.
 */
export function loadAdminBootstrapConfig(
  rawEnv: NodeJS.ProcessEnv = process.env,
): AdminBootstrapConfig {
  const enabled = rawEnv.ADMIN_BOOTSTRAP_ENABLED?.trim().toLowerCase();
  if (enabled !== "true") {
    throw new AppError(
      403,
      "ADMIN_BOOTSTRAP_DISABLED",
      "Admin bootstrap is disabled. Set ADMIN_BOOTSTRAP_ENABLED=true explicitly for an authorized manual bootstrap run.",
    );
  }

  const emailResult = emailSchema.safeParse(rawEnv.ADMIN_BOOTSTRAP_EMAIL);
  if (!emailResult.success) {
    throw bootstrapConfigError(
      "ADMIN_BOOTSTRAP_EMAIL must be a valid email address.",
    );
  }

  const rawPassword = rawEnv.ADMIN_BOOTSTRAP_PASSWORD;
  if (typeof rawPassword !== "string" || rawPassword.length === 0) {
    throw bootstrapConfigError("ADMIN_BOOTSTRAP_PASSWORD is required.");
  }

  const passwordIssues = getPasswordPolicyIssues(rawPassword);
  if (passwordIssues.length > 0) {
    throw bootstrapConfigError(passwordIssues.join(" "));
  }

  const rawName = rawEnv.ADMIN_BOOTSTRAP_NAME?.trim();
  const nameResult = personNameSchema.safeParse(
    rawName && rawName.length > 0 ? rawName : "CareSync Administrator",
  );
  if (!nameResult.success) {
    throw bootstrapConfigError(
      "ADMIN_BOOTSTRAP_NAME must be a non-empty name of at most 120 characters.",
    );
  }

  return Object.freeze({
    email: emailResult.data,
    password: rawPassword,
    name: nameResult.data,
  });
}

/**
 * Creates the first admin account only when explicitly invoked and only when
 * no admin and no existing email account are present. It never promotes an
 * existing account and never logs credentials.
 */
export async function bootstrapAdmin(
  dependencies: BootstrapAdminDependencies,
): Promise<PublicUser> {
  const { config, repository } = dependencies;

  if (await repository.hasAdmin()) {
    throw new AppError(
      409,
      "ADMIN_BOOTSTRAP_ALREADY_COMPLETED",
      "An admin account already exists. Admin bootstrap will not run again.",
    );
  }

  const existing = await repository.findUserByEmail(config.email);
  if (existing) {
    throw new AppError(
      409,
      "ADMIN_BOOTSTRAP_EMAIL_EXISTS",
      "An account with this email already exists. Admin bootstrap will not modify existing accounts.",
    );
  }

  const passwordHash = await hashPassword(config.password);

  let user;
  try {
    user = await repository.createUser({
      name: config.name,
      email: config.email,
      passwordHash,
      role: "admin",
      status: "active",
      emailVerified: false,
    });
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: unknown }).code === 11000
    ) {
      throw new AppError(
        409,
        "ADMIN_BOOTSTRAP_EMAIL_EXISTS",
        "An account with this email already exists. Admin bootstrap will not modify existing accounts.",
      );
    }
    throw error;
  }

  return toPublicUser(user);
}
