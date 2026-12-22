import { Schema, Types } from "mongoose";

export type ObjectIdReference = Types.ObjectId;

/**
 * Reusable Mongoose reference field convention.
 *
 * Indexes are intentionally not implied by this helper: each model must
 * declare its indexes explicitly using the approved index policy.
 */
export function objectIdRef(ref: string, required = true) {
  return {
    type: Schema.Types.ObjectId,
    ref,
    required,
  } as const;
}

export function isObjectId(value: unknown): value is Types.ObjectId {
  return value instanceof Types.ObjectId;
}
