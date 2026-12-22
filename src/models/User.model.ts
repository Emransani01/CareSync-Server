import { Schema, type HydratedDocument } from "mongoose";

import { COLLECTION_NAMES } from "./shared/collectionNames.js";
import {
  ACCOUNT_STATUSES,
  USER_ROLES,
  type AccountStatus,
  type UserRole,
} from "./shared/enums.js";
import { registerModel } from "./shared/registerModel.js";
import {
  applyModelConventions,
  MODEL_SCHEMA_OPTIONS,
} from "./shared/schema.js";

export const USER_MODEL_NAME = "User" as const;
export const USER_PHONE_MAX_LENGTH = 30;
export const USER_BIO_MAX_LENGTH = 1000;
export const USER_AVATAR_URL_MAX_LENGTH = 2048;

export function isValidUserPhone(value: string): boolean {
  if (value.length === 0 || value.length > USER_PHONE_MAX_LENGTH) {
    return false;
  }
  if (!/^\+?[0-9()\-\s]+$/.test(value)) {
    return false;
  }
  const digits = value.replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 15;
}

/**
 * Trims surrounding whitespace and lowercases an email address before it is
 * persisted. Stored email values are already normalized, so the unique index
 * does not need a case-insensitive collation.
 */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function normalizeEmailSetter(value: unknown): unknown {
  return typeof value === "string" ? normalizeEmail(value) : value;
}

export interface UserFields {
  name: string;
  email: string;
  passwordHash?: string;
  googleId?: string;
  role: UserRole;
  status: AccountStatus;
  emailVerified: boolean;
  emailVerifiedAt?: Date;
  avatarUrl?: string;
  phone?: string;
  bio?: string;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<UserFields>(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    email: {
      type: String,
      required: true,
      set: normalizeEmailSetter,
    },
    // Optional because Google-only accounts may not have a password.
    // Never store plaintext passwords here; future auth must store Argon2id hashes.
    passwordHash: {
      type: String,
      select: false,
    },
    // Optional Google identity. Uniqueness is enforced by the partial unique
    // index below, which ignores documents without a string googleId.
    googleId: {
      type: String,
      trim: true,
    },
    role: {
      type: String,
      enum: [...USER_ROLES],
      default: "patient",
      required: true,
    },
    status: {
      type: String,
      enum: [...ACCOUNT_STATUSES],
      default: "active",
      required: true,
    },
    emailVerified: {
      type: Boolean,
      default: false,
      required: true,
    },
    emailVerifiedAt: {
      type: Date,
    },
    avatarUrl: {
      type: String,
      trim: true,
      maxlength: USER_AVATAR_URL_MAX_LENGTH,
    },
    phone: {
      type: String,
      trim: true,
      maxlength: USER_PHONE_MAX_LENGTH,
      validate: {
        validator: (value: string) => isValidUserPhone(value),
        message: "phone must be a valid phone number",
      },
    },
    bio: {
      type: String,
      trim: true,
      maxlength: USER_BIO_MAX_LENGTH,
    },
  },
  MODEL_SCHEMA_OPTIONS,
);

applyModelConventions(userSchema, {
  sensitiveFields: ["passwordHash"],
});

// Normalized lowercase storage makes a plain unique index sufficient.
userSchema.index(
  { email: 1 },
  { unique: true, name: "uniq_users_email" },
);

// Partial unique index allows multiple users without a googleId while
// enforcing uniqueness for every present string Google identity.
userSchema.index(
  { googleId: 1 },
  {
    unique: true,
    name: "uniq_users_google_id",
    partialFilterExpression: { googleId: { $type: "string" } },
  },
);

export const User = registerModel<UserFields>(
  USER_MODEL_NAME,
  COLLECTION_NAMES.users,
  userSchema,
);

export type UserDocument = HydratedDocument<UserFields>;
