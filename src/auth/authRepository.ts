import type {
  AccountStatus,
  UserRole,
} from "../models/shared/enums.js";

export interface AuthUserRecord {
  id: string;
  name: string;
  email: string;
  passwordHash?: string;
  googleId?: string;
  role: UserRole;
  status: AccountStatus;
  emailVerified: boolean;
  emailVerifiedAt?: Date;
  avatarUrl?: string;
  phone?: string;
  bio?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateUserInput {
  name: string;
  email: string;
  passwordHash?: string;
  googleId?: string;
  role: UserRole;
  status: AccountStatus;
  emailVerified: boolean;
  emailVerifiedAt?: Date;
  avatarUrl?: string;
  phone?: string;
  bio?: string;
}

/**
 * Explicit self-service profile patch. Clearing an optional field requires an
 * explicit `unset` entry; callers can only update the authenticated user.
 */
export interface UserProfileUpdate {
  set: {
    name?: string;
    phone?: string;
    bio?: string;
    avatarUrl?: string;
  };
  unset: ("phone" | "bio" | "avatarUrl")[];
}

export interface ActiveDepartmentRecord {
  id: string;
  name: string;
}

export interface CreateOperatorProfileInput {
  userId: string;
  licenseNumber: string;
  departmentId: string;
  clinicIds: readonly string[];
  bio?: string;
  qualifications?: string[];
  experienceYears?: number;
  verificationStatus: "pending";
  verificationSubmittedAt: Date;
}

export interface RefreshSessionRecord {
  id: string;
  userId: string;
  tokenHash: string;
  familyId: string;
  expiresAt: Date;
  revokedAt?: Date;
  replacedBySessionId?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateRefreshSessionInput {
  id?: string;
  userId: string;
  tokenHash: string;
  familyId: string;
  expiresAt: Date;
}

/**
 * Persistence boundary for authentication services. Tests use an in-memory
 * implementation; production wiring uses the Mongoose implementation.
 */
export interface AuthRepository {
  findUserByEmail(
    email: string,
    options?: { includePasswordHash?: boolean },
  ): Promise<AuthUserRecord | null>;
  findUserById(userId: string): Promise<AuthUserRecord | null>;
  findUserByGoogleId(googleId: string): Promise<AuthUserRecord | null>;
  createUser(input: CreateUserInput): Promise<AuthUserRecord>;
  updateUserProfile(
    userId: string,
    update: UserProfileUpdate,
  ): Promise<AuthUserRecord | null>;
  /** Compensating rollback for a just-created operator user if profile creation fails. */
  deleteUserById(userId: string): Promise<void>;
  createOperatorProfile(input: CreateOperatorProfileInput): Promise<void>;
  /** Returns only an existing, active department; used to validate registration. */
  findActiveDepartmentById(
    departmentId: string,
  ): Promise<ActiveDepartmentRecord | null>;
  linkGoogleAccount(
    userId: string,
    googleId: string,
    verifiedAt: Date,
  ): Promise<AuthUserRecord | null>;
  hasAdmin(): Promise<boolean>;

  createRefreshSession(
    input: CreateRefreshSessionInput,
  ): Promise<RefreshSessionRecord>;
  findRefreshSessionByTokenHash(
    tokenHash: string,
  ): Promise<RefreshSessionRecord | null>;
  rotateRefreshSession(
    sessionId: string,
    newSessionId: string,
    revokedAt: Date,
  ): Promise<boolean>;
  revokeRefreshSession(sessionId: string, revokedAt: Date): Promise<void>;
  revokeRefreshFamily(familyId: string, revokedAt: Date): Promise<void>;
}
