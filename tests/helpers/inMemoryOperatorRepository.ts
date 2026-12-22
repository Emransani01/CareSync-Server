import { Types } from "mongoose";

import { OPERATOR_CLINIC_ASSOCIATIONS_MAX_COUNT } from "../../src/models/OperatorProfile.model.js";
import type {
  AccountStatusChangeCommand,
  AuditLogInput,
  AuditLogRecord,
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
} from "../../src/operators/operatorRepository.js";
import type { InMemoryAuthRepository } from "./inMemoryAuthRepository.js";

function newId(): string {
  return new Types.ObjectId().toHexString();
}

function cloneProfile(profile: OperatorProfileRecord): OperatorProfileRecord {
  return {
    ...profile,
    qualifications: [...profile.qualifications],
    clinicIds: [...profile.clinicIds],
    ...(profile.verificationSubmittedAt
      ? { verificationSubmittedAt: new Date(profile.verificationSubmittedAt) }
      : {}),
    ...(profile.verifiedAt
      ? { verifiedAt: new Date(profile.verifiedAt) }
      : {}),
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

  addDepartment(input: Omit<OperatorDepartmentRecord, "id"> & { id?: string }): string {
    const id = input.id ?? newId();
    this.departments.push({
      id,
      name: input.name,
      slug: input.slug,
      ...(input.icon !== undefined ? { icon: input.icon } : {}),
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
      verificationStatus: input.verificationStatus ?? "pending",
      ...(input.bio !== undefined ? { bio: input.bio } : {}),
      ...(input.experienceYears !== undefined
        ? { experienceYears: input.experienceYears }
        : {}),
      ...(input.verificationSubmittedAt !== undefined
        ? { verificationSubmittedAt: input.verificationSubmittedAt }
        : {}),
      ...(input.verifiedAt !== undefined
        ? { verifiedAt: input.verifiedAt }
        : {}),
      ...(input.verifiedBy !== undefined
        ? { verifiedBy: input.verifiedBy }
        : {}),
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

  async findDepartmentById(
    departmentId: string,
  ): Promise<OperatorDepartmentRecord | null> {
    return (
      this.departments.find((entry) => entry.id === departmentId) ?? null
    );
  }

  async findClinicsByIds(
    clinicIds: readonly string[],
  ): Promise<OperatorClinicRecord[]> {
    const wanted = new Set(clinicIds);
    return this.clinics.filter((entry) => wanted.has(entry.id));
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
    if (update.set.qualifications !== undefined) {
      profile.qualifications = [...update.set.qualifications];
    }
    if (update.set.experienceYears !== undefined) {
      profile.experienceYears = update.set.experienceYears;
    }
    if (update.set.departmentId !== undefined) {
      profile.departmentId = update.set.departmentId;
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
    profile.updatedAt = this.now();
    this.profiles[index] = profile;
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
    } else {
      delete profile.verifiedAt;
      delete profile.verifiedBy;
    }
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
