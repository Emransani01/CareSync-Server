import { Types } from "mongoose";

import {
  OPERATOR_CLINIC_ASSOCIATIONS_MAX_COUNT,
  OPERATOR_PROFILE_PROVENANCE_MAX_COUNT,
} from "../../src/models/OperatorProfile.model.js";
import type {
  AccountStatusChangeCommand,
  AddProfileProvenanceCommand,
  DirectoryReviewDecisionCommand,
  ProfileProvenanceDecisionCommand,
  AuditLogInput,
  AuditLogRecord,
  BmdcDecisionCommand,
  BmdcRegistrationSubmitCommand,
  BmdcRegistrationSubmitResult,
  ClinicAssociationResult,
  ClinicDisassociationResult,
  ListOperatorsQuery,
  OperatorAccountRecord,
  OperatorClinicRecord,
  OperatorDepartmentRecord,
  OperatorListRecord,
  OperatorProfileRecord,
  OperatorProfileUpdate,
  OperatorRepository,
  PaginatedOperatorRecords,
  VerificationDecisionCommand,
  VerificationResubmissionCommand,
} from "../../src/operators/operatorRepository.js";
import type { InMemoryAuthRepository } from "./inMemoryAuthRepository.js";

function newId(): string {
  return new Types.ObjectId().toHexString();
}

function cloneProfile(profile: OperatorProfileRecord): OperatorProfileRecord {
  return {
    ...profile,
    qualifications: [...profile.qualifications],
    specialtyDepartmentIds: [...(profile.specialtyDepartmentIds ?? [])],
    directoryReviewHistory: (profile.directoryReviewHistory ?? []).map(
      (entry) => ({ ...entry, decidedAt: new Date(entry.decidedAt) }),
    ),
    ...(profile.directoryReviewedAt
      ? { directoryReviewedAt: new Date(profile.directoryReviewedAt) }
      : {}),
    ...(profile.directoryApprovalExpiresAt
      ? { directoryApprovalExpiresAt: new Date(profile.directoryApprovalExpiresAt) }
      : {}),
    profileProvenance: (profile.profileProvenance ?? []).map((source) => ({
      ...source,
      checkedAt: new Date(source.checkedAt),
      ...(source.reviewedAt ? { reviewedAt: new Date(source.reviewedAt) } : {}),
      reviewHistory: source.reviewHistory.map((entry) => ({
        ...entry,
        decidedAt: new Date(entry.decidedAt),
      })),
    })),
    clinicIds: [...profile.clinicIds],
    verificationEvidenceHistory: (
      profile.verificationEvidenceHistory ?? []
    ).map((entry) => ({
      ...entry,
      documentIds: [...entry.documentIds],
      decidedAt: new Date(entry.decidedAt),
    })),
    ...(profile.verificationSubmittedAt
      ? { verificationSubmittedAt: new Date(profile.verificationSubmittedAt) }
      : {}),
    ...(profile.verifiedAt
      ? { verifiedAt: new Date(profile.verifiedAt) }
      : {}),
    ...(profile.bmdcConfirmedAt
      ? { bmdcConfirmedAt: new Date(profile.bmdcConfirmedAt) }
      : {}),
    bmdcEvidenceDocumentIds: [...(profile.bmdcEvidenceDocumentIds ?? [])],
    bmdcReviewHistory: (profile.bmdcReviewHistory ?? []).map((entry) => ({
      ...entry,
      documentIds: [...entry.documentIds],
      decidedAt: new Date(entry.decidedAt),
    })),
    createdAt: new Date(profile.createdAt),
    updatedAt: new Date(profile.updatedAt),
  };
}

function cloneAudit(record: AuditLogRecord): AuditLogRecord {
  return { ...record, createdAt: new Date(record.createdAt) };
}

/**
 * In-memory implementation of the operator management persistence boundary
 * for unit and HTTP tests. Account records are shared with the supplied
 * `InMemoryAuthRepository` so suspension is visible to authentication, mirroring
 * the shared `users` collection in production. It never connects to MongoDB.
 */
export class InMemoryOperatorRepository implements OperatorRepository {
  public readonly profiles: OperatorProfileRecord[] = [];
  public readonly departments: OperatorDepartmentRecord[] = [];
  public readonly clinics: OperatorClinicRecord[] = [];
  public readonly audits: AuditLogRecord[] = [];
  public failNextAuditAppend = false;

