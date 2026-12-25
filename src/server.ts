import type { Server } from "node:http";
import type { Express } from "express";

import mongoose from "mongoose";

import { createApp } from "./application.js";
import { AppointmentService } from "./appointments/appointmentService.js";
import { createMongooseAppointmentRepository } from "./appointments/mongooseAppointmentRepository.js";
import {
  createStaleHoldScheduler,
  type StaleHoldScheduler,
} from "./appointments/staleHoldScheduler.js";
import {
  loadStaleHoldSchedulerConfig,
  type StaleHoldSchedulerConfig,
} from "./appointments/staleHoldSchedulerConfig.js";
import { connectDatabase, disconnectDatabase } from "./config/database.js";
import { config } from "./config/env.js";
import { createMongooseSchedulingRepository } from "./scheduling/mongooseSchedulingRepository.js";
import { ScheduleLockService } from "./scheduling/scheduleLockService.js";
import {
  createMongoSchedulerLeaseStore,
  type SchedulerLeaseCollection,
} from "./scheduling/schedulerLease.js";
import { AppError } from "./utils/appError.js";
import { logger } from "./utils/logger.js";

let isShuttingDown = false;

function startStaleHoldSchedulerIfEnabled(
  schedulerConfig: StaleHoldSchedulerConfig,
): StaleHoldScheduler | undefined {
  if (!schedulerConfig.enabled) {
    logger.info("Stale hold scheduler disabled");
    return undefined;
  }

  const schedulingRepository = createMongooseSchedulingRepository();
  const appointmentService = new AppointmentService({
    repository: createMongooseAppointmentRepository(),
    lockService: new ScheduleLockService({ repository: schedulingRepository }),
  });
  const lease = createMongoSchedulerLeaseStore(
    () =>
      mongoose.connection.collection(
        "scheduler_leases",
      ) as unknown as SchedulerLeaseCollection,
  );
  const scheduler = createStaleHoldScheduler({
    target: appointmentService,
    intervalMs: schedulerConfig.intervalMs,
    batchSize: schedulerConfig.batchSize,
    maxBatches: schedulerConfig.maxBatches,
    lease,
    leaseTtlMs: schedulerConfig.leaseTtlMs,
  });
  scheduler.start();
  return scheduler;
}

async function shutdown(
  signal: NodeJS.Signals,
  server: Server,
  scheduler: StaleHoldScheduler | undefined,
): Promise<void> {
  if (isShuttingDown) {
    return;
  }

  isShuttingDown = true;

  logger.info("Received shutdown signal; shutting down gracefully", {
    signal,
  });

  if (scheduler) {
    try {
      await scheduler.stop();
    } catch (error) {
      logger.error("Failed to stop stale hold scheduler", {
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
      process.exitCode = 1;
    }
  }

  await new Promise<void>((resolve) => {
    server.close((closeError) => {
      if (closeError) {
        logger.error("HTTP server close failed", {
          errorName: closeError.name,
        });

        process.exitCode = 1;
      }

      resolve();
    });
  });

  try {
    await disconnectDatabase();
    logger.info("MongoDB connection closed");
  } catch (error) {
    logger.error("Failed to disconnect MongoDB", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });

    process.exitCode = 1;
  }
}

async function start(): Promise<void> {
  // Validate optional scheduler settings before connecting or listening so a
  // malformed value fails startup without opening any resources.
  const schedulerConfig = loadStaleHoldSchedulerConfig();

  await connectDatabase(config.mongodbUri, { dbName: config.mongodbDbName });

  const app: Express = createApp({ trustProxyHops: config.trustProxyHops });
  const server = app.listen(config.port, () => {
    console.log(
      "\x1b[32m%s\x1b[0m",
      `✓ CareSync Server is running on PORT ${config.port}`,
    );
  });
  const scheduler = startStaleHoldSchedulerIfEnabled(schedulerConfig);

  const handleSignal = (signal: NodeJS.Signals): void => {
    void shutdown(signal, server, scheduler);
  };

  process.once("SIGINT", handleSignal);
  process.once("SIGTERM", handleSignal);
}

start().catch((error: unknown) => {
  logger.error("Failed to start CareSync Server", {
    errorName: error instanceof Error ? error.name : "UnknownError",

    ...(error instanceof AppError
      ? {
          code: error.code,
          reason: error.message,
        }
      : {}),
  });

  process.exit(1);
});
