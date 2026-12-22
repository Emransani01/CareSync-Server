import { AppError } from "../utils/appError.js";

export function imageUploadRejected(
  path: string,
  message: string,
): AppError {
  return new AppError(400, "IMAGE_UPLOAD_REJECTED", "Image upload was rejected.", [
    { path, code: "custom", message },
  ]);
}

export function imageUploadFailed(): AppError {
  return new AppError(
    502,
    "IMAGE_UPLOAD_FAILED",
    "The image could not be uploaded. Please try again later.",
  );
}
