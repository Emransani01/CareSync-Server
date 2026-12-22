import { describe, expect, it } from "vitest";

import {
  DEFAULT_IMGBB_UPLOAD_URL,
  loadImgbbConfig,
} from "../src/config/imgbb.js";
import { AppError } from "../src/utils/appError.js";

function captureError(operation: () => unknown): AppError {
  try {
    operation();
  } catch (error) {
    if (error instanceof AppError) {
      return error;
    }
    throw error;
  }
  throw new Error("Expected operation to fail.");
}

describe("ImgBB configuration", () => {
  it("loads a trimmed API key and defaults the upload URL", () => {
    const config = loadImgbbConfig({
      IMGBB_API_KEY: "  synthetic-imgbb-key  ",
    });
    expect(config.apiKey).toBe("synthetic-imgbb-key");
    expect(config.uploadUrl).toBe(DEFAULT_IMGBB_UPLOAD_URL);
    expect(Object.isFrozen(config)).toBe(true);
  });

  it("accepts an explicit http(s) upload URL", () => {
    const config = loadImgbbConfig({
      IMGBB_API_KEY: "synthetic-imgbb-key",
      IMGBB_UPLOAD_URL: "https://uploads.example.test/1/upload",
    });
    expect(config.uploadUrl).toBe("https://uploads.example.test/1/upload");
  });

  it("fails closed without a key and never echoes configured values", () => {
    const missing = captureError(() => loadImgbbConfig({}));
    expect(missing).toMatchObject({
      statusCode: 500,
      code: "IMGBB_INVALID_CONFIGURATION",
    });
    expect(missing.message).toContain("IMGBB_API_KEY");
    expect(missing.message).not.toContain("synthetic-imgbb-key");

    const blank = captureError(() =>
      loadImgbbConfig({ IMGBB_API_KEY: "   " }),
    );
    expect(blank.code).toBe("IMGBB_INVALID_CONFIGURATION");
  });

  it("rejects invalid upload URLs without leaking the API key", () => {
    for (const uploadUrl of [
      "not-a-url",
      "ftp://uploads.example.test/upload",
      "https://user:secret@uploads.example.test/upload",
    ]) {
      const error = captureError(() =>
        loadImgbbConfig({
          IMGBB_API_KEY: "synthetic-imgbb-key",
          IMGBB_UPLOAD_URL: uploadUrl,
        }),
      );
      expect(error).toMatchObject({
        statusCode: 500,
        code: "IMGBB_INVALID_CONFIGURATION",
      });
      expect(error.message).toContain("IMGBB_UPLOAD_URL");
      expect(error.message).not.toContain("synthetic-imgbb-key");
    }
  });
});
