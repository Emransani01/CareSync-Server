import { readFile, readdir, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { loadImgbbConfig } from "../../config/imgbb.js";
import { ImgbbImageUploader } from "../../uploads/imgbbImageUploader.js";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const EXPECTED_COUNT = 12;

type ManifestEntry = { file: string; url: string };

function isJpeg(bytes: Buffer): boolean {
  return (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  );
}

async function readManifest(filePath: string): Promise<ManifestEntry[]> {
  try {
    const raw = await readFile(filePath, "utf8");
    const parsed: unknown = JSON.parse(raw);

    if (!Array.isArray(parsed)) {
      throw new Error("Existing manifest must contain a JSON array.");
    }

    return parsed.map((item): ManifestEntry => {
      if (
        typeof item !== "object" ||
        item === null ||
        !("file" in item) ||
        !("url" in item) ||
        typeof item.file !== "string" ||
        typeof item.url !== "string" ||
        !/^doctor-(0[1-9]|1[0-2])\.jpg$/i.test(item.file) ||
        !/^https?:\/\//i.test(item.url)
      ) {
        throw new Error("Existing manifest contains an invalid entry.");
      }
      return { file: item.file, url: item.url };
    });
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return [];
    }
    throw error;
  }
}

async function saveManifest(
  filePath: string,
  manifest: ManifestEntry[],
): Promise<void> {
  const temporaryPath = `${filePath}.tmp`;
  await writeFile(temporaryPath, JSON.stringify(manifest, null, 2), "utf8");
  await writeFile(filePath, JSON.stringify(manifest, null, 2), "utf8");
  await import("node:fs/promises").then(({ unlink }) =>
    unlink(temporaryPath).catch(() => undefined),
  );
}

async function main(): Promise<void> {
  const inputDir = path.resolve(
    process.argv[2] ?? "./src/scripts/demoDoctorImages",
  );
  const outputFile = path.resolve(
    process.argv[3] ?? "./tmp/demo-doctor-image-manifest.json",
  );

  const names = (await readdir(inputDir))
    .filter((name) => /^doctor-(0[1-9]|1[0-2])\.jpg$/i.test(name))
    .sort();

  if (names.length !== EXPECTED_COUNT) {
    throw new Error(
      `Expected exactly ${EXPECTED_COUNT} doctor JPG files in ${inputDir}; found ${names.length}.`,
    );
  }

  await mkdir(path.dirname(outputFile), { recursive: true });
  const manifest = await readManifest(outputFile);
  const completed = new Set(manifest.map((entry) => entry.file.toLowerCase()));

  if (manifest.length > EXPECTED_COUNT) {
    throw new Error("Manifest contains more entries than expected.");
  }

  const uploader = new ImgbbImageUploader({
    getConfig: () => loadImgbbConfig(),
  });

  for (const file of names) {
    if (completed.has(file.toLowerCase())) {
      process.stdout.write(`Skipped ${file}; already in manifest.\n`);
      continue;
    }

    const bytes = await readFile(path.join(inputDir, file));

    if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) {
      throw new Error(`${file} must be between 1 byte and 5 MB.`);
    }
    if (!isJpeg(bytes)) {
      throw new Error(`${file} is not a valid JPEG file.`);
    }

    const result = await uploader.uploadImage({
      bytes,
      mimeType: "image/jpeg",
    });

    manifest.push({ file, url: result.url });
    await saveManifest(outputFile, manifest);
    completed.add(file.toLowerCase());
    process.stdout.write(`Uploaded ${file} (${manifest.length}/${EXPECTED_COUNT})\n`);
  }

  process.stdout.write(`Manifest saved: ${outputFile}\n`);
  process.stdout.write("Image upload step complete. No database records were changed.\n");
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown error";
  process.stderr.write(`Demo image upload failed: ${message}\n`);
  process.exitCode = 1;
});
