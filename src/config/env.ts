import dotenv from "dotenv";
import { z } from "zod";

import { AppError } from "../utils/appError.js";
import { MONGODB_DB_NAME_DEFAULT, mongodbDbNameSchema } from "./mongoDbName.js";

dotenv.config({ quiet: true });

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  // Number of trusted reverse-proxy hops in front of the API. Keep 0 for
  // direct connections; platforms such as Render/Vercel typically need 1.
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
  MONGODB_URI: z
    .string()
    .trim()
    .min(1, "MONGODB_URI is required")
    .refine((value) => /^mongodb(\+srv)?:\/\/\S+$/.test(value), {
      message: "MONGODB_URI must start with mongodb:// or mongodb+srv://",
    }),
  // Explicit database selection; overrides any path in MONGODB_URI.
  MONGODB_DB_NAME: mongodbDbNameSchema.default(MONGODB_DB_NAME_DEFAULT),
});

export type AppConfig = Readonly<{
  nodeEnv: z.infer<typeof envSchema>["NODE_ENV"];
  port: number;
  trustProxyHops: number;
  mongodbUri: string;
  mongodbDbName: string;
  isProduction: boolean;
}>;

function loadConfig(rawEnv: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(rawEnv);

  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => {
        const key = issue.path.join(".") || "environment";
        return `${key}: ${issue.message}`;
      })
      .join("; ");

    // Only key names and validation messages are shown; values are never echoed.
    throw new AppError(
      500,
      "INVALID_ENVIRONMENT",
      `Invalid environment configuration: ${issues}`,
    );
  }

  return Object.freeze({
    nodeEnv: parsed.data.NODE_ENV,
    port: parsed.data.PORT,
    trustProxyHops: parsed.data.TRUST_PROXY_HOPS,
    mongodbUri: parsed.data.MONGODB_URI,
    mongodbDbName: parsed.data.MONGODB_DB_NAME,
    isProduction: parsed.data.NODE_ENV === "production",
  });
}

export const config: AppConfig = loadConfig();
