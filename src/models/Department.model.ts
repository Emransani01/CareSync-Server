import { Schema, type HydratedDocument } from "mongoose";

import { COLLECTION_NAMES } from "./shared/collectionNames.js";
import { registerModel } from "./shared/registerModel.js";
import {
  applyModelConventions,
  MODEL_SCHEMA_OPTIONS,
} from "./shared/schema.js";
import { normalizeSlugSetter, SLUG_PATTERN } from "./shared/slug.js";

export const DEPARTMENT_MODEL_NAME = "Department" as const;

export const DEPARTMENT_NAME_MAX_LENGTH = 100;
export const DEPARTMENT_SLUG_MAX_LENGTH = 100;
export const DEPARTMENT_DESCRIPTION_MAX_LENGTH = 2000;
export const DEPARTMENT_ICON_MAX_LENGTH = 100;

export interface DepartmentFields {
  name: string;
  slug: string;
  description?: string;
  icon?: string;
  /** Inactive departments stay stored but are hidden from public discovery. */
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const departmentSchema = new Schema<DepartmentFields>(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: DEPARTMENT_NAME_MAX_LENGTH,
    },
    slug: {
      type: String,
      required: true,
      set: normalizeSlugSetter,
      lowercase: true,
      match: [SLUG_PATTERN, "slug must be lowercase kebab-case"],
      maxlength: DEPARTMENT_SLUG_MAX_LENGTH,
    },
    description: {
      type: String,
      trim: true,
      maxlength: DEPARTMENT_DESCRIPTION_MAX_LENGTH,
    },
    icon: {
      type: String,
      trim: true,
      maxlength: DEPARTMENT_ICON_MAX_LENGTH,
    },
    isActive: {
      type: Boolean,
      default: true,
      required: true,
    },
  },
  MODEL_SCHEMA_OPTIONS,
);

applyModelConventions(departmentSchema);

// Department names are normalized with trim only, so case-insensitive
// uniqueness is enforced by the index collation.
departmentSchema.index(
  { name: 1 },
  {
    unique: true,
    name: "uniq_departments_name",
    collation: { locale: "en", strength: 2 },
  },
);

// Slugs are stored lowercased by the schema setter.
departmentSchema.index(
  { slug: 1 },
  { unique: true, name: "uniq_departments_slug" },
);

export const Department = registerModel<DepartmentFields>(
  DEPARTMENT_MODEL_NAME,
  COLLECTION_NAMES.departments,
  departmentSchema,
);

export type DepartmentDocument = HydratedDocument<DepartmentFields>;
