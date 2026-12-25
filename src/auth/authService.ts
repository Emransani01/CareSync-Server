import { Types } from "mongoose";

import type { AuthConfig } from "../config/auth.js";
import type { UserRole } from "../models/shared/enums.js";
import { AppError } from "../utils/appError.js";
import { parseWithZod } from "../utils/validation.js";
import {
  patientProfileUpdateSchema,
  type PatientProfileUpdateInput,
} from "../validation/profile.schemas.js";
import type {
  AuthRepository,
  AuthUserRecord,
  CreateOperatorProfileInput,
  UserProfileUpdate,
} from "./authRepository.js";
import { hashPassword, verifyPassword } from "./password.js";
import {
  generateRefreshFamilyId,
  generateRefreshToken,
  hashRefreshToken,
  signAccessToken,
} from "./tokens.js";

export interface PublicUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  status: AuthUserRecord["status"];
  emailVerified: boolean;
  emailVerifiedAt?: Date;
  avatarUrl?: string;
  phone?: string;
  bio?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface IssuedAuthResult {
  user: PublicUser;
  accessToken: string;
  tokenType: "Bearer";
  expiresIn: number;
  refreshToken: string;
  refreshExpiresAt: Date;
}

export interface PatientRegistrationInput {
  name: string;
  email: string;
  password: string;
  avatarUrl?: string;
}

export interface OperatorRegistrationInput extends PatientRegistrationInput {
  licenseNumber: string;
  departmentId: string;
  clinicIds: readonly string[];
  bio?: string;
  qualifications?: string[];
  experienceYears?: number;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface OperatorDirectoryNameInvalidator {
  /**
   * Called before an account name change is persisted so an approved real
   * directory listing can never remain public under the new, unsourced name.
   */
  invalidateDirectoryReviewForNameChange(userId: string): Promise<void>;
}

export interface AuthServiceDependencies {
  repository: AuthRepository;
  config: AuthConfig;
  now?: () => Date;
  operatorDirectoryNameInvalidator?: OperatorDirectoryNameInvalidator;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

export function toPublicUser(user: AuthUserRecord): PublicUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    status: user.status,
    emailVerified: user.emailVerified,
    ...(user.emailVerifiedAt !== undefined
      ? { emailVerifiedAt: user.emailVerifiedAt }
      : {}),
    ...(user.avatarUrl !== undefined ? { avatarUrl: user.avatarUrl } : {}),
    ...(user.phone !== undefined ? { phone: user.phone } : {}),
    ...(user.bio !== undefined ? { bio: user.bio } : {}),
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

function invalidCredentials(): AppError {
  return new AppError(
    401,
    "AUTH_INVALID_CREDENTIALS",
    "Invalid email or password.",
  );
}

function invalidRefreshToken(): AppError {
  return new AppError(
    401,
    "AUTH_INVALID_REFRESH_TOKEN",
    "Invalid or expired refresh session. Please sign in again.",
  );
}

function refreshReused(): AppError {
  return new AppError(
    401,
    "AUTH_REFRESH_REUSED",
    "Refresh token reuse detected. Please sign in again.",
  );
}

function suspendedAccount(): AppError {
  return new AppError(
    403,
    "AUTH_ACCOUNT_SUSPENDED",
    "This account is suspended.",
  );
}

export class AuthService {
  private readonly repository: AuthRepository;
  private readonly config: AuthConfig;
  private readonly now: () => Date;
  private readonly operatorDirectoryNameInvalidator:
    | OperatorDirectoryNameInvalidator
    | undefined;

  constructor(dependencies: AuthServiceDependencies) {
    this.repository = dependencies.repository;
    this.config = dependencies.config;
    this.now = dependencies.now ?? (() => new Date());
    this.operatorDirectoryNameInvalidator =
      dependencies.operatorDirectoryNameInvalidator;
  }

  private async issueSession(user: AuthUserRecord): Promise<IssuedAuthResult> {
    if (user.status !== "active") {
      throw suspendedAccount();
    }

    const now = this.now();
    const refreshToken = generateRefreshToken();
    const refreshExpiresAt = new Date(
      now.getTime() + this.config.refreshTokenTtlSeconds * 1000,
    );

    await this.repository.createRefreshSession({
      userId: user.id,
      tokenHash: hashRefreshToken(refreshToken),
      familyId: generateRefreshFamilyId(),
      expiresAt: refreshExpiresAt,
    });

    return {
      user: toPublicUser(user),
      accessToken: signAccessToken(user, this.config),
      tokenType: "Bearer",
      expiresIn: this.config.accessTokenTtlSeconds,
      refreshToken,
      refreshExpiresAt,
    };
  }

