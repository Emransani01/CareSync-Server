import { lstat, readFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { validateDoctorStagingBatch } from "../doctorStaging/doctorStaging.js";

const MAX_STAGING_FILE_BYTES = 5 * 1024 * 1024;
const STAGING_FILE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}\.json$/;

export async function main(args: readonly string[] = process.argv.slice(2)) {
  if (
    args.length !== 1 ||
    !STAGING_FILE_NAME_PATTERN.test(args[0] ?? "") ||
    basename(args[0] ?? "") !== args[0]
  ) {
    console.error(
      "Usage: npm run doctors:staging:validate -- <filename.json> (file must be inside server/.doctor-staging/).",
    );
    return 2;
  }

  const scriptDirectory = dirname(fileURLToPath(import.meta.url));
  const stagingDirectory = resolve(scriptDirectory, "../../.doctor-staging");
  const inputPath = resolve(stagingDirectory, args[0]);

  try {
    const metadata = await lstat(inputPath);
    if (
      !metadata.isFile() ||
      metadata.isSymbolicLink() ||
      metadata.size > MAX_STAGING_FILE_BYTES
    ) {
      console.error("Staging file is not a regular file or exceeds the size limit.");
      return 2;
    }

    const contents = await readFile(inputPath, "utf8");
    let input: unknown;
    try {
      input = JSON.parse(contents) as unknown;
    } catch {
      console.error("Staging file is not valid JSON; input values were not printed.");
      return 1;
    }

    const report = validateDoctorStagingBatch(input);
    console.log(JSON.stringify(report, null, 2));
    return report.structurallyValid &&
      report.records.every((record) => record.status === "ready_for_manual_review")
      ? 0
      : 1;
  } catch {
    console.error("Staging file could not be read; file contents were not printed.");
    return 1;
  }
}

const entryPath = process.argv[1];
const isDirectRun =
  entryPath !== undefined &&
  import.meta.url === pathToFileURL(entryPath).href;

if (isDirectRun) {
  void main().then((exitCode) => {
    process.exitCode = exitCode;
  });
}
