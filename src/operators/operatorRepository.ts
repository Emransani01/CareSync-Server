import type {
  AccountStatus,
  AuditActorType,
  BmdcConfirmationStatus,
  BmdcEvidenceSource,
  BmdcEvidenceType,
  DoctorDirectoryRecordType,
  DoctorDirectoryReviewStatus,
  ProfileProvenanceField,
  ProfileProvenanceReviewStatus,
  ProfileProvenanceSourceType,
  UserRole,
  VerificationStatus,
} from "../models/shared/enums.js";

/**
 * Persistence boundary for operator profile management, verification, and
 * account suspension. Tests use an in-memory implementation; production
 * wiring uses the Mongoose implementation.
 */
export interface OperatorAccountRecord {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  status: AccountStatus;
  avatarUrl?: string;
  phone?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface OperatorVerificationEvidenceRecord {
  decision: "verified" | "rejected";
  documentIds: string[];
  decidedAt: Date;
  decidedBy?: string;
}

export interface OperatorBmdcReviewRecord {
  decision: "internally_reviewed" | "officially_confirmed" | "rejected";
  evidenceSource: BmdcEvidenceSource;
  evidenceType: BmdcEvidenceType;
  documentIds: string[];
  decidedAt: Date;
  decidedBy: string;
  reason?: string;
}

/**
 * Internal operator profile record. `verificationDocumentIds` is deliberately
 * not part of this record: private verification-document references are stored
 * in the sensitive field and are exposed only through admin document endpoints.
 * `verificationEvidenceHistory` contains only decision metadata and document
 * ids (never storage keys or file contents).
 */
export interface OperatorProfileProvenanceReviewRecord {
  decision: Exclude<ProfileProvenanceReviewStatus, "pending">;
  decidedAt: Date;
  decidedBy: string;
  reason?: string;
}

export interface OperatorProfileProvenanceRecord {
  id: string;
  field: ProfileProvenanceField;
  claimKey: string;
  sourceType: ProfileProvenanceSourceType;
  sourceUrl: string;
  checkedAt: Date;
  pageLocator: string;
  reviewStatus: ProfileProvenanceReviewStatus;
  reviewedAt?: Date;
  reviewedBy?: string;
  reviewReason?: string;
  reviewHistory: OperatorProfileProvenanceReviewRecord[];
}

export interface OperatorDirectoryReviewRecord {
  decision: "approved" | "rejected";
  decidedAt: Date;
  decidedBy: string;
  reason: string;
}

export interface OperatorPotentialDuplicateRecord {
  userId: string;
  name: string;
}

export interface OperatorProfileRecord {
  id: string;
  userId: string;
  licenseNumber: string;
  bio?: string;
  professionalTitle?: string;
  qualifications: string[];
  experienceYears?: number;
  departmentId: string;
  specialtyDepartmentIds: string[];
  directoryRecordType: DoctorDirectoryRecordType;
  directoryReviewStatus: DoctorDirectoryReviewStatus;
  directoryReviewedAt?: Date;
  directoryReviewedBy?: string;
  directoryApprovalExpiresAt?: Date;
  directoryReviewReason?: string;
  directoryReviewHistory: OperatorDirectoryReviewRecord[];
  profileProvenance: OperatorProfileProvenanceRecord[];
  clinicIds: string[];
  verificationStatus: VerificationStatus;
  verificationSubmittedAt?: Date;
  verificationRejectionReason?: string;
  verificationEvidenceHistory: OperatorVerificationEvidenceRecord[];
  verifiedAt?: Date;
  verifiedBy?: string;
  bmdcRegistrationNumber?: string;
  bmdcRegistrationNumberOriginal?: string;
  bmdcConfirmationStatus?: BmdcConfirmationStatus;
  bmdcEvidenceSource?: BmdcEvidenceSource;
  bmdcEvidenceType?: BmdcEvidenceType;
  bmdcEvidenceDocumentIds?: string[];
  bmdcConfirmedAt?: Date;
  bmdcConfirmedBy?: string;
  bmdcRejectionReason?: string;
  bmdcReviewHistory: OperatorBmdcReviewRecord[];
  createdAt: Date;
  updatedAt: Date;
}

export interface OperatorDepartmentRecord {
  id: string;
  name: string;
  slug: string;
  icon?: string;
  isActive: boolean;
}

export interface OperatorClinicRecord {
  id: string;
  name: string;
  slug: string;
  city: string;
  upazila?: string;
  division?: string;
  district?: string;
  address: string;
  verificationStatus: VerificationStatus;
}

/**
 * Explicit profile patch. Only allowlisted fields can appear, and clearing an
 * optional field requires an explicit `unset` entry so mass assignment of
 * admin-controlled fields is impossible.
 */
export interface OperatorAccountUpdate {
  set: {
    name?: string;
    phone?: string;
    avatarUrl?: string;
  };
  unset: ("phone" | "avatarUrl")[];
}

export interface OperatorProfileUpdate {
  set: {
    bio?: string;
    professionalTitle?: string;
    qualifications?: string[];
    experienceYears?: number;
    departmentId?: string;
    specialtyDepartmentIds?: string[];
  };
  unset: ("bio" | "professionalTitle" | "experienceYears")[];
  /** Optional personal/account fields stored on the User document. */
  account?: OperatorAccountUpdate;
}

export interface OperatorProfileProvenanceInput {
  field: ProfileProvenanceField;
  claimKey: string;
  sourceType: ProfileProvenanceSourceType;
  sourceUrl: string;
  checkedAt: Date;
  pageLocator: string;
}

export interface AddProfileProvenanceCommand {
  userId: string;
  source: OperatorProfileProvenanceInput;
}

export interface ProfileProvenanceDecisionCommand {
  userId: string;
  sourceId: string;
  expectedStatus: ProfileProvenanceReviewStatus;
  decision: Exclude<ProfileProvenanceReviewStatus, "pending">;
  decidedAt: Date;
  decidedBy: string;
  reason?: string;
  invalidateDirectoryReview?: boolean;
  audit: AuditLogInput;
}

export interface DirectoryReviewDecisionCommand {
  userId: string;
  expectedStatus: DoctorDirectoryReviewStatus;
  decision: "approved" | "rejected";
  decidedAt: Date;
  decidedBy: string;
  reason: string;
  approvalExpiresAt?: Date;
  audit: AuditLogInput;
}

export type ClinicAssociationResult =
  | "added"
  | "duplicate"
  | "limit-reached"
  | "missing-profile";

export type ClinicDisassociationResult =
  | "removed"
  | "missing-association"
  | "missing-profile";

export interface AuditLogInput {
  actorType: AuditActorType;
  actorId?: string;
  actorRole?: UserRole;
  action: string;
  entityType: string;
  entityId: string;
  redactedSummary: string;
}

export interface AuditLogRecord extends AuditLogInput {
  id: string;
  createdAt: Date;
}

export interface VerificationDecisionCommand {
  userId: string;
  expectedStatus: VerificationStatus;
  nextStatus: "verified" | "rejected";
  verifiedAt?: Date;
  verifiedBy?: string;
  /** When present, replaces the profile's private verification document references. */
  verificationDocumentIds?: string[];
  /** Required when nextStatus is rejected; persisted for the operator. */
  rejectionReason?: string;
  /** Timestamp and admin recorded in the append-only evidence history. */
  decidedAt: Date;
  decidedBy: string;
  audit: AuditLogInput;
}

export interface VerificationResubmissionCommand {
  userId: string;
  submittedAt: Date;
  audit: AuditLogInput;
}

export interface BmdcRegistrationSubmitCommand {
  userId: string;
  normalizedNumber: string;
  originalNumber: string;
  submittedAt: Date;
  audit: AuditLogInput;
}

export type BmdcRegistrationSubmitResult =
  | "updated"
  | "duplicate"
  | "missing-profile";

export interface BmdcDecisionCommand {
  userId: string;
  expectedStatus: BmdcConfirmationStatus;
  nextStatus: BmdcConfirmationStatus;
  decision: "internally_reviewed" | "officially_confirmed" | "rejected";
  evidenceSource: BmdcEvidenceSource;
  evidenceType: BmdcEvidenceType;
  documentIds: string[];
  decidedAt: Date;
  decidedBy: string;
  confirmedAt?: Date;
  reason?: string;
  audit: AuditLogInput;
}

export interface AccountStatusChangeCommand {
  userId: string;
  expectedStatus: AccountStatus;
  nextStatus: AccountStatus;
  /** When set, all active refresh sessions for the user are revoked in the same transaction. */
  revokeSessionsAt?: Date;
  audit: AuditLogInput;
}

export interface ListOperatorsQuery {
  verificationStatus?: VerificationStatus;
  bmdcConfirmationStatus?: BmdcConfirmationStatus;
  accountStatus?: AccountStatus;
  skip: number;
  limit: number;
}

export interface OperatorListRecord {
  userId: string;
  name: string;
  email: string;
  verificationStatus: VerificationStatus;
  bmdcConfirmationStatus: BmdcConfirmationStatus;
  directoryRecordType: DoctorDirectoryRecordType;
  directoryReviewStatus: DoctorDirectoryReviewStatus;
  accountStatus: AccountStatus;
  /** Count of associated clinics that still exist; dangling ids are excluded. */
  clinicCount: number;
  /** OperatorProfile timestamps, not User account timestamps. */
  createdAt: Date;
  /** OperatorProfile timestamps, not User account timestamps. */
  updatedAt: Date;
}

export interface PaginatedOperatorRecords {
  items: OperatorListRecord[];
  totalItems: number;
}

export interface OperatorRepository {
  findAccountById(userId: string): Promise<OperatorAccountRecord | null>;
  findProfileByUserId(userId: string): Promise<OperatorProfileRecord | null>;
  /**
   * Looks up a profile by its normalized BM&DC registration number for
   * duplicate-claim checks. Returns null if unclaimed.
   */
  findProfileByBmdcRegistrationNumber(
    normalizedNumber: string,
  ): Promise<OperatorProfileRecord | null>;
  findDepartmentById(
    departmentId: string,
  ): Promise<OperatorDepartmentRecord | null>;
  findDepartmentsByIds(
    departmentIds: readonly string[],
  ): Promise<OperatorDepartmentRecord[]>;
  findPotentialDuplicateProfiles(
    userId: string,
    name: string,
    clinicIds: readonly string[],
  ): Promise<OperatorPotentialDuplicateRecord[]>;
  findClinicsByIds(
    clinicIds: readonly string[],
  ): Promise<OperatorClinicRecord[]>;

