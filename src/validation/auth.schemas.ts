import { z } from "zod";

import {
  getPasswordPolicyIssues,
  PASSWORD_MAX_LENGTH,
} from "../auth/password.js";
import { avatarUrlSchema } from "./profileFields.js";

export const OBJECT_ID_HEX_PATTERN = /^[a-f0-9]{24}$/i;

export const objectIdSchema = z
  .string()
  .trim()
  .regex(OBJECT_ID_HEX_PATTERN, "Must be a valid identifier.");

export const emailSchema = z
  .string()
  .trim()
  .min(1, "Email is required.")
  .max(254, "Email address is too long.")
  .email("Email address is invalid.")
  .transform((value) => value.toLowerCase());

export const passwordSchema = z
  .string()
  .max(PASSWORD_MAX_LENGTH, "Password is too long.")
  .superRefine((value, context) => {
    for (const issue of getPasswordPolicyIssues(value)) {
      context.addIssue({
        code: "custom",
        message: issue,
      });
    }
  });

export const personNameSchema = z
  .string()
  .trim()
  .min(1, "Name is required.")
  .max(120, "Name is too long.");

export const patientRegistrationSchema = z
  .object({
    name: personNameSchema,
    email: emailSchema,
    password: passwordSchema,
    avatarUrl: avatarUrlSchema.optional(),
  })
  .strict();

export const operatorRegistrationSchema = z
  .object({
    name: personNameSchema,
    email: emailSchema,
    password: passwordSchema,
    avatarUrl: avatarUrlSchema.optional(),
    licenseNumber: z
      .string()
      .trim()
      .min(1, "License number is required.")
      .max(100, "License number is too long."),
    departmentId: objectIdSchema,
    clinicIds: z.array(objectIdSchema).max(50).default([]),
  })
  .strict();

export const loginSchema = z
  .object({
    email: emailSchema,
    password: z
      .string()
      .min(1, "Password is required.")
      .max(PASSWORD_MAX_LENGTH, "Password is too long."),
  })
  .strict();

export type PatientRegistrationRequest = z.infer<
  typeof patientRegistrationSchema
>;
export type OperatorRegistrationRequest = z.infer<
  typeof operatorRegistrationSchema
>;
export type LoginRequest = z.infer<typeof loginSchema>;