  async issueSessionForUser(user: AuthUserRecord): Promise<IssuedAuthResult> {
    return this.issueSession(user);
  }

  private async createAccount(
    input: PatientRegistrationInput,
    role: "patient" | "operator",
    operatorProfile?: Omit<
      CreateOperatorProfileInput,
      "userId" | "verificationStatus"
    >,
  ): Promise<AuthUserRecord> {
    if (role === "operator" && operatorProfile) {
      const department = await this.repository.findActiveDepartmentById(
        operatorProfile.departmentId,
      );
      if (!department) {
        throw new AppError(400, "VALIDATION_ERROR", "Request validation failed.", [
          {
            path: "departmentId",
            code: "custom",
            message: "The selected department does not exist or is inactive.",
          },
        ]);
      }
    }

    const email = input.email.trim().toLowerCase();
    const existing = await this.repository.findUserByEmail(email);
    if (existing) {
      throw new AppError(
        409,
        "AUTH_EMAIL_ALREADY_REGISTERED",
        "An account with this email address already exists.",
      );
    }

    const passwordHash = await hashPassword(input.password);

    let user: AuthUserRecord;
    try {
      user = await this.repository.createUser({
        name: input.name.trim(),
        email,
        passwordHash,
        role,
        status: "active",
        emailVerified: false,
        ...(input.avatarUrl !== undefined
          ? { avatarUrl: input.avatarUrl }
          : {}),
      });
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new AppError(
          409,
          "AUTH_EMAIL_ALREADY_REGISTERED",
          "An account with this email address already exists.",
        );
      }
      throw error;
    }

    if (role === "operator" && operatorProfile) {
      try {
        await this.repository.createOperatorProfile({
          ...operatorProfile,
          userId: user.id,
          verificationStatus: "pending",
        });
      } catch (error) {
        // Compensate for the partial registration so no profile-less operator
        // account is left behind. The password hash is never logged.
        try {
          await this.repository.deleteUserById(user.id);
        } catch {
          // Preserve the original registration failure.
        }
        throw error;
      }
    }

    return user;
  }

  async registerPatient(
    input: PatientRegistrationInput,
  ): Promise<IssuedAuthResult> {
    const user = await this.createAccount(input, "patient");
    return this.issueSession(user);
  }

  async registerOperator(
    input: OperatorRegistrationInput,
  ): Promise<IssuedAuthResult> {
    const user = await this.createAccount(input, "operator", {
      licenseNumber: input.licenseNumber,
      departmentId: input.departmentId,
      clinicIds: input.clinicIds,
      ...(input.bio !== undefined ? { bio: input.bio } : {}),
      ...(input.qualifications !== undefined
        ? { qualifications: input.qualifications }
        : {}),
      ...(input.experienceYears !== undefined
        ? { experienceYears: input.experienceYears }
        : {}),
      verificationSubmittedAt: this.now(),
    });
    return this.issueSession(user);
  }

  async login(input: LoginInput): Promise<IssuedAuthResult> {
    const email = input.email.trim().toLowerCase();
    const user = await this.repository.findUserByEmail(email, {
      includePasswordHash: true,
    });

    const passwordValid = await verifyPassword(
      user?.passwordHash,
      input.password,
    );

    if (!user || !passwordValid) {
      throw invalidCredentials();
    }

    if (user.status !== "active") {
      throw suspendedAccount();
    }

    return this.issueSession(user);
  }