  private readonly authRepository: InMemoryAuthRepository;
  private readonly now: () => Date;

  constructor(
    authRepository: InMemoryAuthRepository,
    now: () => Date = () => new Date(),
  ) {
    this.authRepository = authRepository;
    this.now = now;
  }

  addDepartment(
    input: Omit<OperatorDepartmentRecord, "id" | "isActive"> & {
      id?: string;
      isActive?: boolean;
    },
  ): string {
    const id = input.id ?? newId();
    this.departments.push({
      id,
      name: input.name,
      slug: input.slug,
      ...(input.icon !== undefined ? { icon: input.icon } : {}),
      isActive: input.isActive ?? true,
    });
    return id;
  }

  addClinic(
    input: Omit<OperatorClinicRecord, "id"> & { id?: string },
  ): string {
    const id = input.id ?? newId();
    this.clinics.push({
      id,
      name: input.name,
      slug: input.slug,
      city: input.city,
      address: input.address,
      verificationStatus: input.verificationStatus,
    });
    return id;
  }

  addProfile(
    input: Partial<OperatorProfileRecord> & {
      userId: string;
      departmentId: string;
    },
  ): OperatorProfileRecord {
    const timestamp = this.now();
    const profile: OperatorProfileRecord = {
      id: input.id ?? newId(),
      userId: input.userId,
      licenseNumber: input.licenseNumber ?? `SYNTHETIC-LIC-${newId()}`,
      qualifications: [...(input.qualifications ?? [])],
      clinicIds: [...(input.clinicIds ?? [])],
      departmentId: input.departmentId,
      ...(input.professionalTitle !== undefined
        ? { professionalTitle: input.professionalTitle }
        : {}),
      specialtyDepartmentIds: [...(input.specialtyDepartmentIds ?? [])],
      directoryRecordType: input.directoryRecordType ?? "demo",
      directoryReviewStatus: input.directoryReviewStatus ?? "not_required",
      ...(input.directoryReviewedAt !== undefined
        ? { directoryReviewedAt: input.directoryReviewedAt }
        : {}),
      ...(input.directoryReviewedBy !== undefined
        ? { directoryReviewedBy: input.directoryReviewedBy }
        : {}),
      ...(input.directoryApprovalExpiresAt !== undefined
        ? { directoryApprovalExpiresAt: input.directoryApprovalExpiresAt }
        : {}),
      ...(input.directoryReviewReason !== undefined
        ? { directoryReviewReason: input.directoryReviewReason }
        : {}),
      directoryReviewHistory: (input.directoryReviewHistory ?? []).map(
        (entry) => ({ ...entry, decidedAt: new Date(entry.decidedAt) }),
      ),
      profileProvenance: (input.profileProvenance ?? []).map((source) => ({
        ...source,
        checkedAt: new Date(source.checkedAt),
        reviewHistory: source.reviewHistory.map((entry) => ({
          ...entry,
          decidedAt: new Date(entry.decidedAt),
        })),
      })),
      verificationStatus: input.verificationStatus ?? "pending",
      verificationEvidenceHistory: (
        input.verificationEvidenceHistory ?? []
      ).map((entry) => ({
        ...entry,
        documentIds: [...entry.documentIds],
        decidedAt: new Date(entry.decidedAt),
      })),
      ...(input.bio !== undefined ? { bio: input.bio } : {}),
      ...(input.experienceYears !== undefined
        ? { experienceYears: input.experienceYears }
        : {}),
      ...(input.verificationSubmittedAt !== undefined
        ? { verificationSubmittedAt: input.verificationSubmittedAt }
        : {}),
      ...(input.verificationRejectionReason !== undefined
        ? { verificationRejectionReason: input.verificationRejectionReason }
        : {}),
      ...(input.verifiedAt !== undefined
        ? { verifiedAt: input.verifiedAt }
        : {}),
      ...(input.verifiedBy !== undefined
        ? { verifiedBy: input.verifiedBy }
        : {}),
      ...(input.bmdcRegistrationNumber !== undefined
        ? { bmdcRegistrationNumber: input.bmdcRegistrationNumber }
        : {}),
      ...(input.bmdcRegistrationNumberOriginal !== undefined
        ? { bmdcRegistrationNumberOriginal: input.bmdcRegistrationNumberOriginal }
        : {}),
      bmdcConfirmationStatus: input.bmdcConfirmationStatus ?? "not_submitted",
      ...(input.bmdcEvidenceSource !== undefined
        ? { bmdcEvidenceSource: input.bmdcEvidenceSource }
        : {}),
      ...(input.bmdcEvidenceType !== undefined
        ? { bmdcEvidenceType: input.bmdcEvidenceType }
        : {}),
      bmdcEvidenceDocumentIds: [...(input.bmdcEvidenceDocumentIds ?? [])],
      ...(input.bmdcConfirmedAt !== undefined
        ? { bmdcConfirmedAt: input.bmdcConfirmedAt }
        : {}),
      ...(input.bmdcConfirmedBy !== undefined
        ? { bmdcConfirmedBy: input.bmdcConfirmedBy }
        : {}),
      ...(input.bmdcRejectionReason !== undefined
        ? { bmdcRejectionReason: input.bmdcRejectionReason }
        : {}),
      bmdcReviewHistory: (input.bmdcReviewHistory ?? []).map((entry) => ({
        ...entry,
        documentIds: [...entry.documentIds],
        decidedAt: new Date(entry.decidedAt),
      })),
      createdAt: input.createdAt ?? timestamp,
      updatedAt: input.updatedAt ?? timestamp,
    };
    this.profiles.push(profile);
    return cloneProfile(profile);
  }

