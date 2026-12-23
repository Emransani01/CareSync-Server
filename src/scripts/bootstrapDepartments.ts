import { pathToFileURL } from "node:url";

import dotenv from "dotenv";
import { z } from "zod";

import { connectDatabase, disconnectDatabase } from "../config/database.js";
import { resolveMongodbDbName } from "../config/mongoDbName.js";
import {
  applyDepartmentBootstrap,
  DepartmentBootstrapError,
  planDepartmentBootstrap,
} from "../departments/departmentBootstrap.js";
import { createMongooseDepartmentBootstrapStore } from "../departments/mongooseDepartmentBootstrapStore.js";
import { AppError } from "../utils/appError.js";

export type DepartmentBootstrapMode = "plan" | "apply";

export interface DepartmentBootstrapConfig {
  mongodbUri: string;
  mongodbDbName: string;
}

const mongodbUriSchema = z
  .string()
  .trim()
  .min(1, "MONGODB_URI is required.")
  .refine((value) => /^mongodb(\+srv)?:\/\/\S+$/.test(value), {
    message: "MONGODB_URI must start with mongodb:// or mongodb+srv://.",
  });

/** Only `--apply` writes; the default is a read-only plan. */
export function parseDepartmentBootstrapArgs(
  argv: readonly string[],
): DepartmentBootstrapMode {
  if (argv.length === 0) {
    return "plan";
  }
  if (argv.length === 1 && argv[0] === "--apply") {
    return "apply";
  }
  throw new DepartmentBootstrapError(
    "DEPARTMENT_BOOTSTRAP_FAILED",
    'Unsupported arguments. Use no arguments for a read-only plan or "--apply" to create missing departments.',
  );
}

/**
 * Validates bootstrap configuration before any database connection.
 * The explicit opt-in flag is always required, and MONGODB_URI is never
 * echoed in an error message.
 */
export function loadDepartmentBootstrapConfig(
  rawEnv: NodeJS.ProcessEnv = process.env,
): DepartmentBootstrapConfig {
  const enabled = rawEnv.DEPARTMENTS_BOOTSTRAP_ENABLED;
  if (typeof enabled !== "string" || enabled.trim().toLowerCase() !== "true") {
    throw new DepartmentBootstrapError(
      "DEPARTMENT_BOOTSTRAP_FAILED",
      "Department bootstrap is disabled. Set DEPARTMENTS_BOOTSTRAP_ENABLED=true explicitly for this manual run.",
    );
  }

  const uriResult = mongodbUriSchema.safeParse(rawEnv.MONGODB_URI);
  if (!uriResult.success) {
    throw new DepartmentBootstrapError(
      "DEPARTMENT_BOOTSTRAP_FAILED",
      `Invalid configuration: ${uriResult.error.issues
        .map((issue) => issue.message)
        .join("; ")}`,
    );
  }

  return Object.freeze({
    mongodbUri: uriResult.data,
    mongodbDbName: resolveMongodbDbName(rawEnv),
  });
}

/**
 * Manual CLI for the initial platform department configuration. It is never
 * imported by the server bootstrap and never runs automatically.
 */
export async function main(
  argv: readonly string[] = process.argv.slice(2),
): Promise<void> {
  dotenv.config({ quiet: true });

  const mode = parseDepartmentBootstrapArgs(argv);
  const config = loadDepartmentBootstrapConfig(process.env);

  await connectDatabase(config.mongodbUri, {
    dbName: config.mongodbDbName,
  });
  try {
    const store = createMongooseDepartmentBootstrapStore();
    if (mode === "plan") {
      const plan = await planDepartmentBootstrap(store);
      const lines = [
        `Department bootstrap plan (read-only): ${plan.toCreate.length} to create, ${plan.existing.length} already present, ${plan.conflicts.length} conflicts.`,
        ...plan.toCreate.map((item) => `  create: ${item.name} (${item.slug})`),
        ...plan.existing.map(
          (item) => `  existing: ${item.name} (${item.slug})`,
        ),
        ...plan.conflicts.map(
          (item) =>
            `  conflict: ${item.name} desired "${item.desiredSlug}" but name is used by "${item.existingSlug}"`,
        ),
      ];
      console.log(lines.join("\n"));
      return;
    }

    const summary = await applyDepartmentBootstrap(store);
    console.log(
      [
        `Department bootstrap applied: ${summary.created.length} created, ${summary.existing.length} already present.`,
        ...summary.created.map((slug) => `  created: ${slug}`),
        ...summary.existing.map((slug) => `  existing: ${slug}`),
      ].join("\n"),
    );
  } finally {
    await disconnectDatabase();
  }
}

function reportBootstrapError(error: unknown): void {
  if (error instanceof DepartmentBootstrapError) {
    console.error(
      `Department bootstrap failed [${error.code}]: ${error.message}`,
    );
    return;
  }
  if (error instanceof AppError) {
    console.error(
      `Department bootstrap failed [${error.code}]: ${error.message}`,
    );
    return;
  }
  // Never print arbitrary messages or stacks: driver errors can contain
  // connection details or document values.
  console.error(
    `Department bootstrap failed: ${error instanceof Error ? error.name : "UnknownError"}`,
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
