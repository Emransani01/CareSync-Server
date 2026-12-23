import { pathToFileURL } from "node:url";

import dotenv from "dotenv";

import {
  bootstrapAdmin,
  loadAdminBootstrapConfig,
} from "../auth/adminBootstrap.js";
import { createMongooseAuthRepository } from "../auth/mongooseAuthRepository.js";
import { connectDatabase, disconnectDatabase } from "../config/database.js";
import { AppError } from "../utils/appError.js";

/**
 * Manual, explicit admin bootstrap CLI. It is never imported by server
 * startup and never creates an admin automatically.
 */
export async function main(): Promise<void> {
  dotenv.config({ quiet: true });

  const bootstrapConfig = loadAdminBootstrapConfig(process.env);
  const serverConfig = await import("../config/env.js");
  const { config } = serverConfig;

  await connectDatabase(config.mongodbUri, { dbName: config.mongodbDbName });
  try {
    await bootstrapAdmin({
      config: bootstrapConfig,
      repository: createMongooseAuthRepository(),
    });
    // Never print the admin email, password, or hash.
    console.log("Admin bootstrap completed.");
  } finally {
    await disconnectDatabase();
  }
}

function reportBootstrapError(error: unknown): void {
  if (error instanceof AppError) {
    console.error(
      `Admin bootstrap failed [${error.code}]: ${error.message}`,
    );
    return;
  }
  console.error(
    `Admin bootstrap failed: ${error instanceof Error ? error.name : "UnknownError"}`,
  );
}

const entryPath = process.argv[1];
const isDirectRun =
  entryPath !== undefined && import.meta.url === pathToFileURL(entryPath).href;

if (isDirectRun) {
  void main().catch((error: unknown) => {
    reportBootstrapError(error);
    process.exitCode = 1;
  });
}
