import { AIConversation } from "../models/AIConversation.model.js";
import { Appointment } from "../models/Appointment.model.js";
import { AuditLog } from "../models/AuditLog.model.js";
import { AvailabilityRule } from "../models/AvailabilityRule.model.js";
import { Clinic } from "../models/Clinic.model.js";
import { ClinicalRecord } from "../models/ClinicalRecord.model.js";
import { ConsultationNote } from "../models/ConsultationNote.model.js";
import { Department } from "../models/Department.model.js";
import { Favorite } from "../models/Favorite.model.js";
import { IdempotencyRecord } from "../models/IdempotencyRecord.model.js";
import { MedicalDocument } from "../models/MedicalDocument.model.js";
import { Notification } from "../models/Notification.model.js";
import { OperatorProfile } from "../models/OperatorProfile.model.js";
import { Payment } from "../models/Payment.model.js";
import { PaymentRecovery } from "../models/PaymentRecovery.model.js";
import { Prescription } from "../models/Prescription.model.js";
import { RefreshSession } from "../models/RefreshSession.model.js";
import { Refund } from "../models/Refund.model.js";
import { Review } from "../models/Review.model.js";
import { ScheduleLock } from "../models/ScheduleLock.model.js";
import { Slot } from "../models/Slot.model.js";
import { SupportTicket } from "../models/SupportTicket.model.js";
import { User } from "../models/User.model.js";
import { VerificationDocument } from "../models/VerificationDocument.model.js";

/**
 * Explicit list of every CareSync Mongoose model that participates in the
 * reviewed database index bootstrap.
 *
 * Importing this module registers the models on the default Mongoose
 * connection so their schema-declared indexes can be inspected. It must never
 * be imported by application startup: production index creation is a manual,
 * reviewed operations step (`npm run indexes:plan` / `indexes:apply`).
 */
export const INDEX_BOOTSTRAP_MODELS = [
  AIConversation,
  Appointment,
  AuditLog,
  AvailabilityRule,
  Clinic,
  ClinicalRecord,
  ConsultationNote,
  Department,
  Favorite,
  IdempotencyRecord,
  MedicalDocument,
  Notification,
  OperatorProfile,
  Payment,
  PaymentRecovery,
  Prescription,
  RefreshSession,
  Refund,
  Review,
  ScheduleLock,
  Slot,
  SupportTicket,
  User,
  VerificationDocument,
] as const;

export type IndexBootstrapModel = (typeof INDEX_BOOTSTRAP_MODELS)[number];
