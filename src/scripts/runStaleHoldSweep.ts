import { pathToFileURL } from "node:url";

import dotenv from "dotenv";

import { AppointmentService } from "../appointments/appointmentService.js";
import { createMongooseAppointmentRepository } from "../appointments/mongooseAppointmentRepository.js";
import { runStaleHoldSweep } from "../appointments/staleHoldSweep.js";
import { loadStaleHoldSweepConfig } from "../appointments/staleHoldSweepConfig.js";
import { connectDatabase, disconnectDatabase } from "../config/database.js";
import { createMongooseSchedulingRepository } from "../scheduling/mongooseSchedulingRepository.js";
import { ScheduleLockService } from "../scheduling/scheduleLockService.js";
import { AppError } from "../utils/appError.js";

/** The worker is a one-shot cron entry point and accepts no arguments. */
export function parseStaleHoldSweepArgs(argv: readonly string[]): void {
  if (argv.length > 0) {
    throw new AppError(
      400,
      "INVALID_ARGUMENT",
      "The stale hold sweep accepts no arguments.",
    );
  }
}

/**
 * Standalone production worker for expired appointment holds.
 *
 * It is intentionally NOT imported by `server.ts`: the web server never starts
 * a scheduler. A cron/worker platform invokes this process, which connects,
 * runs a bounded sweep, and disconnects.
 */
export async function main(
  argv: readonly string[] = process.argv.slice(2),
): Promise<void> {
  dotenv.config({ quiet: true });

  // Validate arguments and every required setting before connecting.
  parseStaleHoldSweepArgs(argv);
  const sweepConfig = loadStaleHoldSweepConfig(process.env);

  await connectDatabase(sweepConfig.mongodbUri, {
    dbName: sweepConfig.mongodbDbName,
  });
  try {
    const schedulingRepository = createMongooseSchedulingRepository();
    const appointmentService = new AppointmentService({
      repository: createMongooseAppointmentRepository(),
      lockService: new ScheduleLockService({
        repository: schedulingRepository,
      }),
    });

    await runStaleHoldSweep(appointmentService, {
      batchSize: sweepConfig.batchSize,
      maxBatches: sweepConfig.maxBatches,
    });
  } finally {
    await disconnectDatabase();
  }
}

function reportSweepError(error: unknown): void {
  if (error instanceof AppError) {
    console.error(`Stale hold sweep failed [${error.code}]: ${error.message}`);
    return;
  }
  // Never print arbitrary messages/stacks: driver errors can contain
  // connection details. The logger already records structured context.
  console.error(
    `Stale hold sweep failed: ${error instanceof Error ? error.name : "UnknownError"}`,
  );
}

const entryPath = process.argv[1];
const isDirectRun =
  entryPath !== undefined && import.meta.url === pathToFileURL(entryPath).href;

if (isDirectRun) {
  void main().catch((error: unknown) => {
    reportSweepError(error);
    process.exitCode = 1;
  });
}
