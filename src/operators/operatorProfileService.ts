import { parseWithZod } from "../utils/validation.js";
import {
  addOperatorProfileProvenanceSchema,
  operatorProfileUpdateSchema,
  type AddOperatorProfileProvenanceInput,
  type OperatorProfileUpdateInput,
} from "../validation/operator.schemas.js";
import {
  bmdcRegistrationSubmitSchema,
  type BmdcRegistrationSubmitInput,
} from "../validation/bmdc.schemas.js";
import {
  isValidNormalizedBmdcRegistrationNumber,
  normalizeBmdcRegistrationNumber,
} from "./bmdcRegistration.js";
import {
  toOperatorOwnProfileDto,
  toOperatorPublicProfileDto,
  type OperatorOwnProfileDto,
  type OperatorProfileView,
  type OperatorPublicProfileDto,
} from "./operatorDtos.js";
import {
  bmdcRegistrationAlreadyInUse,
  clinicAlreadyAssociated,
  clinicAssociationLimitReached,
  directoryApprovalRequired,
  invalidReference,
  operatorNotVerified,
  operatorProfileNotFound,
  resubmissionNotAllowed,
  resourceNotFound,
  verificationConflict,
} from "./operatorErrors.js";
import type {
  OperatorAccountUpdate,
  OperatorProfileUpdate,
  OperatorRepository,
} from "./operatorRepository.js";
import {
  evaluateDirectoryReadiness,
  requiredProfileClaims,
} from "./profileProvenance.js";

export interface OperatorProfileServiceDependencies {
  repository: OperatorRepository;
  now?: () => Date;
}

function sameStringMultiset(
  left: readonly string[],
  right: readonly string[],
): boolean {
  if (left.length !== right.length) {
    return false;
  }
  const normalizedLeft = [...left].sort();
  const normalizedRight = [...right].sort();
  return normalizedLeft.every(
    (value, index) => value === normalizedRight[index],
  );
}

export class OperatorProfileService {
  private readonly repository: OperatorRepository;
  private readonly now: () => Date;

  constructor(dependencies: OperatorProfileServiceDependencies) {
    this.repository = dependencies.repository;
    this.now = dependencies.now ?? (() => new Date());
  }

  /**
   * Loads the operator account, profile, department, and existing associated
   * clinics. A missing account, a non-operator account, or a missing profile
   * all map to the same not-found error.
   */
  private async loadView(userId: string): Promise<OperatorProfileView> {
    const [account, profile] = await Promise.all([
      this.repository.findAccountById(userId),
      this.repository.findProfileByUserId(userId),
    ]);

    if (!account || account.role !== "operator" || !profile) {
      throw operatorProfileNotFound();
    }

    const [department, specialties, clinics] = await Promise.all([
      this.repository.findDepartmentById(profile.departmentId),
      this.repository.findDepartmentsByIds([
        profile.departmentId,
        ...profile.specialtyDepartmentIds,
      ]),
      this.repository.findClinicsByIds(profile.clinicIds),
    ]);

    return { account, profile, department, specialties, clinics };
  }

  private toOwnProfile(view: OperatorProfileView): OperatorOwnProfileDto {
    const readiness =
      view.profile.directoryRecordType === "real"
        ? evaluateDirectoryReadiness(
            view.profile,
            view.account.name,
            this.now(),
          )
        : undefined;
    return toOperatorOwnProfileDto(view, readiness, this.now());
  }

  async getOwnProfile(userId: string): Promise<OperatorOwnProfileDto> {
    return this.toOwnProfile(await this.loadView(userId));
  }

