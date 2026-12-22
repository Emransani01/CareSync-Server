/**
 * Provider-neutral image upload boundary for public profile images.
 *
 * Implementations send image bytes to an external image host and return only
 * the resulting public URL. Provider credentials are server-side configuration
 * and must never appear in returned values.
 */
export interface ImageUploadInput {
  bytes: Buffer;
  mimeType: "image/jpeg" | "image/png" | "image/webp";
}

export interface ImageUploadResult {
  url: string;
}

export interface ImageUploader {
  readonly providerName: string;
  uploadImage(input: ImageUploadInput): Promise<ImageUploadResult>;
}

/** True only for absolute http(s) URLs without embedded credentials. */
export function isPublicImageUrl(value: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return (
    (parsed.protocol === "https:" || parsed.protocol === "http:") &&
    parsed.username === "" &&
    parsed.password === ""
  );
}