  profileFor(userId: string): OperatorProfileRecord | undefined {
    const profile = this.profiles.find((entry) => entry.userId === userId);
    return profile ? cloneProfile(profile) : undefined;
  }

  private findProfileIndex(userId: string): number {
    return this.profiles.findIndex((entry) => entry.userId === userId);
  }

  async findAccountById(userId: string): Promise<OperatorAccountRecord | null> {
    const user = this.authRepository.userById(userId);
    if (!user) {
      return null;
    }
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      status: user.status,
      ...(user.avatarUrl !== undefined ? { avatarUrl: user.avatarUrl } : {}),
      ...(user.phone !== undefined ? { phone: user.phone } : {}),
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };
  }

  async findProfileByUserId(
    userId: string,
  ): Promise<OperatorProfileRecord | null> {
    const profile = this.profiles.find((entry) => entry.userId === userId);
    return profile ? cloneProfile(profile) : null;
  }

  async findProfileByBmdcRegistrationNumber(
    normalizedNumber: string,
  ): Promise<OperatorProfileRecord | null> {
    const profile = this.profiles.find(
      (entry) => entry.bmdcRegistrationNumber === normalizedNumber,
    );
    return profile ? cloneProfile(profile) : null;
  }

  async findDepartmentById(
    departmentId: string,
  ): Promise<OperatorDepartmentRecord | null> {
    return (
      this.departments.find((entry) => entry.id === departmentId) ?? null
    );
  }

  async findDepartmentsByIds(
    departmentIds: readonly string[],
  ): Promise<OperatorDepartmentRecord[]> {
    const wanted = new Set(departmentIds);
    return this.departments.filter((entry) => wanted.has(entry.id));
  }

  async findPotentialDuplicateProfiles(
    userId: string,
    name: string,
    clinicIds: readonly string[],
  ) {
    const normalizedName = name.trim().toLocaleLowerCase();
    const wantedClinics = new Set(clinicIds);
    return this.profiles
      .filter((profile) => profile.userId !== userId)
      .filter((profile) =>
        wantedClinics.size === 0 ||
        profile.clinicIds.some((clinicId) => wantedClinics.has(clinicId)),
      )
      .map((profile) => ({
        profile,
        account: this.authRepository.userById(profile.userId),
      }))
      .filter(
        (item) =>
          item.account?.role === "operator" &&
          item.account.name.trim().toLocaleLowerCase() === normalizedName,
      )
      .map((item) => ({ userId: item.profile.userId, name: item.account!.name }));
  }

  async findClinicsByIds(
    clinicIds: readonly string[],
  ): Promise<OperatorClinicRecord[]> {
    const wanted = new Set(clinicIds);
    return this.clinics.filter((entry) => wanted.has(entry.id));
  }

  async invalidateDirectoryReviewForNameChange(
    userId: string,
  ): Promise<void> {
    const index = this.findProfileIndex(userId);
    const profile = this.profiles[index];
    if (!profile || profile.directoryRecordType !== "real") {
      return;
    }
    profile.directoryReviewStatus = "pending";
    delete profile.directoryReviewedAt;
    delete profile.directoryReviewedBy;
    delete profile.directoryApprovalExpiresAt;
    delete profile.directoryReviewReason;
    profile.updatedAt = this.now();
    this.profiles[index] = profile;
  }

  async updateProfileByUserId(
    userId: string,
    update: OperatorProfileUpdate,
  ): Promise<OperatorProfileRecord | null> {
    const index = this.findProfileIndex(userId);
    const profile = this.profiles[index];
    if (!profile) {
      return null;
    }
    if (update.set.bio !== undefined) {
      profile.bio = update.set.bio;
    }
    if (update.set.professionalTitle !== undefined) {
      profile.professionalTitle = update.set.professionalTitle;
    }
    if (update.set.qualifications !== undefined) {
      profile.qualifications = [...update.set.qualifications];
    }
    if (update.set.experienceYears !== undefined) {
      profile.experienceYears = update.set.experienceYears;
    }
    if (update.set.departmentId !== undefined) {
      profile.departmentId = update.set.departmentId;
    }
    if (update.set.specialtyDepartmentIds !== undefined) {
      profile.specialtyDepartmentIds = [...update.set.specialtyDepartmentIds];
    }
    for (const field of update.unset) {
      delete profile[field];
    }
    if (update.account) {
      const updatedAccount = await this.authRepository.updateUserProfile(
        userId,
        {
          set: {
            ...(update.account.set.name !== undefined
              ? { name: update.account.set.name }
              : {}),
            ...(update.account.set.phone !== undefined
              ? { phone: update.account.set.phone }
              : {}),
            ...(update.account.set.avatarUrl !== undefined
              ? { avatarUrl: update.account.set.avatarUrl }
              : {}),
          },
          unset: [...update.account.unset],
        },
      );
      if (!updatedAccount) {
        return null;
      }
    }
    const hasDirectoryClaimChange =
      Object.keys(update.set).length > 0 ||
      update.unset.length > 0 ||
      update.account?.set.name !== undefined;
    if (profile.directoryRecordType === "real" && hasDirectoryClaimChange) {
      profile.directoryReviewStatus = "pending";
      delete profile.directoryReviewedAt;
      delete profile.directoryReviewedBy;
      delete profile.directoryApprovalExpiresAt;
      delete profile.directoryReviewReason;
    }
    profile.updatedAt = this.now();
    this.profiles[index] = profile;
    return cloneProfile(profile);
  }

  async addProfileProvenance(command: AddProfileProvenanceCommand) {
    const index = this.findProfileIndex(command.userId);
    const profile = this.profiles[index];
    if (!profile) {
      return null;
    }
    if (profile.profileProvenance.length >= OPERATOR_PROFILE_PROVENANCE_MAX_COUNT) {
      return "limit-reached";
    }
    profile.profileProvenance.push({
      id: newId(),
      ...command.source,
      reviewStatus: "pending",
      reviewHistory: [],
    });
    if (profile.directoryRecordType === "real") {
      profile.directoryReviewStatus = "pending";
      delete profile.directoryReviewedAt;
      delete profile.directoryReviewedBy;
      delete profile.directoryApprovalExpiresAt;
      delete profile.directoryReviewReason;
    }
    profile.updatedAt = this.now();
    this.profiles[index] = profile;
    return cloneProfile(profile);
  }

  async recordProfileProvenanceDecision(
    command: ProfileProvenanceDecisionCommand,
  ) {
    const index = this.findProfileIndex(command.userId);
    const profile = this.profiles[index];
    const source = profile?.profileProvenance.find(
      (entry) =>
        entry.id === command.sourceId &&
        entry.reviewStatus === command.expectedStatus,
    );
    if (!profile || !source || this.failNextAuditAppend) {
      if (this.failNextAuditAppend) {
        this.failNextAuditAppend = false;
        throw new Error("Synthetic audit append failure");
      }
      return null;
    }
    source.reviewStatus = command.decision;
    source.reviewedAt = new Date(command.decidedAt);
    source.reviewedBy = command.decidedBy;
    if (command.reason !== undefined) {
      source.reviewReason = command.reason;
    } else {
      delete source.reviewReason;
    }
    source.reviewHistory.push({
      decision: command.decision,
      decidedAt: new Date(command.decidedAt),
      decidedBy: command.decidedBy,
      ...(command.reason !== undefined ? { reason: command.reason } : {}),
    });
    if (command.invalidateDirectoryReview) {
      profile.directoryReviewStatus = "pending";
      delete profile.directoryReviewedAt;
      delete profile.directoryReviewedBy;
      delete profile.directoryApprovalExpiresAt;
      delete profile.directoryReviewReason;
    }
    profile.updatedAt = this.now();
    this.profiles[index] = profile;
    this.appendAudit(command.audit);
    return cloneProfile(profile);
  }

  async recordDirectoryReviewDecision(
    command: DirectoryReviewDecisionCommand,
  ) {
    const index = this.findProfileIndex(command.userId);
    const profile = this.profiles[index];
    if (
      !profile ||
      profile.directoryReviewStatus !== command.expectedStatus ||
      this.failNextAuditAppend
    ) {
      if (this.failNextAuditAppend) {
        this.failNextAuditAppend = false;
        throw new Error("Synthetic audit append failure");
      }
      return null;
    }
    profile.directoryRecordType = "real";
    profile.directoryReviewStatus = command.decision;
    profile.directoryReviewedAt = new Date(command.decidedAt);
    profile.directoryReviewedBy = command.decidedBy;
    profile.directoryReviewReason = command.reason;
    if (command.decision === "approved" && command.approvalExpiresAt) {
      profile.directoryApprovalExpiresAt = new Date(command.approvalExpiresAt);
    } else {
      delete profile.directoryApprovalExpiresAt;
    }
    profile.directoryReviewHistory.push({
      decision: command.decision,
      decidedAt: new Date(command.decidedAt),
      decidedBy: command.decidedBy,
      reason: command.reason,
    });
    profile.updatedAt = this.now();
    this.profiles[index] = profile;
    this.appendAudit(command.audit);
    return cloneProfile(profile);
  }

  async addClinicAssociation(
    userId: string,
    clinicId: string,
  ): Promise<ClinicAssociationResult> {
    const profile = this.profiles[this.findProfileIndex(userId)];
    if (!profile) {
      return "missing-profile";
    }
    if (profile.clinicIds.includes(clinicId)) {
      return "duplicate";
    }
    if (
      profile.clinicIds.length >= OPERATOR_CLINIC_ASSOCIATIONS_MAX_COUNT
    ) {
      return "limit-reached";
    }
    profile.clinicIds.push(clinicId);
    if (profile.directoryRecordType === "real") {
      profile.directoryReviewStatus = "pending";
      delete profile.directoryReviewedAt;
      delete profile.directoryReviewedBy;
      delete profile.directoryApprovalExpiresAt;
      delete profile.directoryReviewReason;
    }
    profile.updatedAt = this.now();
    return "added";
  }

  async removeClinicAssociation(
    userId: string,
    clinicId: string,
  ): Promise<ClinicDisassociationResult> {
    const profile = this.profiles[this.findProfileIndex(userId)];
    if (!profile) {
      return "missing-profile";
    }
    const index = profile.clinicIds.indexOf(clinicId);
    if (index === -1) {
      return "missing-association";
    }
    profile.clinicIds.splice(index, 1);
    if (profile.directoryRecordType === "real") {
      profile.directoryReviewStatus = "pending";
      delete profile.directoryReviewedAt;
      delete profile.directoryReviewedBy;
      delete profile.directoryApprovalExpiresAt;
      delete profile.directoryReviewReason;
    }
    profile.updatedAt = this.now();
    return "removed";
  }

  async listOperators(
    query: ListOperatorsQuery,
  ): Promise<PaginatedOperatorRecords> {
    const rows: OperatorListRecord[] = [];
    for (const profile of this.profiles) {
      const account = this.authRepository.userById(profile.userId);
      if (!account || account.role !== "operator") {
        continue;
      }
      if (
        query.verificationStatus !== undefined &&
        profile.verificationStatus !== query.verificationStatus
      ) {
        continue;
      }
      const bmdcStatus = profile.bmdcConfirmationStatus ?? "not_submitted";
      if (
        query.bmdcConfirmationStatus !== undefined &&
        bmdcStatus !== query.bmdcConfirmationStatus
      ) {
        continue;
      }
      if (
        query.accountStatus !== undefined &&
        account.status !== query.accountStatus
      ) {
        continue;
      }
      const existingClinicIds = new Set(
        this.clinics.map((clinic) => clinic.id),
      );
      rows.push({
        userId: account.id,
        name: account.name,
        email: account.email,
        verificationStatus: profile.verificationStatus,
        bmdcConfirmationStatus: bmdcStatus,
        directoryRecordType: profile.directoryRecordType ?? "demo",
        directoryReviewStatus: profile.directoryReviewStatus ?? "not_required",
        accountStatus: account.status,
        clinicCount: profile.clinicIds.filter((clinicId) =>
          existingClinicIds.has(clinicId),
        ).length,
        createdAt: profile.createdAt,
        updatedAt: profile.updatedAt,
      });
    }
    rows.sort(
      (left, right) =>
        right.createdAt.getTime() - left.createdAt.getTime() ||
        (left.userId < right.userId ? 1 : left.userId > right.userId ? -1 : 0),
    );
    return {
      items: rows.slice(query.skip, query.skip + query.limit),
      totalItems: rows.length,
    };
  }

  private appendAudit(input: AuditLogInput): AuditLogRecord {
    const record: AuditLogRecord = {
      ...input,
      id: newId(),
      createdAt: this.now(),
    };
    this.audits.push(record);
    return cloneAudit(record);
  }

  async recordVerificationDecision(
    command: VerificationDecisionCommand,
  ): Promise<OperatorProfileRecord | null> {
    const index = this.findProfileIndex(command.userId);
    const profile = this.profiles[index];
    if (!profile || profile.verificationStatus !== command.expectedStatus) {
      return null;
    }
    if (this.failNextAuditAppend) {
      this.failNextAuditAppend = false;
      throw new Error("Synthetic audit append failure");
    }

    profile.verificationStatus = command.nextStatus;
    if (command.nextStatus === "verified") {
      if (!command.verifiedAt || !command.verifiedBy) {
        throw new Error("verifiedAt and verifiedBy are required");
      }
      profile.verifiedAt = new Date(command.verifiedAt);
      profile.verifiedBy = command.verifiedBy;
      delete profile.verificationRejectionReason;
    } else {
      if (command.rejectionReason !== undefined) {
        profile.verificationRejectionReason = command.rejectionReason;
      } else {
        delete profile.verificationRejectionReason;
      }
      delete profile.verifiedAt;
      delete profile.verifiedBy;
    }
    profile.verificationEvidenceHistory = [
      ...(profile.verificationEvidenceHistory ?? []),
      {
        decision: command.nextStatus,
        documentIds: [...(command.verificationDocumentIds ?? [])],
        decidedAt: new Date(command.decidedAt),
        decidedBy: command.decidedBy,
      },
    ];
    profile.updatedAt = this.now();
    this.profiles[index] = profile;
    this.appendAudit(command.audit);
    return cloneProfile(profile);
  }

  async resubmitVerification(
    command: VerificationResubmissionCommand,
  ): Promise<OperatorProfileRecord | null> {
    const index = this.findProfileIndex(command.userId);
    const profile = this.profiles[index];
    if (!profile || profile.verificationStatus !== "rejected") {
      return null;
    }
    if (this.failNextAuditAppend) {
      this.failNextAuditAppend = false;
      throw new Error("Synthetic audit append failure");
    }
    profile.verificationStatus = "pending";
    profile.verificationSubmittedAt = new Date(command.submittedAt);
    delete profile.verificationRejectionReason;
    delete profile.verifiedAt;
    delete profile.verifiedBy;
    profile.updatedAt = this.now();
    this.profiles[index] = profile;
    this.appendAudit(command.audit);
    return cloneProfile(profile);
  }

  async submitBmdcRegistration(
    command: BmdcRegistrationSubmitCommand,
  ): Promise<BmdcRegistrationSubmitResult> {
    const index = this.findProfileIndex(command.userId);
    const profile = this.profiles[index];
    if (!profile) {
      return "missing-profile";
    }
    const duplicate = this.profiles.some(
      (entry) =>
        entry.userId !== command.userId &&
        entry.bmdcRegistrationNumber === command.normalizedNumber,
    );
    if (duplicate) {
      return "duplicate";
    }
    if (this.failNextAuditAppend) {
      this.failNextAuditAppend = false;
      throw new Error("Synthetic audit append failure");
    }

    profile.bmdcRegistrationNumber = command.normalizedNumber;
    profile.bmdcRegistrationNumberOriginal = command.originalNumber;
    profile.bmdcConfirmationStatus = "pending";
    delete profile.bmdcEvidenceSource;
    delete profile.bmdcEvidenceType;
    delete profile.bmdcEvidenceDocumentIds;
    delete profile.bmdcConfirmedAt;
    delete profile.bmdcConfirmedBy;
    delete profile.bmdcRejectionReason;
    profile.updatedAt = this.now();
    this.profiles[index] = profile;
    this.appendAudit(command.audit);
    return "updated";
  }

  async recordBmdcDecision(
    command: BmdcDecisionCommand,
  ): Promise<OperatorProfileRecord | null> {
    const index = this.findProfileIndex(command.userId);
    const profile = this.profiles[index];
    const currentStatus = profile?.bmdcConfirmationStatus ?? "not_submitted";
    if (!profile || currentStatus !== command.expectedStatus) {
      return null;
    }
    if (this.failNextAuditAppend) {
      this.failNextAuditAppend = false;
      throw new Error("Synthetic audit append failure");
    }

    profile.bmdcConfirmationStatus = command.nextStatus;
    profile.bmdcEvidenceSource = command.evidenceSource;
    profile.bmdcEvidenceType = command.evidenceType;
    profile.bmdcEvidenceDocumentIds = [...command.documentIds];
    if (command.nextStatus === "officially_confirmed") {
      profile.bmdcConfirmedAt = new Date(command.confirmedAt ?? command.decidedAt);
      profile.bmdcConfirmedBy = command.decidedBy;
      delete profile.bmdcRejectionReason;
    } else {
      delete profile.bmdcConfirmedAt;
      delete profile.bmdcConfirmedBy;
      if (command.nextStatus === "rejected" && command.reason !== undefined) {
        profile.bmdcRejectionReason = command.reason;
      } else {
        delete profile.bmdcRejectionReason;
      }
    }
    profile.bmdcReviewHistory = [
      ...(profile.bmdcReviewHistory ?? []),
      {
        decision: command.decision,
        evidenceSource: command.evidenceSource,
        evidenceType: command.evidenceType,
        documentIds: [...command.documentIds],
        decidedAt: new Date(command.decidedAt),
        decidedBy: command.decidedBy,
        ...(command.reason !== undefined ? { reason: command.reason } : {}),
      },
    ];
    profile.updatedAt = this.now();
    this.profiles[index] = profile;
    this.appendAudit(command.audit);
    return cloneProfile(profile);
  }

  async recordAccountStatusChange(
    command: AccountStatusChangeCommand,
  ): Promise<OperatorAccountRecord | null> {
    const user = this.authRepository.userById(command.userId);
    if (
      !user ||
      user.role !== "operator" ||
      user.status !== command.expectedStatus
    ) {
      return null;
    }
    if (this.failNextAuditAppend) {
      this.failNextAuditAppend = false;
      throw new Error("Synthetic audit append failure");
    }

    this.authRepository.setUserStatus(command.userId, command.nextStatus);
    if (command.revokeSessionsAt !== undefined) {
      this.authRepository.revokeSessionsForUser(
        command.userId,
        command.revokeSessionsAt,
      );
    }
    this.appendAudit(command.audit);
    return this.findAccountById(command.userId);
  }

  async listAuditEntries(
    entityIds: readonly string[],
  ): Promise<AuditLogRecord[]> {
    const wanted = new Set(entityIds);
    return this.audits
      .filter((entry) => wanted.has(entry.entityId))
      .sort(
        (left, right) =>
          right.createdAt.getTime() - left.createdAt.getTime() ||
          (left.id < right.id ? 1 : left.id > right.id ? -1 : 0),
      )
      .slice(0, 50)
      .map(cloneAudit);
  }
}