  async updateOwnProfile(
    userId: string,
    rawInput: unknown,
  ): Promise<OperatorOwnProfileDto> {
    const input: OperatorProfileUpdateInput = parseWithZod(
      operatorProfileUpdateSchema,
      rawInput,
    );

    const [currentProfile, currentAccount] = await Promise.all([
      this.repository.findProfileByUserId(userId),
      this.repository.findAccountById(userId),
    ]);
    if (!currentProfile) {
      throw operatorProfileNotFound();
    }
    const primaryDepartmentId =
      input.departmentId?.toLowerCase() ?? currentProfile.departmentId;
    const primaryDepartment = input.departmentId !== undefined
      ? await this.repository.findDepartmentById(primaryDepartmentId)
      : null;
    if (
      input.departmentId !== undefined &&
      (!primaryDepartment || !primaryDepartment.isActive)
    ) {
      throw invalidReference(
        "departmentId",
        "The referenced active department does not exist.",
      );
    }
    const specialtyDepartmentIds = (
      input.specialtyDepartmentIds ?? currentProfile.specialtyDepartmentIds
    ).map((id) => id.toLowerCase());
    if (specialtyDepartmentIds.includes(primaryDepartmentId)) {
      throw invalidReference(
        "specialtyDepartmentIds",
        "Additional specialties must not repeat the primary department.",
      );
    }
    if (
      input.specialtyDepartmentIds !== undefined &&
      specialtyDepartmentIds.length > 0
    ) {
      const departments = await this.repository.findDepartmentsByIds(
        specialtyDepartmentIds,
      );
      if (
        departments.length !== specialtyDepartmentIds.length ||
        departments.some((department) => !department.isActive)
      ) {
        throw invalidReference(
          "specialtyDepartmentIds",
          "Every specialty must reference a distinct active department.",
        );
      }
    }

    // Only real, normalized value changes belong in the patch. This keeps
    // no-op submissions (the dashboard form resends every field) from
    // invalidating an approved directory listing.
    const update: OperatorProfileUpdate = { set: {}, unset: [] };
    if (input.bio === null) {
      if (currentProfile.bio !== undefined) {
        update.unset.push("bio");
      }
    } else if (input.bio !== undefined && input.bio !== currentProfile.bio) {
      update.set.bio = input.bio;
    }
    if (input.experienceYears === null) {
      if (currentProfile.experienceYears !== undefined) {
        update.unset.push("experienceYears");
      }
    } else if (
      input.experienceYears !== undefined &&
      input.experienceYears !== currentProfile.experienceYears
    ) {
      update.set.experienceYears = input.experienceYears;
    }
    if (
      input.qualifications !== undefined &&
      !sameStringMultiset(
        input.qualifications,
        currentProfile.qualifications,
      )
    ) {
      update.set.qualifications = input.qualifications;
    }
    if (
      input.departmentId !== undefined &&
      primaryDepartmentId !== currentProfile.departmentId.toLowerCase()
    ) {
      update.set.departmentId = primaryDepartmentId;
    }
    if (input.professionalTitle === null) {
      if (currentProfile.professionalTitle !== undefined) {
        update.unset.push("professionalTitle");
      }
    } else if (
      input.professionalTitle !== undefined &&
      input.professionalTitle !== currentProfile.professionalTitle
    ) {
      update.set.professionalTitle = input.professionalTitle;
    }
    if (
      input.specialtyDepartmentIds !== undefined &&
      !sameStringMultiset(
        specialtyDepartmentIds,
        currentProfile.specialtyDepartmentIds.map((id) => id.toLowerCase()),
      )
    ) {
      update.set.specialtyDepartmentIds = specialtyDepartmentIds;
    }

    // Personal/account fields live on the User document. They are sent as an
    // explicit allowlisted patch; role, status, and email are never included.
    const account: OperatorAccountUpdate = { set: {}, unset: [] };
    if (
      input.name !== undefined &&
      (currentAccount === null ||
        currentAccount.name.trim() !== input.name)
    ) {
      account.set.name = input.name;
    }
    if (input.phone === null) {
      account.unset.push("phone");
    } else if (input.phone !== undefined) {
      account.set.phone = input.phone;
    }
    if (input.avatarUrl === null) {
      account.unset.push("avatarUrl");
    } else if (input.avatarUrl !== undefined) {
      account.set.avatarUrl = input.avatarUrl;
    }
    if (
      Object.keys(account.set).length > 0 ||
      account.unset.length > 0
    ) {
      update.account = account;
    }

    const updated = await this.repository.updateProfileByUserId(
      userId,
      update,
    );
    if (!updated) {
      throw operatorProfileNotFound();
    }

    return this.toOwnProfile(await this.loadView(userId));
  }

  async submitProfileProvenance(
    userId: string,
    rawInput: unknown,
  ): Promise<OperatorOwnProfileDto> {
    const input: AddOperatorProfileProvenanceInput = parseWithZod(
      addOperatorProfileProvenanceSchema,
      rawInput,
    );
    const view = await this.loadView(userId);
    const claimExists = requiredProfileClaims(
      view.profile,
      view.account.name,
    ).some(
      (claim) =>
        claim.field === input.field && claim.claimKey === input.claimKey,
    );
    if (!claimExists) {
      throw invalidReference(
        "claimKey",
        "The source must refer to a claim currently present on this profile.",
      );
    }
    const checkedAt = new Date(input.checkedAt);
    if (checkedAt.getTime() > this.now().getTime()) {
      throw invalidReference("checkedAt", "Source check date cannot be in the future.");
    }
    const updated = await this.repository.addProfileProvenance({
      userId,
      source: { ...input, checkedAt },
    });
    if (updated === "limit-reached") {
      throw invalidReference(
        "profileProvenance",
        "The maximum number of source references has been reached.",
      );
    }
    if (!updated) {
      throw operatorProfileNotFound();
    }
    return this.toOwnProfile(await this.loadView(userId));
  }

