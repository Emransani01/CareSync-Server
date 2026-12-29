/**
 * Approved core enum values shared across models.
 *
 * Domain-specific statuses must only be added here when the corresponding
 * model is approved for implementation. Do not duplicate these arrays in
 * individual schemas.
 */
export const USER_ROLES = ["admin", "operator", "patient"] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const ACCOUNT_STATUSES = ["active", "suspended"] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

/**
 * Verification lifecycle for operator profiles and clinics.
 *
 * Verification decisions are made by future admin-only workflows; the model
 * only constrains the stored status value.
 */
export const VERIFICATION_STATUSES = [
  "pending",
  "verified",
  "rejected",
] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

/** Directory classification is separate from CareSync credential review. */
export const DOCTOR_DIRECTORY_RECORD_TYPES = ["demo", "real"] as const;
export type DoctorDirectoryRecordType =
  (typeof DOCTOR_DIRECTORY_RECORD_TYPES)[number];

export const DOCTOR_DIRECTORY_REVIEW_STATUSES = [
  "not_required",
  "pending",
  "approved",
  "rejected",
] as const;
export type DoctorDirectoryReviewStatus =
  (typeof DOCTOR_DIRECTORY_REVIEW_STATUSES)[number];

export const PROFILE_PROVENANCE_FIELDS = [
  "name",
  "professionalTitle",
  "bio",
  "qualifications",
  "experienceYears",
  "departmentId",
  "specialtyDepartmentIds",
  "clinicAffiliations",
] as const;
export type ProfileProvenanceField =
  (typeof PROFILE_PROVENANCE_FIELDS)[number];

export const PROFILE_PROVENANCE_SOURCE_TYPES = [
  "bmdc_public_resource",
  "government_facility_registry",
  "hospital_website",
  "medical_college_website",
  "clinic_website",
  "doctor_submitted",
  "other_institutional",
] as const;
export type ProfileProvenanceSourceType =
  (typeof PROFILE_PROVENANCE_SOURCE_TYPES)[number];

export const PROFILE_PROVENANCE_REVIEW_STATUSES = [
  "pending",
  "accepted",
  "rejected",
  "conflict",
  "stale",
] as const;
export type ProfileProvenanceReviewStatus =
  (typeof PROFILE_PROVENANCE_REVIEW_STATUSES)[number];

/** Freshness policy for publicly approved profile claims. */
export const PROFILE_PROVENANCE_STALE_AFTER_DAYS = 365;

export const CONSULTATION_MODES = ["online", "in_person"] as const;
export type ConsultationMode = (typeof CONSULTATION_MODES)[number];

export const SLOT_STATUSES = [
  "available",
  "held",
  "booked",
  "cancelled",
] as const;
export type SlotStatus = (typeof SLOT_STATUSES)[number];

export const APPOINTMENT_STATUSES = [
  "pending",
  "confirmed",
  "in_progress",
  "completed",
  "cancelled",
] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

/**
 * Persisted patient attendance for an appointment. This is independent of the
 * appointment progress status and is set explicitly by the authorized
 * operator; it is never derived from `status`.
 */
export const ATTENDANCE_STATUSES = [
  "not_marked",
  "present",
  "absent",
] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

/**
 * Appointment statuses that continue to occupy a Slot. Cancelled appointments
 * are excluded so a cancelled booking does not permanently block the slot.
 */
export const ACTIVE_APPOINTMENT_STATUSES = [
  "pending",
  "confirmed",
  "in_progress",
] as const satisfies readonly AppointmentStatus[];

export const PAYMENT_METHODS = [
  "stripe",
  "sslcommerz",
  "pay_at_clinic",
] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/**
 * Online (hold-based) payment methods. `sslcommerz` is retained for
 * compatibility with pre-migration payment records; all new online payments
 * are created with the `stripe` method.
 */
export const ONLINE_PAYMENT_METHODS = ["stripe", "sslcommerz"] as const;

