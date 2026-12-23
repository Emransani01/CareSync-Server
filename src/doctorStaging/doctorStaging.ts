import { z } from "zod";

import {
  districtBelongsToDivision,
  DISTRICT_SLUGS,
  DIVISION_SLUGS,
} from "../locations/bangladeshLocations.js";
import {
  isValidNormalizedBmdcRegistrationNumber,
  normalizeBmdcRegistrationNumber,
} from "../operators/bmdcRegistration.js";

export const DOCTOR_STAGING_MAX_RECORDS = 500;
export const DOCTOR_STAGING_MAX_SOURCE_REFERENCES = 12;

const STAGING_SOURCE_TYPES = [
  "bmdc_public_resource",
  "government_facility_registry",
  "hospital_website",
  "medical_college_website",
  "clinic_website",
  "doctor_submitted",
  "other_institutional",
] as const;

const INSTITUTIONAL_AFFILIATION_SOURCE_TYPES = new Set<string>([
  "hospital_website",
  "medical_college_website",
  "clinic_website",
]);

const sourceUrlSchema = z
  .string()
  .url()
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        url.protocol === "https:" &&
        url.username.length === 0 &&
        url.password.length === 0
      );
    } catch {
      return false;
    }
  }, "Source URLs must be HTTPS URLs without embedded credentials.");

const timestampSchema = z.iso.datetime({ offset: true });

const sourceReferenceSchema = z
  .object({
    sourceType: z.enum(STAGING_SOURCE_TYPES),
    sourceUrl: sourceUrlSchema,
    checkedAt: timestampSchema,
    locator: z.string().trim().min(1).max(200),
  })
  .strict();

const textSchema = (max: number) => z.string().trim().min(1).max(max);

function sourcedValueSchema<T extends z.ZodType>(valueSchema: T) {
  return z
    .object({
      value: valueSchema,
      evidence: z
        .array(sourceReferenceSchema)
        .min(1)
        .max(DOCTOR_STAGING_MAX_SOURCE_REFERENCES),
    })
    .strict();
}

const uniqueTextList = (maxCount: number, maxLength: number) =>
  z
    .array(textSchema(maxLength))
    .min(1)
    .max(maxCount)
    .refine(
      (items) =>
        new Set(items.map((item) => item.normalize("NFKC").toLowerCase())).size ===
        items.length,
      "Values must be unique after normalization.",
    );

const divisionSlugSchema = z.enum(DIVISION_SLUGS);
const districtSlugSchema = z.enum(DISTRICT_SLUGS);

const workplaceSchema = z
  .object({
    name: sourcedValueSchema(textSchema(160)).optional(),
    address: sourcedValueSchema(textSchema(300)).optional(),
    city: sourcedValueSchema(textSchema(100)).optional(),
    divisionSlug: sourcedValueSchema(divisionSlugSchema).optional(),
    districtSlug: sourcedValueSchema(districtSlugSchema).optional(),
    coordinates: sourcedValueSchema(
      z.tuple([
        z.number().finite().min(-180).max(180),
        z.number().finite().min(-90).max(90),
      ]),
    ).optional(),
    affiliationEvidence: z
      .array(sourceReferenceSchema)
      .min(1)
      .max(DOCTOR_STAGING_MAX_SOURCE_REFERENCES),
  })
  .strict()
  .superRefine((workplace, context) => {
    if (
      workplace.divisionSlug &&
      workplace.districtSlug &&
      !districtBelongsToDivision(
        workplace.districtSlug.value,
        workplace.divisionSlug.value,
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["districtSlug"],
        message: "The district must belong to the selected division.",
      });
    }
    if (
      !workplace.affiliationEvidence.some((reference) =>
        INSTITUTIONAL_AFFILIATION_SOURCE_TYPES.has(reference.sourceType),
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["affiliationEvidence"],
        message:
          "At least one official hospital, medical college, or clinic source is required for a workplace affiliation claim.",
      });
    }
  });

