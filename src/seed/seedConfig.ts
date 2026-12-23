import { z } from "zod";

import {
  MONGODB_DB_NAME_DEFAULT,
  mongodbDbNameSchema,
} from "../config/mongoDbName.js";
import { SeedError } from "./seedError.js";

const seedEnvironmentSchema = z.enum(["development", "test", "production"]);

const mongodbUriSchema = z
  .string()
  .trim()
  .min(1, "MONGODB_URI is required")
  .refine((value) => /^mongodb(\+srv)?:\/\/\S+$/.test(value), {
    message: "MONGODB_URI must start with mongodb:// or mongodb+srv://",
  });

export type SeedEnvironment = "development" | "test";

export type SeedConfig = Readonly<{
  nodeEnv: SeedEnvironment;
  mongodbUri: string;
  mongodbDbName: string;
}>;

/**
 * Validates seed-specific configuration without connecting to a database or
 * mutating process state. Dotenv loading belongs to the CLI entry point only,
 * so importing this module never reads or writes `.env`.
 *
 * Safeguard precedence:
 * 1. Production is always refused first, regardless of other values.
 * 2. The explicit SEED_ENABLED=true flag is required in development/test.
 * 3. MONGODB_URI is validated before returning a usable configuration.
 *
 * Error messages contain only variable names and static validation messages;
 * raw environment values are never echoed.
 */
export function loadSeedConfig(
  rawEnv: NodeJS.ProcessEnv = process.env,
): SeedConfig {
  const normalizedNodeEnv = rawEnv.NODE_ENV?.trim().toLowerCase();

  if (normalizedNodeEnv === "production") {
    throw new SeedError(
      "SEED_PRODUCTION_BLOCKED",
      "Synthetic seeding is blocked when NODE_ENV=production.",
    );
  }

  const nodeEnvResult = seedEnvironmentSchema
    .default("development")
    .safeParse(normalizedNodeEnv);

  if (!nodeEnvResult.success || nodeEnvResult.data === "production") {
    throw new SeedError(
      "SEED_INVALID_CONFIGURATION",
      "Invalid seed environment configuration: NODE_ENV must be one of development or test for seeding.",
    );
  }

  const rawSeedEnabled = rawEnv.SEED_ENABLED;
  if (
    typeof rawSeedEnabled !== "string" ||
    rawSeedEnabled.trim().toLowerCase() !== "true"
  ) {
    throw new SeedError(
      "SEED_NOT_ENABLED",
      "Synthetic seeding is disabled. Set SEED_ENABLED=true explicitly to run the seed in a non-production environment.",
    );
  }

  const mongodbUriResult = mongodbUriSchema.safeParse(rawEnv.MONGODB_URI);
  if (!mongodbUriResult.success) {
    const messages = [
      ...new Set(
        mongodbUriResult.error.issues.map((issue) => {
          const key = issue.path.join(".") || "MONGODB_URI";
          return `${key}: ${issue.message}`;
        }),
      ),
    ];

    throw new SeedError(
      "SEED_INVALID_CONFIGURATION",
      `Invalid seed environment configuration: ${messages.join("; ")}`,
    );
  }

  const mongodbDbNameResult = mongodbDbNameSchema
    .default(MONGODB_DB_NAME_DEFAULT)
    .safeParse(rawEnv.MONGODB_DB_NAME);
  if (!mongodbDbNameResult.success) {
    // Static message only: never echo the supplied value or the URI.
    throw new SeedError(
      "SEED_INVALID_CONFIGURATION",
      "Invalid seed environment configuration: MONGODB_DB_NAME is invalid.",
    );
  }

  return Object.freeze({
    nodeEnv: nodeEnvResult.data,
    mongodbUri: mongodbUriResult.data,
    mongodbDbName: mongodbDbNameResult.data,
  });
}
