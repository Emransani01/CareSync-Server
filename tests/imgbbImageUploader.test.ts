import { describe, expect, it } from "vitest";

import type { ImgbbConfig } from "../src/config/imgbb.js";
import { ImgbbImageUploader } from "../src/uploads/imgbbImageUploader.js";
import { AppError } from "../src/utils/appError.js";

const CONFIG: ImgbbConfig = Object.freeze({
  apiKey: "SENTINEL-IMGBB-KEY",
  uploadUrl: "https://uploads.example.test/1/upload",
});

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00,
]);

interface FetchCall {
  url: string;
  init?: RequestInit;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function uploaderWith(
  response: Response | Error,
  calls: FetchCall[] = [],
): ImgbbImageUploader {
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), ...(init ? { init } : {}) });
    if (response instanceof Error) {
      throw response;
    }
    return response;
  }) as typeof fetch;
  return new ImgbbImageUploader({
    getConfig: () => CONFIG,
    fetchImpl,
  });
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

describe("ImgbbImageUploader", () => {
  it("posts the image as form data and returns only the public URL", async () => {
    const calls: FetchCall[] = [];
    const uploader = uploaderWith(
      jsonResponse({
        success: true,
        data: { url: "https://i.ibb.co/abc/avatar.png" },
      }),
      calls,
    );

    const result = await uploader.uploadImage({
      bytes: PNG_BYTES,
      mimeType: "image/png",
    });

    expect(result).toEqual({ url: "https://i.ibb.co/abc/avatar.png" });
    expect(JSON.stringify(result)).not.toContain(CONFIG.apiKey);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(CONFIG.uploadUrl);
    expect(calls[0]?.init?.method).toBe("POST");
    const body = new URLSearchParams(String(calls[0]?.init?.body));
    expect(body.get("key")).toBe(CONFIG.apiKey);
    expect(body.get("image")).toBe(PNG_BYTES.toString("base64"));
    expect(calls[0]?.url).not.toContain(CONFIG.apiKey);
  });

  it("accepts display_url when url is absent", async () => {
    const uploader = uploaderWith(
      jsonResponse({
        success: true,
        data: { display_url: "https://i.ibb.co/abc/display.png" },
      }),
    );
    await expect(
      uploader.uploadImage({ bytes: PNG_BYTES, mimeType: "image/png" }),
    ).resolves.toEqual({ url: "https://i.ibb.co/abc/display.png" });
  });

  it("maps provider failures to a generic upload error without leaking the key", async () => {
    for (const response of [
      jsonResponse({ success: false, error: { message: "bad key" } }),
      jsonResponse({ success: true, data: {} }),
      jsonResponse({ success: true, data: { url: "javascript:alert(1)" } }),
      jsonResponse({ success: true, data: { url: "https://user:pass@x.test/a" } }),
      jsonResponse({}, 500),
      new Response("not-json", { status: 200 }),
      new Error(`network failure with ${CONFIG.apiKey}`),
    ]) {
      const error = await captureAppError(
        uploaderWith(response).uploadImage({
          bytes: PNG_BYTES,
          mimeType: "image/png",
        }),
      );
      expect(error).toMatchObject({
        statusCode: 502,
        code: "IMAGE_UPLOAD_FAILED",
      });
      expect(error.message).not.toContain(CONFIG.apiKey);
      expect(error.message).not.toContain("network failure");
    }
  });

  it("propagates configuration errors from the lazy loader", async () => {
    const uploader = new ImgbbImageUploader({
      getConfig: () => {
        throw new AppError(
          500,
          "IMGBB_INVALID_CONFIGURATION",
          "Invalid ImgBB environment configuration: IMGBB_API_KEY: IMGBB_API_KEY is required",
        );
      },
      fetchImpl: (async () => jsonResponse({})) as typeof fetch,
    });
    await expect(
      uploader.uploadImage({ bytes: PNG_BYTES, mimeType: "image/png" }),
    ).rejects.toMatchObject({
      statusCode: 500,
      code: "IMGBB_INVALID_CONFIGURATION",
    });
  });
});