  updateProfileByUserId(
    userId: string,
    update: OperatorProfileUpdate,
  ): Promise<OperatorProfileRecord | null>;
  /**
   * Resets an existing real operator directory listing to pending when the
   * account name changes through a non-operator profile endpoint. Review
   * history is preserved; demo profiles and non-operators are no-ops.
   */
  invalidateDirectoryReviewForNameChange(userId: string): Promise<void>;
  addProfileProvenance(
    command: AddProfileProvenanceCommand,
  ): Promise<OperatorProfileRecord | "limit-reached" | null>;
  recordProfileProvenanceDecision(
    command: ProfileProvenanceDecisionCommand,
  ): Promise<OperatorProfileRecord | null>;
  recordDirectoryReviewDecision(
    command: DirectoryReviewDecisionCommand,
  ): Promise<OperatorProfileRecord | null>;
  /**
   * Atomically associates an existing clinic with the operator's profile.
   * Enforces the clinic-association maximum in the update guard and returns
   * "duplicate" when already associated, "limit-reached" when full, or
   * "missing-profile" when the profile does not exist.
   */
  addClinicAssociation(
    userId: string,
    clinicId: string,
  ): Promise<ClinicAssociationResult>;
  removeClinicAssociation(
    userId: string,
    clinicId: string,
  ): Promise<ClinicDisassociationResult>;

