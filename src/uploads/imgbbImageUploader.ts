import { z } from "zod";

import type { ImgbbConfig } from "../config/imgbb.js";
import { imageUploadFailed } from "./imageUploadErrors.js";
import {
  isPublicImageUrl,
  type ImageUploadInput,
  type ImageUploadResult,
  type ImageUploader,
} from "./imageUploader.js";

const imgbbResponseSchema = z.object({
  success: z.boolean(),
  data: z
    .object({
      url: z.string().optional(),
      display_url: z.string().optional(),
    })
    .optional(),
});

export interface ImgbbImageUploaderDependencies {
  /** Loaded lazily so a missing key only fails the upload request. */
  getConfig: () => ImgbbConfig;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * ImgBB image host adapter. The API key is sent only in the server-to-server
 * form body; it is never placed in the URL, logs, or returned result.
 */
export class ImgbbImageUploader implements ImageUploader {
  public readonly providerName = "imgbb";

  private readonly getConfig: () => ImgbbConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(dependencies: ImgbbImageUploaderDependencies) {
    this.getConfig = dependencies.getConfig;
    this.fetchImpl = dependencies.fetchImpl ?? fetch;
    this.timeoutMs = dependencies.timeoutMs ?? 10_000;
  }

  async uploadImage(input: ImageUploadInput): Promise<ImageUploadResult> {
    const config = this.getConfig();
    const body = new URLSearchParams({
      key: config.apiKey,
      image: input.bytes.toString("base64"),
    });

    let response: Response;
    try {
      response = await this.fetchImpl(config.uploadUrl, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
        },
        body: body.toString(),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw imageUploadFailed();
    }

    if (!response.ok) {
      throw imageUploadFailed();
    }

    let payload: z.infer<typeof imgbbResponseSchema>;
    try {
      payload = imgbbResponseSchema.parse(await response.json());
    } catch {
      throw imageUploadFailed();
    }

    const url = payload.data?.url ?? payload.data?.display_url;
    if (!payload.success || !url || !isPublicImageUrl(url)) {
      throw imageUploadFailed();
    }

    return { url };
  }
}