const candidateSchema = z
  .object({
    candidateKey: z.string().regex(/^candidate-[a-z0-9]{8,32}$/),
    name: sourcedValueSchema(textSchema(160)).optional(),
    professionalTitle: sourcedValueSchema(textSchema(100)).optional(),
    qualifications: sourcedValueSchema(uniqueTextList(20, 200)).optional(),
    specializations: sourcedValueSchema(uniqueTextList(10, 100)).optional(),
    departmentSlug: sourcedValueSchema(
      z.string().trim().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(100),
    ).optional(),
    bmdcRegistrationNumber: sourcedValueSchema(
      z
        .string()
        .trim()
        .min(4)
        .max(128)
        .regex(/^[A-Za-z0-9][A-Za-z0-9\s\-_./]*[A-Za-z0-9]$/)
        .refine(
          (value) =>
            isValidNormalizedBmdcRegistrationNumber(
              normalizeBmdcRegistrationNumber(value),
            ),
          "The normalized BM&DC registration number is invalid.",
        ),
    ).optional(),
    workplaces: z.array(workplaceSchema).max(20).optional(),
    consultation: z
      .object({
        feePoisha: sourcedValueSchema(z.number().int().min(0)).optional(),
        modes: sourcedValueSchema(
          z.array(z.enum(["in_person", "online"])).min(1).max(2),
        ).optional(),
        bookingUrl: sourcedValueSchema(sourceUrlSchema).optional(),
      })
      .strict()
      .optional(),
    sourceConflicts: z
      .array(
        z
          .object({
            field: z.enum([
              "name",
              "professionalTitle",
              "qualifications",
              "specializations",
              "departmentSlug",
              "bmdcRegistrationNumber",
              "workplace.name",
              "workplace.address",
              "workplace.city",
              "workplace.divisionSlug",
              "workplace.districtSlug",
              "workplace.coordinates",
              "workplace.affiliation",
              "consultation.feePoisha",
              "consultation.modes",
              "consultation.bookingUrl",
            ]),
            evidence: z
              .array(sourceReferenceSchema)
              .min(2)
              .max(DOCTOR_STAGING_MAX_SOURCE_REFERENCES),
          })
          .strict(),
      )
      .max(50)
      .optional(),
  })
  .strict();

const batchEnvelopeSchema = z
  .object({
    schemaVersion: z.literal(1),
    batchKey: z.string().regex(/^batch-[a-z0-9]{8,32}$/),
    records: z.array(z.unknown()).min(1).max(DOCTOR_STAGING_MAX_RECORDS),
  })
  .strict();

const SAFE_PATH_SEGMENTS = new Set([
  "schemaVersion",
  "batchKey",
  "records",
  "candidateKey",
  "name",
  "professionalTitle",
  "qualifications",
  "specializations",
  "departmentSlug",
  "bmdcRegistrationNumber",
  "workplaces",
  "consultation",
  "feePoisha",
  "modes",
  "bookingUrl",
  "value",
  "evidence",
  "sourceType",
  "sourceUrl",
  "checkedAt",
  "locator",
  "address",
  "city",
  "divisionSlug",
  "districtSlug",
  "coordinates",
  "affiliationEvidence",
  "sourceConflicts",
  "field",
]);

export interface DoctorStagingValidationError {
  recordIndex: number | null;
  path: string;
  code: string;
}

export interface DoctorStagingConflict {
  code:
    | "DUPLICATE_REGISTRATION_NUMBER"
    | "POSSIBLE_DUPLICATE_NAME_AFFILIATION"
    | "SOURCE_CLAIM_CONFLICT";
  severity: "blocking" | "review_required";
  candidateKeys: string[];
  fieldPaths?: string[];
}

export interface DoctorStagingRecordReport {
  candidateKey: string;
  status: "blocked" | "incomplete" | "ready_for_manual_review";
  missingFields: string[];
  sourceClaimStatus: "source_reported" | "not_validated";
  internalReviewStatus: "not_reviewed";
  bmdcEvidenceStatus: "not_submitted" | "pending_separate_authoritative_review";
}

export interface DoctorStagingValidationReport {
  batchKey: string | null;
  structurallyValid: boolean;
  records: DoctorStagingRecordReport[];
  errors: DoctorStagingValidationError[];
  conflicts: DoctorStagingConflict[];
  databaseWrites: 0;
  publishableRecords: 0;
  note: "Validation only. Manual review and existing admin approval are required.";
}

function safePath(path: PropertyKey[]): string {
  const parts = path.map((part) => {
    if (typeof part === "number") {
      return `[${part}]`;
    }
    return SAFE_PATH_SEGMENTS.has(String(part)) ? String(part) : "[unknown-field]";
  });
  return parts.reduce((result, part) => {
    if (part.startsWith("[")) {
      return `${result}${part}`;
    }
    return result.length > 0 ? `${result}.${part}` : part;
  }, "");
}

function normalizedIdentity(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{P}\p{S}\s]/gu, "");
}

