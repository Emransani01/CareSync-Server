import type { Server } from "node:http";

import { createApp } from "./app.js";
import { connectDatabase, disconnectDatabase } from "./config/database.js";
import { config } from "./config/env.js";
import { AppError } from "./utils/appError.js";
import { logger } from "./utils/logger.js";

let isShuttingDown = false;

async function shutdown(signal: NodeJS.Signals, server: Server): Promise<void> {
  if (isShuttingDown) {
    return;
  }

  isShuttingDown = true;

  logger.info("Received shutdown signal; shutting down gracefully", {
    signal,
  });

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
  await connectDatabase(config.mongodbUri, { dbName: config.mongodbDbName });

  const app = createApp({ trustProxyHops: config.trustProxyHops });
  const server = app.listen(config.port, () => {
    console.log(
      "\x1b[32m%s\x1b[0m",
      `✓ CareSync Server is running on PORT ${config.port}`,
    );
  });

  const handleSignal = (signal: NodeJS.Signals): void => {
    void shutdown(signal, server);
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
