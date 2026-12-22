import { parseWithZod } from "../utils/validation.js";
import {
  operatorProfileUpdateSchema,
  type OperatorProfileUpdateInput,
} from "../validation/operator.schemas.js";
import {
  toOperatorOwnProfileDto,
  toOperatorPublicProfileDto,
  type OperatorOwnProfileDto,
  type OperatorProfileView,
  type OperatorPublicProfileDto,
} from "./operatorDtos.js";
import {
  clinicAlreadyAssociated,
  clinicAssociationLimitReached,
  invalidReference,
  operatorNotVerified,
  operatorProfileNotFound,
  resourceNotFound,
} from "./operatorErrors.js";
import type {
  OperatorAccountUpdate,
  OperatorProfileUpdate,
  OperatorRepository,
} from "./operatorRepository.js";

export interface OperatorProfileServiceDependencies {
  repository: OperatorRepository;
}

export class OperatorProfileService {
  private readonly repository: OperatorRepository;

  constructor(dependencies: OperatorProfileServiceDependencies) {
    this.repository = dependencies.repository;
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

    const [department, clinics] = await Promise.all([
      this.repository.findDepartmentById(profile.departmentId),
      this.repository.findClinicsByIds(profile.clinicIds),
    ]);

    return { account, profile, department, clinics };
  }

  async getOwnProfile(userId: string): Promise<OperatorOwnProfileDto> {
    return toOperatorOwnProfileDto(await this.loadView(userId));
  }

  async updateOwnProfile(
    userId: string,
    rawInput: unknown,
  ): Promise<OperatorOwnProfileDto> {
    const input: OperatorProfileUpdateInput = parseWithZod(
      operatorProfileUpdateSchema,
      rawInput,
    );

    if (input.departmentId !== undefined) {
      const departmentId = input.departmentId.toLowerCase();
      const department =
        await this.repository.findDepartmentById(departmentId);
      if (!department) {
        throw invalidReference(
          "departmentId",
          "The referenced department does not exist.",
        );
      }
    }

    const update: OperatorProfileUpdate = { set: {}, unset: [] };
    if (input.bio === null) {
      update.unset.push("bio");
    } else if (input.bio !== undefined) {
      update.set.bio = input.bio;
    }
    if (input.experienceYears === null) {
      update.unset.push("experienceYears");
    } else if (input.experienceYears !== undefined) {
      update.set.experienceYears = input.experienceYears;
    }
    if (input.qualifications !== undefined) {
      update.set.qualifications = input.qualifications;
    }
    if (input.departmentId !== undefined) {
      update.set.departmentId = input.departmentId.toLowerCase();
    }

    // Personal/account fields live on the User document. They are sent as an
    // explicit allowlisted patch; role, status, and email are never included.
    const account: OperatorAccountUpdate = { set: {}, unset: [] };
    if (input.name !== undefined) {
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

    return toOperatorOwnProfileDto(await this.loadView(userId));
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

    return toOperatorOwnProfileDto(await this.loadView(userId));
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

    return toOperatorOwnProfileDto(await this.loadView(userId));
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
    return toOperatorPublicProfileDto(view);
  }
}
