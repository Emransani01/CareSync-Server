/**
 * Explicit MongoDB collection names for all approved CareSync models.
 *
 * Model files must pass one of these names to `registerModel` instead of
 * relying on Mongoose's implicit pluralization.
 */
export const COLLECTION_NAMES = {
  users: "users",
  operatorProfiles: "operator_profiles",
  clinics: "clinics",
  departments: "departments",
  availabilityRules: "availability_rules",
  slots: "slots",
  scheduleLocks: "schedule_locks",
  appointments: "appointments",
  payments: "payments",
  paymentRecoveries: "payment_recoveries",
  refunds: "refunds",
  reviews: "reviews",
  favorites: "favorites",
  notifications: "notifications",
  supportTickets: "support_tickets",
  medicalDocuments: "medical_documents",
  verificationDocuments: "verification_documents",
  clinicalRecords: "clinical_records",
  prescriptions: "prescriptions",
  consultationNotes: "consultation_notes",
  refreshSessions: "refresh_sessions",
  aiConversations: "ai_conversations",
  auditLogs: "audit_logs",
  idempotencyRecords: "idempotency_records",
  doctorDirectoryImports: "doctor_directory_imports",
  doctorDirectoryCandidates: "doctor_directory_candidates",
} as const;

export type CollectionName =
  (typeof COLLECTION_NAMES)[keyof typeof COLLECTION_NAMES];