  /**
   * Rotates a refresh session using an atomic compare-and-set on the old
   * session. Presenting an already-revoked/rotated token revokes the entire
   * session family and fails closed.
   */
  async refresh(rawRefreshToken: string): Promise<IssuedAuthResult> {
    const now = this.now();
    const tokenHash = hashRefreshToken(rawRefreshToken);
    const session =
      await this.repository.findRefreshSessionByTokenHash(tokenHash);

    if (!session) {
      throw invalidRefreshToken();
    }

    if (session.revokedAt || session.replacedBySessionId) {
      await this.repository.revokeRefreshFamily(session.familyId, now);
      throw refreshReused();
    }

    if (session.expiresAt.getTime() <= now.getTime()) {
      await this.repository.revokeRefreshSession(session.id, now);
      throw invalidRefreshToken();
    }

    const user = await this.repository.findUserById(session.userId);
    if (!user) {
      await this.repository.revokeRefreshFamily(session.familyId, now);
      throw invalidRefreshToken();
    }

    if (user.status !== "active") {
      await this.repository.revokeRefreshFamily(session.familyId, now);
      throw suspendedAccount();
    }

    const newSessionId = new Types.ObjectId().toHexString();
    const rotated = await this.repository.rotateRefreshSession(
      session.id,
      newSessionId,
      now,
    );

    if (!rotated) {
      // Another request rotated or revoked this session concurrently.
      await this.repository.revokeRefreshFamily(session.familyId, now);
      throw refreshReused();
    }

    const newRefreshToken = generateRefreshToken();
    const newExpiresAt = new Date(
      now.getTime() + this.config.refreshTokenTtlSeconds * 1000,
    );

    await this.repository.createRefreshSession({
      id: newSessionId,
      userId: session.userId,
      tokenHash: hashRefreshToken(newRefreshToken),
      familyId: session.familyId,
      expiresAt: newExpiresAt,
    });

    return {
      user: toPublicUser(user),
      accessToken: signAccessToken(user, this.config),
      tokenType: "Bearer",
      expiresIn: this.config.accessTokenTtlSeconds,
      refreshToken: newRefreshToken,
      refreshExpiresAt: newExpiresAt,
    };
  }

  async logout(rawRefreshToken: string | undefined): Promise<void> {
    if (!rawRefreshToken) {
      return;
    }

    const tokenHash = hashRefreshToken(rawRefreshToken);
    const session =
      await this.repository.findRefreshSessionByTokenHash(tokenHash);

    if (session && !session.revokedAt) {
      await this.repository.revokeRefreshSession(session.id, this.now());
    }
  }

  /**
   * Updates the authenticated user's own personal profile. Ownership comes
   * exclusively from the session user id; no client-supplied user id is read.
   */
  async updateProfile(
    userId: string,
    rawInput: unknown,
  ): Promise<PublicUser> {
    const input: PatientProfileUpdateInput = parseWithZod(
      patientProfileUpdateSchema,
      rawInput,
    );
    if (input.name !== undefined) {
      const currentUser = await this.repository.findUserById(userId);
      if (
        currentUser &&
        currentUser.name.trim() !== input.name &&
        this.operatorDirectoryNameInvalidator
      ) {
        // Fail-safe ordering: hide an approved real directory listing before
        // the changed name can become publicly visible on the User document.
        await this.operatorDirectoryNameInvalidator.invalidateDirectoryReviewForNameChange(
          userId,
        );
      }
    }
    const update: UserProfileUpdate = { set: {}, unset: [] };
    if (input.name !== undefined) {
      update.set.name = input.name;
    }
    if (input.phone === null) {
      update.unset.push("phone");
    } else if (input.phone !== undefined) {
      update.set.phone = input.phone;
    }
    if (input.bio === null) {
      update.unset.push("bio");
    } else if (input.bio !== undefined) {
      update.set.bio = input.bio;
    }
    if (input.avatarUrl === null) {
      update.unset.push("avatarUrl");
    } else if (input.avatarUrl !== undefined) {
      update.set.avatarUrl = input.avatarUrl;
    }
    const updated = await this.repository.updateUserProfile(userId, update);
    if (!updated) {
      throw new AppError(
        401,
        "AUTH_INVALID_TOKEN",
        "Invalid or expired access token.",
      );
    }
    return toPublicUser(updated);
  }

  /** Persists a server-side uploaded profile image URL for the user. */
  async updateAvatar(userId: string, avatarUrl: string): Promise<PublicUser> {
    const updated = await this.repository.updateUserProfile(userId, {
      set: { avatarUrl },
      unset: [],
    });
    if (!updated) {
      throw new AppError(
        401,
        "AUTH_INVALID_TOKEN",
        "Invalid or expired access token.",
      );
    }
    return toPublicUser(updated);
  }

  /**
   * Resolves the current active user for access-token authentication.
   * Database role/status are authoritative over stale token claims.
   */
  async getActiveUser(userId: string): Promise<AuthUserRecord> {
    const user = await this.repository.findUserById(userId);
    if (!user) {
      throw new AppError(
        401,
        "AUTH_INVALID_TOKEN",
        "Invalid or expired access token.",
      );
    }
    if (user.status !== "active") {
      throw suspendedAccount();
    }
    return user;
  }
}