function normalizedRegistration(value: string): string {
  return normalizeBmdcRegistrationNumber(value);
}

function requiredFields(candidate: z.infer<typeof candidateSchema>): string[] {
  const missing: string[] = [];
  if (!candidate.name) missing.push("name");
  if (!candidate.professionalTitle) missing.push("professionalTitle");
  if (!candidate.qualifications) missing.push("qualifications");
  if (!candidate.specializations) missing.push("specializations");
  if (!candidate.departmentSlug) missing.push("departmentSlug");
  if (!candidate.bmdcRegistrationNumber) {
    missing.push("bmdcRegistrationNumber");
  }
  if (!candidate.workplaces || candidate.workplaces.length === 0) {
    missing.push("workplaces");
    return missing;
  }

  candidate.workplaces.forEach((workplace, index) => {
    for (const [field, value] of [
      ["name", workplace.name],
      ["address", workplace.address],
      ["city", workplace.city],
      ["divisionSlug", workplace.divisionSlug],
      ["districtSlug", workplace.districtSlug],
      ["coordinates", workplace.coordinates],
    ] as const) {
      if (!value) missing.push(`workplaces[${index}].${field}`);
    }
  });
  return missing;
}

function candidateEvidence(candidate: z.infer<typeof candidateSchema>) {
  const references = [
    candidate.name,
    candidate.professionalTitle,
    candidate.qualifications,
    candidate.specializations,
    candidate.departmentSlug,
    candidate.bmdcRegistrationNumber,
    ...(candidate.workplaces ?? []).flatMap((workplace) => [
      workplace.name,
      workplace.address,
      workplace.city,
      workplace.divisionSlug,
      workplace.districtSlug,
      workplace.coordinates,
      { evidence: workplace.affiliationEvidence },
    ]),
    candidate.consultation?.feePoisha,
    candidate.consultation?.modes,
    candidate.consultation?.bookingUrl,
    ...(candidate.sourceConflicts ?? []),
  ];
  return references.flatMap((reference) => reference?.evidence ?? []);
}

function candidateWorkplaceKeys(candidate: z.infer<typeof candidateSchema>): string[] {
  return (candidate.workplaces ?? [])
    .map((workplace) => workplace.name?.value)
    .filter((name): name is string => name !== undefined)
    .map(normalizedIdentity)
    .filter(Boolean);
}

/**
 * Validates manually collected, source-attributed staging records. It performs
 * no network access, database access, filesystem writes, publishing, or BM&DC
 * confirmation. Missing values and review status remain explicit in the report.
 */