export function isOnlinePaymentMethod(method: PaymentMethod): boolean {
  return method === "stripe" || method === "sslcommerz";
}

export const PAYMENT_STATUSES = [
  "pending",
  "paid",
  "failed",
  "cancelled",
  "partially_refunded",
  "refunded",
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const REFUND_STATUSES = [
  "pending",
  "processing",
  "completed",
  "failed",
  "cancelled",
] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];

export const REVIEW_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "deleted",
] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

export const FAVORITE_TARGET_TYPES = ["operator", "clinic", "doctor"] as const;
export type FavoriteTargetType = (typeof FAVORITE_TARGET_TYPES)[number];

export const NOTIFICATION_TYPES = [
  "appointment",
  "payment",
  "refund",
  "support",
  "account",
  "system",
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const SUPPORT_TICKET_STATUSES = [
  "open",
  "in_progress",
  "resolved",
  "closed",
] as const;
export type SupportTicketStatus = (typeof SUPPORT_TICKET_STATUSES)[number];

export const SUPPORT_TICKET_PRIORITIES = [
  "low",
  "medium",
  "high",
  "urgent",
] as const;
export type SupportTicketPriority = (typeof SUPPORT_TICKET_PRIORITIES)[number];

export const MEDICAL_DOCUMENT_TYPES = [
  "license",
  "certificate",
  "prescription",
  "lab_report",
  "medical_record",
  "other",
] as const;
export type MedicalDocumentType = (typeof MEDICAL_DOCUMENT_TYPES)[number];

export const VERIFICATION_DOCUMENT_TYPES = [
  "medical_license",
  "degree_certificate",
  "government_id",
  "clinic_affiliation_proof",
  "other",
  "bmdc_registration_certificate",
  "bmdc_verification_letter",
  "bmdc_official_portal_record",
] as const;
export type VerificationDocumentType =
  (typeof VERIFICATION_DOCUMENT_TYPES)[number];

/**
 * BM&DC registration review lifecycle, stored on the existing OperatorProfile.
 *
 * This is deliberately separate from `VERIFICATION_STATUSES`: CareSync's
 * internal verification review and any statement about authoritative BM&DC
 * evidence are distinct facts. `officially_confirmed` means an admin reviewed
 * authoritative BM&DC-issued evidence; it is NOT a confirmation issued by
 * BM&DC and CareSync is not BM&DC's official verification service.
 */
export const BMDC_CONFIRMATION_STATUSES = [
  "not_submitted",
  "pending",
  "internally_reviewed",
  "officially_confirmed",
  "rejected",
] as const;
export type BmdcConfirmationStatus =
  (typeof BMDC_CONFIRMATION_STATUSES)[number];

export const BMDC_EVIDENCE_SOURCES = [
  "operator_upload",
  "bmdc_official_document",
  "bmdc_official_portal",
] as const;
export type BmdcEvidenceSource = (typeof BMDC_EVIDENCE_SOURCES)[number];

export const BMDC_EVIDENCE_TYPES = [
  "registration_certificate",
  "verification_letter",
  "official_portal_record",
  "other",
] as const;
export type BmdcEvidenceType = (typeof BMDC_EVIDENCE_TYPES)[number];

export const CLINICAL_RECORD_TYPES = [
  "medical_history",
  "symptom_log",
] as const;
export type ClinicalRecordType = (typeof CLINICAL_RECORD_TYPES)[number];

export const SYMPTOM_SEVERITIES = ["mild", "moderate", "severe"] as const;
export type SymptomSeverity = (typeof SYMPTOM_SEVERITIES)[number];

export const AI_MESSAGE_ROLES = ["user", "assistant", "system"] as const;
export type AIMessageRole = (typeof AI_MESSAGE_ROLES)[number];

export const AUDIT_ACTOR_TYPES = ["user", "system"] as const;
export type AuditActorType = (typeof AUDIT_ACTOR_TYPES)[number];
