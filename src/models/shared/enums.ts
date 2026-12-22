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

export const FAVORITE_TARGET_TYPES = ["operator", "clinic"] as const;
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
] as const;
export type VerificationDocumentType =
  (typeof VERIFICATION_DOCUMENT_TYPES)[number];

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
