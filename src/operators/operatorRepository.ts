import type {
  AccountStatus,
  AuditActorType,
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

/**
 * Internal operator profile record. `verificationDocumentIds` is deliberately
 * not part of this record: private verification-document references are stored
 * in the sensitive field and are exposed only through admin document endpoints.
 */
export interface OperatorProfileRecord {
  id: string;
  userId: string;
  licenseNumber: string;
  bio?: string;
  qualifications: string[];
  experienceYears?: number;
  departmentId: string;
  clinicIds: string[];
  verificationStatus: VerificationStatus;
  verificationSubmittedAt?: Date;
  verifiedAt?: Date;
  verifiedBy?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface OperatorDepartmentRecord {
  id: string;
  name: string;
  slug: string;
  icon?: string;
}

export interface OperatorClinicRecord {
  id: string;
  name: string;
  slug: string;
  city: string;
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
    qualifications?: string[];
    experienceYears?: number;
    departmentId?: string;
  };
  unset: ("bio" | "experienceYears")[];
  /** Optional personal/account fields stored on the User document. */
  account?: OperatorAccountUpdate;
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
  accountStatus?: AccountStatus;
  skip: number;
  limit: number;
}

export interface OperatorListRecord {
  userId: string;
  name: string;
  email: string;
  verificationStatus: VerificationStatus;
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
  findDepartmentById(
    departmentId: string,
  ): Promise<OperatorDepartmentRecord | null>;
  findClinicsByIds(
    clinicIds: readonly string[],
  ): Promise<OperatorClinicRecord[]>;

  updateProfileByUserId(
    userId: string,
    update: OperatorProfileUpdate,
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
   * Atomically applies an account status change and appends its audit entry.
   * Returns null when the operator account is missing or no longer has
   * `expectedStatus`.
   */
  recordAccountStatusChange(
    command: AccountStatusChangeCommand,
  ): Promise<OperatorAccountRecord | null>;

  listAuditEntries(entityIds: readonly string[]): Promise<AuditLogRecord[]>;
}