  /**
   * Associates an existing clinic. Per the confirmed project policy, any
   * existing clinic may be associated regardless of its verification status;
   * public discovery continues to expose verified clinics only.
   */
  async addClinicAssociation(
    userId: string,
    clinicId: string,
  ): Promise<OperatorOwnProfileDto> {
    const profile = await this.repository.findProfileByUserId(userId);
    if (!profile) {
      throw operatorProfileNotFound();
    }

    const normalizedClinicId = clinicId.toLowerCase();
    const clinics = await this.repository.findClinicsByIds([
      normalizedClinicId,
    ]);
    if (clinics.length === 0) {
      throw resourceNotFound();
    }

    const result = await this.repository.addClinicAssociation(
      userId,
      normalizedClinicId,
    );
    if (result === "missing-profile") {
      throw operatorProfileNotFound();
    }
    if (result === "duplicate") {
      throw clinicAlreadyAssociated();
    }
    if (result === "limit-reached") {
      throw clinicAssociationLimitReached();
    }

    return this.toOwnProfile(await this.loadView(userId));
  }

  async removeClinicAssociation(
    userId: string,
    clinicId: string,
  ): Promise<OperatorOwnProfileDto> {
    const profile = await this.repository.findProfileByUserId(userId);
    if (!profile) {
      throw operatorProfileNotFound();
    }

    const result = await this.repository.removeClinicAssociation(
      userId,
      clinicId.toLowerCase(),
    );
    if (result === "missing-profile") {
      throw operatorProfileNotFound();
    }
    if (result === "missing-association") {
      throw resourceNotFound();
    }

    return this.toOwnProfile(await this.loadView(userId));
  }

  /**
   * Returns a rejected application to pending after the operator has updated
   * its information. The previous rejection and verification outcome are
   * cleared; the Admin remains the only actor that can verify.
   */
  async resubmitVerification(
    userId: string,
  ): Promise<OperatorOwnProfileDto> {
    const profile = await this.repository.findProfileByUserId(userId);
    if (!profile) {
      throw operatorProfileNotFound();
    }
    if (profile.verificationStatus !== "rejected") {
      throw resubmissionNotAllowed();
    }

    const updated = await this.repository.resubmitVerification({
      userId,
      submittedAt: this.now(),
      audit: {
        actorType: "user",
        actorId: userId,
        actorRole: "operator",
        action: "operator.verification.resubmitted",
        entityType: "OperatorProfile",
        entityId: profile.id,
        redactedSummary: "Operator resubmitted verification application",
      },
    });
    if (!updated) {
      throw verificationConflict();
    }
    return this.toOwnProfile(await this.loadView(userId));
  }

  /**
   * Doctor self-scoped BM&DC registration submission or correction. The
   * normalized number is checked for duplicate active claims before writing;
   * changing a confirmed number resets the BM&DC confirmation to pending.
   * No official BM&DC status is inferred from the submitted number alone.
   */
  async submitBmdcRegistration(
    userId: string,
    rawInput: unknown,
  ): Promise<OperatorOwnProfileDto> {
    const input: BmdcRegistrationSubmitInput = parseWithZod(
      bmdcRegistrationSubmitSchema,
      rawInput,
    );
    const originalNumber = input.registrationNumber.trim();
    const normalizedNumber =
      normalizeBmdcRegistrationNumber(originalNumber);
    if (!isValidNormalizedBmdcRegistrationNumber(normalizedNumber)) {
      throw invalidReference(
        "registrationNumber",
        "BM&DC registration number must contain 4 to 64 letters/digits separated by single hyphens after normalization.",
      );
    }

    const profile = await this.repository.findProfileByUserId(userId);
    if (!profile) {
      throw operatorProfileNotFound();
    }
    const existingClaim =
      await this.repository.findProfileByBmdcRegistrationNumber(
        normalizedNumber,
      );
    if (existingClaim && existingClaim.userId !== userId) {
      throw bmdcRegistrationAlreadyInUse();
    }

    // Audit summary deliberately omits the registration number itself.
    const result = await this.repository.submitBmdcRegistration({
      userId,
      normalizedNumber,
      originalNumber,
      submittedAt: this.now(),
      audit: {
        actorType: "user",
        actorId: userId,
        actorRole: "operator",
        action: "operator.bmdc.registration_submitted",
        entityType: "OperatorProfile",
        entityId: profile.id,
        redactedSummary:
          "Operator submitted BM&DC registration number for review",
      },
    });
    if (result === "duplicate") {
      throw bmdcRegistrationAlreadyInUse();
    }
    if (result === "missing-profile") {
      throw operatorProfileNotFound();
    }
    return this.toOwnProfile(await this.loadView(userId));
  }

  /**
   * Verified-only projection of the operator's own public profile. Pending or
   * rejected operators are refused even though their account is active.
   */
  async getPublicProfile(userId: string): Promise<OperatorPublicProfileDto> {
    const view = await this.loadView(userId);
    if (view.profile.verificationStatus !== "verified") {
      throw operatorNotVerified();
    }
    if (
      view.profile.directoryRecordType === "real" &&
      (view.profile.directoryReviewStatus !== "approved" ||
        !view.profile.directoryApprovalExpiresAt ||
        view.profile.directoryApprovalExpiresAt.getTime() <= this.now().getTime())
    ) {
      throw directoryApprovalRequired();
    }
    return toOperatorPublicProfileDto(view);
  }
}
