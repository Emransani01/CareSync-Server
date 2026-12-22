import { z } from "zod";

import { personNameSchema } from "./auth.schemas.js";
import {
  avatarUrlSchema,
  bioSchema,
  phoneSchema,
} from "./profileFields.js";

export { avatarUrlSchema, bioSchema, phoneSchema };

/**
 * Patient self-service profile update. Only personal profile fields are
 * accepted; role, account status, email, and verification fields are rejected
 * by `.strict()`. `null` explicitly clears an optional field.
 */
export const patientProfileUpdateSchema = z
  .object({
    name: personNameSchema.optional(),
    phone: phoneSchema.nullable().optional(),
    bio: bioSchema.nullable().optional(),
    avatarUrl: avatarUrlSchema.nullable().optional(),
  })
  .strict()
  .refine(
    (value) => Object.keys(value).length > 0,
    "At least one profile field must be provided.",
  );

export type PatientProfileUpdateInput = z.infer<
  typeof patientProfileUpdateSchema
>;