  listOperators(query: ListOperatorsQuery): Promise<PaginatedOperatorRecords>;

  /**
   * Atomically applies a verification decision and appends its audit entry.
   * Returns null when the profile is missing or no longer has
   * `expectedStatus` (a concurrent transition), in which case nothing is
   * written. Implementations must not commit the state change without the
   * audit entry.
   */
  recordVerificationDecision(
    command: VerificationDecisionCommand,
  ): Promise<OperatorProfileRecord | null>;

  /**
   * Atomically returns a rejected application to pending, clears the old
   * rejection/verification outcome, and appends the audit entry. Returns null
   * unless the profile is currently rejected.
   */
  resubmitVerification(
    command: VerificationResubmissionCommand,
  ): Promise<OperatorProfileRecord | null>;

  /**
   * Atomically stores a normalized BM&DC registration number plus its exact
   * submitted original, resets any prior BM&DC confirmation to pending, and
   * appends the audit entry. Returns "duplicate" when another profile already
   * claims the normalized number, or "missing-profile" when not found.
   */
  submitBmdcRegistration(
    command: BmdcRegistrationSubmitCommand,
  ): Promise<BmdcRegistrationSubmitResult>;

  /**
   * Atomically records an admin BM&DC evidence decision, appends the
   * append-only review history entry, and writes the audit entry. Returns null
   * unless the profile still has `expectedStatus`.
   */
  recordBmdcDecision(
    command: BmdcDecisionCommand,
  ): Promise<OperatorProfileRecord | null>;

  /**
   * Atomically applies an account status change and appends its audit entry.
   * Returns null when the operator account is missing or no longer has
   * `expectedStatus`.
   */
  recordAccountStatusChange(
    command: AccountStatusChangeCommand,
  ): Promise<OperatorAccountRecord | null>;

  listAuditEntries(entityIds: readonly string[]): Promise<AuditLogRecord[]>;
}