export function validateDoctorStagingBatch(
  input: unknown,
  now: Date = new Date(),
): DoctorStagingValidationReport {
  const envelope = batchEnvelopeSchema.safeParse(input);
  const errors: DoctorStagingValidationError[] = [];
  const conflicts: DoctorStagingConflict[] = [];
  const records: DoctorStagingRecordReport[] = [];

  if (!envelope.success) {
    for (const issue of envelope.error.issues) {
      errors.push({
        recordIndex: null,
        path: safePath(issue.path),
        code: issue.code,
      });
    }
    return {
      batchKey: null,
      structurallyValid: false,
      records,
      errors,
      conflicts,
      databaseWrites: 0,
      publishableRecords: 0,
      note: "Validation only. Manual review and existing admin approval are required.",
    };
  }

  const validCandidates: Array<{
    index: number;
    candidate: z.infer<typeof candidateSchema>;
  }> = [];
  const recordKeys = new Map<string, number[]>();
  const failedRecordIndices = new Set<number>();

  envelope.data.records.forEach((rawCandidate, index) => {
    const parsed = candidateSchema.safeParse(rawCandidate);
    if (!parsed.success) {
      failedRecordIndices.add(index);
      for (const issue of parsed.error.issues) {
        errors.push({
          recordIndex: index,
          path: safePath(issue.path),
          code: issue.code,
        });
      }
      records.push({
        candidateKey: `row-${index + 1}`,
        status: "blocked",
        missingFields: [],
        sourceClaimStatus: "not_validated",
        internalReviewStatus: "not_reviewed",
        bmdcEvidenceStatus: "not_submitted",
      });
      return;
    }

    const candidate = parsed.data;
    validCandidates.push({ index, candidate });
    const keyIndices = recordKeys.get(candidate.candidateKey) ?? [];
    keyIndices.push(index);
    recordKeys.set(candidate.candidateKey, keyIndices);

    for (const reference of candidateEvidence(candidate)) {
      if (Date.parse(reference.checkedAt) > now.getTime()) {
        failedRecordIndices.add(index);
        errors.push({
          recordIndex: index,
          path: "source.checkedAt",
          code: "future_source_check_date",
        });
      }
    }

    if (candidate.sourceConflicts && candidate.sourceConflicts.length > 0) {
      failedRecordIndices.add(index);
      conflicts.push({
        code: "SOURCE_CLAIM_CONFLICT",
        severity: "blocking",
        candidateKeys: [candidate.candidateKey],
        fieldPaths: [
          ...new Set(candidate.sourceConflicts.map((conflict) => conflict.field)),
        ],
      });
      candidate.sourceConflicts.forEach((conflict, conflictIndex) => {
        errors.push({
          recordIndex: index,
          path: `sourceConflicts[${conflictIndex}]`,
          code: "source_claim_conflict_requires_manual_resolution",
        });
      });
    }

    const missingFields = requiredFields(candidate);
    records.push({
      candidateKey: candidate.candidateKey,
      status: "ready_for_manual_review",
      missingFields,
      sourceClaimStatus: "source_reported",
      internalReviewStatus: "not_reviewed",
      bmdcEvidenceStatus: candidate.bmdcRegistrationNumber
        ? "pending_separate_authoritative_review"
        : "not_submitted",
    });
  });

  for (const [candidateKey, indices] of recordKeys) {
    if (indices.length > 1) {
      conflicts.push({
        code: "POSSIBLE_DUPLICATE_NAME_AFFILIATION",
        severity: "blocking",
        candidateKeys: indices.map(() => candidateKey),
      });
      for (const index of indices) {
        failedRecordIndices.add(index);
        errors.push({
          recordIndex: index,
          path: "candidateKey",
          code: "duplicate_candidate_key",
        });
      }
    }
  }

  const registrations = new Map<string, typeof validCandidates>();
  for (const item of validCandidates) {
    const registration = item.candidate.bmdcRegistrationNumber?.value;
    if (!registration) continue;
    const normalized = normalizedRegistration(registration);
    const group = registrations.get(normalized) ?? [];
    group.push(item);
    registrations.set(normalized, group);
  }
  for (const group of registrations.values()) {
    if (group.length > 1) {
      const candidateKeys = group.map((item) => item.candidate.candidateKey);
      conflicts.push({
        code: "DUPLICATE_REGISTRATION_NUMBER",
        severity: "blocking",
        candidateKeys,
      });
      for (const item of group) {
        failedRecordIndices.add(item.index);
        errors.push({
          recordIndex: item.index,
          path: "bmdcRegistrationNumber",
          code: "duplicate_staged_registration_claim",
        });
      }
    }
  }

  for (let left = 0; left < validCandidates.length; left += 1) {
    for (let right = left + 1; right < validCandidates.length; right += 1) {
      const first = validCandidates[left]!;
      const second = validCandidates[right]!;
      const firstName = first.candidate.name?.value;
      const secondName = second.candidate.name?.value;
      if (
        !firstName ||
        !secondName ||
        normalizedIdentity(firstName) !== normalizedIdentity(secondName)
      ) {
        continue;
      }
      const firstWorkplaces = new Set(candidateWorkplaceKeys(first.candidate));
      const sharesWorkplace = candidateWorkplaceKeys(second.candidate).some(
        (key) => firstWorkplaces.has(key),
      );
      if (sharesWorkplace) {
        conflicts.push({
          code: "POSSIBLE_DUPLICATE_NAME_AFFILIATION",
          severity: "review_required",
          candidateKeys: [
            first.candidate.candidateKey,
            second.candidate.candidateKey,
          ],
        });
      }
    }
  }

  const blockingKeys = new Set(
    conflicts
      .filter((conflict) => conflict.severity === "blocking")
      .flatMap((conflict) => conflict.candidateKeys),
  );
  for (const [index, record] of records.entries()) {
    if (
      record.status === "blocked" ||
      failedRecordIndices.has(index) ||
      blockingKeys.has(record.candidateKey)
    ) {
      record.status = "blocked";
    } else if (record.missingFields.length > 0) {
      record.status = "incomplete";
    }
  }

  return {
    batchKey: envelope.data.batchKey,
    structurallyValid: errors.length === 0,
    records,
    errors,
    conflicts,
    databaseWrites: 0,
    publishableRecords: 0,
    note: "Validation only. Manual review and existing admin approval are required.",
  };
}
