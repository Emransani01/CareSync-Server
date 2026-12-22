import { describe, expect, it } from "vitest";

import {
  IMAGE_UPLOAD_MAX_BYTES,
  IMAGE_UPLOAD_MAX_BASE64_LENGTH,
} from "../src/validation/imageUpload.schemas.js";
import { ImageUploadService } from "../src/uploads/imageUploadService.js";
import type {
  ImageUploadInput,
  ImageUploadResult,
  ImageUploader,
} from "../src/uploads/imageUploader.js";
import { AppError } from "../src/utils/appError.js";

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const WEBP_BYTES = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.from([0x1a, 0x00, 0x00, 0x00]),
  Buffer.from("WEBP"),
  Buffer.from("VP8 "),
]);

class FakeUploader implements ImageUploader {
  public readonly providerName = "fake-uploader";
  public readonly calls: ImageUploadInput[] = [];
  public result: ImageUploadResult = {
    url: "https://images.example.test/uploaded.png",
  };
  public failure: Error | undefined;

  async uploadImage(input: ImageUploadInput): Promise<ImageUploadResult> {
    this.calls.push(input);
    if (this.failure) {
      throw this.failure;
    }
    return this.result;
  }
}

function buildService(uploader = new FakeUploader()) {
  const persisted: Array<{ userId: string; avatarUrl: string }> = [];
  const service = new ImageUploadService({
    uploader,
    profiles: {
      async updateAvatar(userId, avatarUrl) {
        persisted.push({ userId, avatarUrl });
        return {};
      },
    },
  });
  return { service, uploader, persisted };
}

async function captureAppError(operation: Promise<unknown>): Promise<AppError> {
  try {
    await operation;
  } catch (error) {
    if (error instanceof AppError) {
      return error;
    }
    throw error;
  }
  throw new Error("Expected operation to fail.");
}

describe("ImageUploadService", () => {
  it("validates, uploads, and persists the returned URL for the user", async () => {
    const { service, uploader, persisted } = buildService();

    const result = await service.uploadProfileImage("user-1", {
      mimeType: " IMAGE/PNG ",
      contentBase64: PNG_BYTES.toString("base64"),
    });

    expect(result).toEqual({
      avatarUrl: "https://images.example.test/uploaded.png",
    });
    expect(uploader.calls).toHaveLength(1);
    expect(uploader.calls[0]?.mimeType).toBe("image/png");
    expect(uploader.calls[0]?.bytes.equals(PNG_BYTES)).toBe(true);
    expect(persisted).toEqual([
      { userId: "user-1", avatarUrl: "https://images.example.test/uploaded.png" },
    ]);
  });

  it("accepts jpeg and webp magic bytes", async () => {
    const { service, uploader } = buildService();
    await service.uploadProfileImage("user-1", {
      mimeType: "image/jpeg",
      contentBase64: JPEG_BYTES.toString("base64"),
    });
    await service.uploadProfileImage("user-1", {
      mimeType: "image/webp",
      contentBase64: WEBP_BYTES.toString("base64"),
    });
    expect(uploader.calls.map((call) => call.mimeType)).toEqual([
      "image/jpeg",
      "image/webp",
    ]);
  });

  it("rejects unsupported types and malformed base64 at the schema boundary", async () => {
    const { service, uploader } = buildService();
    for (const payload of [
      {},
      { mimeType: "image/gif", contentBase64: PNG_BYTES.toString("base64") },
      { mimeType: "application/pdf", contentBase64: PNG_BYTES.toString("base64") },
      { mimeType: "image/png", contentBase64: "" },
      { mimeType: "image/png", contentBase64: "not base64!" },
      {
        mimeType: "image/png",
        contentBase64: PNG_BYTES.toString("base64"),
        userId: "other-user",
      },
    ]) {
      const error = await captureAppError(
        service.uploadProfileImage("user-1", payload),
      );
      expect(error).toMatchObject({
        statusCode: 400,
        code: "VALIDATION_ERROR",
      });
    }
    expect(uploader.calls).toHaveLength(0);
  });

  it("rejects non-canonical base64, mismatched content, and oversized images", async () => {
    const { service, uploader, persisted } = buildService();

    const nonCanonical = await captureAppError(
      service.uploadProfileImage("user-1", {
        mimeType: "image/png",
        contentBase64: "AB==",
      }),
    );
    expect(nonCanonical).toMatchObject({
      statusCode: 400,
      code: "IMAGE_UPLOAD_REJECTED",
    });

    const mismatched = await captureAppError(
      service.uploadProfileImage("user-1", {
        mimeType: "image/png",
        contentBase64: JPEG_BYTES.toString("base64"),
      }),
    );
    expect(mismatched).toMatchObject({
      statusCode: 400,
      code: "IMAGE_UPLOAD_REJECTED",
    });

    const oversizedBytes = Buffer.alloc(IMAGE_UPLOAD_MAX_BYTES + 1);
    const oversizedBase64 = oversizedBytes.toString("base64");
    expect(oversizedBase64.length).toBeLessThanOrEqual(
      IMAGE_UPLOAD_MAX_BASE64_LENGTH,
    );
    const oversized = await captureAppError(
      service.uploadProfileImage("user-1", {
        mimeType: "image/png",
        contentBase64: oversizedBase64,
      }),
    );
    expect(oversized).toMatchObject({
      statusCode: 400,
      code: "IMAGE_UPLOAD_REJECTED",
    });

    expect(uploader.calls).toHaveLength(0);
    expect(persisted).toHaveLength(0);
  });

  it("maps provider failures to a generic error and never persists", async () => {
    const { service, uploader, persisted } = buildService();
    uploader.failure = new Error("provider exploded with SENTINEL-KEY");

    const error = await captureAppError(
      service.uploadProfileImage("user-1", {
        mimeType: "image/png",
        contentBase64: PNG_BYTES.toString("base64"),
      }),
    );
    expect(error).toMatchObject({
      statusCode: 502,
      code: "IMAGE_UPLOAD_FAILED",
    });
    expect(error.message).not.toContain("SENTINEL-KEY");
    expect(persisted).toHaveLength(0);
  });

  it("rejects a provider result without a safe URL and does not persist", async () => {
    const { service, uploader, persisted } = buildService();
    for (const url of ["", "javascript:alert(1)", "https://user:pass@x.test/a"]) {
      uploader.result = { url };
      const error = await captureAppError(
        service.uploadProfileImage("user-1", {
          mimeType: "image/png",
          contentBase64: PNG_BYTES.toString("base64"),
        }),
      );
      expect(error).toMatchObject({
        statusCode: 502,
        code: "IMAGE_UPLOAD_FAILED",
      });
    }
    expect(persisted).toHaveLength(0);
  });
});
