import { z } from "zod";

export const IMAGE_UPLOAD_MAX_BYTES = 5 * 1024 * 1024;
export const IMAGE_UPLOAD_MAX_BASE64_LENGTH =
  Math.ceil(IMAGE_UPLOAD_MAX_BYTES / 3) * 4 + 4;

export const ALLOWED_PROFILE_IMAGE_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

// Linear-time shape check; canonical padding is verified after decoding in the
// service (the full canonical round-trip is too expensive for a schema regex
// on multi-megabyte payloads).
const base64Pattern = /^[A-Za-z0-9+/]+={0,2}$/;

export const profileImageUploadSchema = z
  .object({
    mimeType: z
      .string()
      .trim()
      .toLowerCase()
      .pipe(z.enum(ALLOWED_PROFILE_IMAGE_MIME_TYPES)),
    contentBase64: z
      .string()
      .min(1, "contentBase64 must not be empty.")
      .max(
        IMAGE_UPLOAD_MAX_BASE64_LENGTH,
        "Image exceeds the maximum upload size.",
      )
      .regex(base64Pattern, "contentBase64 must be valid base64.")
      .refine(
        (value) => value.length % 4 === 0,
        "contentBase64 must be valid base64.",
      ),
  })
  .strict();

export type ProfileImageUploadInput = z.infer<
  typeof profileImageUploadSchema
>;
