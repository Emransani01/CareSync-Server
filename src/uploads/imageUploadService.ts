import { AppError } from "../utils/appError.js";
import { logger } from "../utils/logger.js";
import { parseWithZod } from "../utils/validation.js";
import {
  IMAGE_UPLOAD_MAX_BYTES,
  profileImageUploadSchema,
  type ProfileImageUploadInput,
} from "../validation/imageUpload.schemas.js";
import {
  imageUploadFailed,
  imageUploadRejected,
} from "./imageUploadErrors.js";
import { isPublicImageUrl, type ImageUploader } from "./imageUploader.js";

export interface ImageUploadServiceDependencies {
  uploader: ImageUploader;
  /** Persists the uploaded URL on the authenticated user's profile. */
  profiles: {
    updateAvatar(userId: string, avatarUrl: string): Promise<unknown>;
  };
}

export interface ProfileImageUploadResult {
  avatarUrl: string;
}

export class ImageUploadService {
  private readonly uploader: ImageUploader;
  private readonly profiles: ImageUploadServiceDependencies["profiles"];

  constructor(dependencies: ImageUploadServiceDependencies) {
    this.uploader = dependencies.uploader;
    this.profiles = dependencies.profiles;
  }

  private decodeContent(contentBase64: string): Buffer {
    const bytes = Buffer.from(contentBase64, "base64");
    if (bytes.length === 0) {
      throw imageUploadRejected(
        "contentBase64",
        "Image content must not be empty.",
      );
    }
    if (bytes.length > IMAGE_UPLOAD_MAX_BYTES) {
      throw imageUploadRejected(
        "contentBase64",
        "Image exceeds the maximum upload size.",
      );
    }
    if (bytes.toString("base64") !== contentBase64) {
      throw imageUploadRejected(
        "contentBase64",
        "contentBase64 must be canonical base64.",
      );
    }
    return bytes;
  }

  private assertContentMatchesMimeType(
    bytes: Buffer,
    mimeType: ProfileImageUploadInput["mimeType"],
  ): void {
    const matches = (() => {
      switch (mimeType) {
        case "image/jpeg":
          return (
            bytes.length >= 3 &&
            bytes[0] === 0xff &&
            bytes[1] === 0xd8 &&
            bytes[2] === 0xff
          );
        case "image/png":
          return (
            bytes.length >= 8 &&
            bytes
              .subarray(0, 8)
              .equals(
                Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
              )
          );
        case "image/webp":
          return (
            bytes.length >= 12 &&
            bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
            bytes.subarray(8, 12).toString("ascii") === "WEBP"
          );
        default:
          return false;
      }
    })();
    if (!matches) {
      throw imageUploadRejected(
        "contentBase64",
        "File content does not match the declared mimeType.",
      );
    }
  }

  async uploadProfileImage(
    userId: string,
    rawInput: unknown,
  ): Promise<ProfileImageUploadResult> {
    const input: ProfileImageUploadInput = parseWithZod(
      profileImageUploadSchema,
      rawInput,
    );
    const bytes = this.decodeContent(input.contentBase64);
    this.assertContentMatchesMimeType(bytes, input.mimeType);

    let url: string;
    try {
      const uploaded = await this.uploader.uploadImage({
        bytes,
        mimeType: input.mimeType,
      });
      if (!isPublicImageUrl(uploaded.url)) {
        throw imageUploadFailed();
      }
      url = uploaded.url;
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      logger.warn("Profile image upload provider failed", {
        provider: this.uploader.providerName,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
      throw imageUploadFailed();
    }

    await this.profiles.updateAvatar(userId, url);
    return { avatarUrl: url };
  }
}
