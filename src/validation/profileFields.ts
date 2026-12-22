import { z } from "zod";

import {
  USER_AVATAR_URL_MAX_LENGTH,
  USER_BIO_MAX_LENGTH,
  USER_PHONE_MAX_LENGTH,
  isValidUserPhone,
} from "../models/User.model.js";

export const phoneSchema = z
  .string()
  .trim()
  .max(
    USER_PHONE_MAX_LENGTH,
    `Phone number must be at most ${USER_PHONE_MAX_LENGTH} characters.`,
  )
  .refine(isValidUserPhone, "Phone number is invalid.");

export const bioSchema = z
  .string()
  .trim()
  .max(
    USER_BIO_MAX_LENGTH,
    `Bio must be at most ${USER_BIO_MAX_LENGTH} characters.`,
  );

export const avatarUrlSchema = z
  .string()
  .trim()
  .min(1, "Profile image URL must not be empty.")
  .max(
    USER_AVATAR_URL_MAX_LENGTH,
    `Profile image URL must be at most ${USER_AVATAR_URL_MAX_LENGTH} characters.`,
  )
  .refine((value) => {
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
  }, "Profile image URL must be an http(s) URL without credentials.");
