import { pathToFileURL } from "node:url";

import dotenv from "dotenv";

import { connectDatabase, disconnectDatabase } from "../config/database.js";
import {
  applyIndexBootstrap,
  planIndexBootstrap,
  type IndexBootstrapPlan,
  type IndexPlanEntry,
} from "../indexes/indexBootstrap.js";
import { AppError } from "../utils/appError.js";

export type IndexCliMode = "plan" | "verify" | "apply";

export function parseIndexCliMode(args: readonly string[]): IndexCliMode {
  let mode: IndexCliMode | undefined;

  for (const arg of args) {
    let parsed: IndexCliMode;
    if (arg === "--apply") {
      parsed = "apply";
    } else if (arg === "--verify") {
      parsed = "verify";
    } else if (arg === "--plan" || arg === "--dry-run") {
      parsed = "plan";
    } else {
      throw new AppError(
        400,
        "INVALID_INDEX_CLI_ARGUMENT",
        `Unsupported argument "${arg}". Use --plan (default), --verify, or --apply.`,
      );
    }

    if (mode !== undefined && mode !== parsed) {
      throw new AppError(
        400,
        "INVALID_INDEX_CLI_ARGUMENT",
        "Specify only one of --plan, --verify, or --apply.",
      );
    }
    mode = parsed;
  }

  return mode ?? "plan";
}

function printEntry(prefix: string, entry: IndexPlanEntry): void {
  const target = `${entry.collectionName}.${entry.indexName}`;
  if (entry.status === "conflict") {
    console.log(
      `${prefix} [CONFLICT] ${target}: ${entry.reason ?? "definition conflict"}`,
    );
    return;
  }
  if (entry.status === "missing") {
    const duplicateInfo =
      entry.duplicateKeyCount !== undefined
        ? ` (duplicate keys=${entry.duplicateKeyCount}, documents=${entry.duplicateDocumentCount ?? 0})`
        : "";
    console.log(`${prefix} [MISSING] ${target}${duplicateInfo}`);
    return;
  }
  console.log(`${prefix} [PRESENT] ${target}`);
}

function printPlanSummary(plan: IndexBootstrapPlan): void {
  const { totals } = plan;
  console.log(
    `Models: ${totals.models} | Declared indexes: ${totals.declaredIndexes} | Present: ${totals.present} | Missing: ${totals.missing} | Conflicts: ${totals.conflicts} | Duplicate blockers: ${totals.duplicateBlockers} | Retained non-declared indexes: ${totals.retainedExisting}`,
  );
  console.log(
    "Read-only inspection: no index or collection was created, modified, or dropped.",
  );
}

function printRetained(plan: IndexBootstrapPlan): void {
  for (const retained of plan.retainedExisting) {
    console.log(
      `  [RETAINED] ${retained.collectionName}.${retained.indexName} is not declared by the schema and will not be dropped.`,
    );
  }
}

async function runCli(args: readonly string[]): Promise<number> {
  const mode = parseIndexCliMode(args);
  const serverConfig = await import("../config/env.js");
  const { config } = serverConfig;

  await connectDatabase(config.mongodbUri, { dbName: config.mongodbDbName });
  try {
    if (mode === "apply") {
      const result = await applyIndexBootstrap();
      printPlanSummary(result.plan);

      if (result.status === "blocked") {
        console.log("Apply blocked: resolve conflicts before creating any index.");
        for (const entry of result.plan.conflicts) {
          printEntry(" ", entry);
        }
        for (const entry of result.plan.duplicateBlockers) {
          printEntry(" ", entry);
        }
        printRetained(result.plan);
        return 1;
      }

      if (result.status === "failed") {
        if (result.failure) {
          const target =
            result.failure.modelName && result.failure.indexName
              ? ` on ${result.failure.modelName}.${result.failure.indexName}`
              : "";
          console.log(
            `Apply failed at ${result.failure.stage} stage (${result.failure.reason})${target}.`,
          );
        }
        console.log(
          `Created ${result.created.length} index(es) before stopping. Re-run after the reported blocker is resolved; no existing index was dropped.`,
        );
        for (const entry of result.plan.conflicts) {
          printEntry(" ", entry);
        }
        for (const entry of result.plan.duplicateBlockers) {
          printEntry(" ", entry);
        }
        return 1;
      }

      for (const created of result.created) {
        console.log(
          `  [CREATED] ${created.collectionName}.${created.indexName}`,
        );
      }
      if (result.created.length === 0) {
        console.log("All declared indexes were already present; nothing changed.");
      } else {
        console.log(
          `Created ${result.created.length} missing index(es); verified all declared indexes are present.`,
        );
      }
      printRetained(result.plan);
      return 0;
    }

    const plan = await planIndexBootstrap();
    console.log(
      `Mode: ${mode === "verify" ? "verify (read-only)" : "plan (read-only)"}`,
    );
    printPlanSummary(plan);

    for (const entry of plan.entries) {
      if (entry.status !== "present") {
        printEntry(" ", entry);
      }
    }
    printRetained(plan);

    if (mode === "verify") {
      const allPresent =
        plan.missing.length === 0 &&
        plan.conflicts.length === 0 &&
        plan.duplicateBlockers.length === 0;
      console.log(
        allPresent
          ? "Verification passed: all declared indexes are present."
          : "Verification failed: missing indexes or blockers require review.",
      );
      return allPresent ? 0 : 1;
    }

    const hasBlockers =
      plan.conflicts.length > 0 || plan.duplicateBlockers.length > 0;
    console.log(
      hasBlockers
        ? "Plan found blockers. Resolve them manually; apply will not create indexes while blockers exist."
        : plan.missing.length > 0
          ? "Plan complete. Review missing indexes before running `npm run indexes:apply`."
          : "Plan complete. All declared indexes are present.",
    );
    return hasBlockers ? 1 : 0;
  } finally {
    await disconnectDatabase();
  }
}

/**
 * Manual index bootstrap CLI. It is never imported by server startup and never
 * creates indexes automatically. `--plan` (default) and `--verify` are
 * read-only; `--apply` creates only missing declared indexes.
 */
export async function main(args: readonly string[] = process.argv.slice(2)): Promise<void> {
  dotenv.config({ quiet: true });
  const exitCode = await runCli(args);
  if (exitCode !== 0) {
    process.exitCode = exitCode;
  }
}

function reportCliError(error: unknown): void {
  if (error instanceof AppError) {
    console.error(
      `Index bootstrap failed [${error.code}]: ${error.message}`,
    );
    return;
  }
  // Do not print arbitrary driver messages: they can contain connection
  // details or document values.
  console.error(
    `Index bootstrap failed: ${error instanceof Error ? error.name : "UnknownError"}`,
  );
}

const entryPath = process.argv[1];
const isDirectRun =
  entryPath !== undefined && import.meta.url === pathToFileURL(entryPath).href;

if (isDirectRun) {
  void main().catch((error: unknown) => {
    reportCliError(error);
    process.exitCode = 1;
  });
}
