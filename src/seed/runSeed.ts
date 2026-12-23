import { pathToFileURL } from "node:url";

import dotenv from "dotenv";

import { connectDatabase, disconnectDatabase } from "../config/database.js";
import { AppError } from "../utils/appError.js";
import { createMongooseSeedStore } from "./mongooseSeedStore.js";
import { loadSeedConfig } from "./seedConfig.js";
import { SeedError } from "./seedError.js";
import { runSyntheticSeed } from "./seedRunner.js";

/**
 * Manual CLI entry point for the synthetic seed framework.
 * It is not imported by the server bootstrap or tests, and only runs when this
 * module is invoked directly (for example through `npm run seed`).
 */
export async function main(): Promise<void> {
  dotenv.config({ quiet: true });

  // Validate every seed safeguard and all required configuration before
  // attempting any database connection or write.
  const seedConfig = loadSeedConfig(process.env);

  await connectDatabase(seedConfig.mongodbUri, {
    dbName: seedConfig.mongodbDbName,
  });
  try {
    const summary = await runSyntheticSeed(createMongooseSeedStore());
    const lines = summary.models.map(
      (item) =>
        `  ${item.model}: ${item.processed} processed (${item.created} created, ${item.existing} already present)`,
    );

    // Output contains only environment names and aggregate counts. It never
    // includes the connection URI, credentials, tokens, or document data.
    console.log(
      [
        `Synthetic seed completed for ${seedConfig.nodeEnv}: ${summary.totalProcessed} records processed (${summary.totalCreated} created, ${summary.totalExisting} already present).`,
        ...lines,
      ].join("\n"),
    );
  } finally {
    await disconnectDatabase();
  }
}

function reportSeedError(error: unknown): void {
  if (error instanceof SeedError) {
    console.error(`Synthetic seed failed [${error.code}]: ${error.message}`);
    return;
  }
  if (error instanceof AppError) {
    console.error(`Synthetic seed failed [${error.code}]: ${error.message}`);
    return;
  }
  // Do not print arbitrary error messages or stacks: driver/validation errors
  // can contain connection details or record values.
  console.error(
    `Synthetic seed failed: ${error instanceof Error ? error.name : "UnknownError"}`,
  );
}

const entryPath = process.argv[1];
const isDirectRun =
  entryPath !== undefined && import.meta.url === pathToFileURL(entryPath).href;

if (isDirectRun) {
  void main().catch((error: unknown) => {
    reportSeedError(error);
    process.exitCode = 1;
  });
}
