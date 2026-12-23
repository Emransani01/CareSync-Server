import { Types } from "mongoose";

import type {
  AuthRepository,
  AuthUserRecord,
  CreateOperatorProfileInput,
  CreateRefreshSessionInput,
  CreateUserInput,
  RefreshSessionRecord,
  UserProfileUpdate,
} from "../../src/auth/authRepository.js";

function cloneUser(user: AuthUserRecord): AuthUserRecord {
  return {
    ...user,
    ...(user.emailVerifiedAt
      ? { emailVerifiedAt: new Date(user.emailVerifiedAt.getTime()) }
      : {}),
    createdAt: new Date(user.createdAt.getTime()),
    updatedAt: new Date(user.updatedAt.getTime()),
  };
}

function cloneSession(session: RefreshSessionRecord): RefreshSessionRecord {
  return {
    ...session,
    expiresAt: new Date(session.expiresAt.getTime()),
    ...(session.revokedAt
      ? { revokedAt: new Date(session.revokedAt.getTime()) }
      : {}),
    createdAt: new Date(session.createdAt.getTime()),
    updatedAt: new Date(session.updatedAt.getTime()),
  };
}

function duplicateKeyError(): Error & { code: number } {
  return Object.assign(new Error("Synthetic duplicate key"), { code: 11000 });
}

/**
 * In-memory implementation of the auth persistence boundary for unit and
 * HTTP tests. It never connects to MongoDB.
 */
export class InMemoryAuthRepository implements AuthRepository {
  private readonly users = new Map<string, AuthUserRecord>();
  private readonly sessions = new Map<string, RefreshSessionRecord>();
  private readonly profiles = new Map<string, CreateOperatorProfileInput>();
  private readonly departments = new Map<
    string,
    { id: string; name: string; isActive: boolean }
  >();
  private readonly now: () => Date;

  public readonly deletedUserIds: string[] = [];
  public failNextOperatorProfileCreation = false;

  constructor(now: () => Date = () => new Date()) {
    this.now = now;
  }

  async findUserByEmail(
    email: string,
    options: { includePasswordHash?: boolean } = {},
  ): Promise<AuthUserRecord | null> {
    const normalized = email.trim().toLowerCase();
    for (const user of this.users.values()) {
      if (user.email === normalized) {
        const copy = cloneUser(user);
        if (!options.includePasswordHash) {
          delete copy.passwordHash;
        }
        return copy;
      }
    }
    return null;
  }

  async findUserById(userId: string): Promise<AuthUserRecord | null> {
    const user = this.users.get(userId);
    return user ? cloneUser(user) : null;
  }

  async findUserByGoogleId(googleId: string): Promise<AuthUserRecord | null> {
    for (const user of this.users.values()) {
      if (user.googleId === googleId) {
        return cloneUser(user);
      }
    }
    return null;
  }

  async createUser(input: CreateUserInput): Promise<AuthUserRecord> {
    const normalizedEmail = input.email.trim().toLowerCase();
    for (const user of this.users.values()) {
      if (user.email === normalizedEmail) {
        throw duplicateKeyError();
      }
      if (input.googleId && user.googleId === input.googleId) {
        throw duplicateKeyError();
      }
    }

    const timestamp = this.now();
    const user: AuthUserRecord = {
      id: new Types.ObjectId().toHexString(),
      name: input.name,
      email: normalizedEmail,
      ...(input.passwordHash !== undefined
        ? { passwordHash: input.passwordHash }
        : {}),
      ...(input.googleId !== undefined ? { googleId: input.googleId } : {}),
      role: input.role,
      status: input.status,
      emailVerified: input.emailVerified,
      ...(input.emailVerifiedAt !== undefined
        ? { emailVerifiedAt: new Date(input.emailVerifiedAt.getTime()) }
        : {}),
      ...(input.avatarUrl !== undefined ? { avatarUrl: input.avatarUrl } : {}),
      ...(input.phone !== undefined ? { phone: input.phone } : {}),
      ...(input.bio !== undefined ? { bio: input.bio } : {}),
      createdAt: new Date(timestamp.getTime()),
      updatedAt: new Date(timestamp.getTime()),
    };
    this.users.set(user.id, user);
    return cloneUser(user);
  }

  async updateUserProfile(
    userId: string,
    update: UserProfileUpdate,
  ): Promise<AuthUserRecord | null> {
    const user = this.users.get(userId);
    if (!user) {
      return null;
    }
    if (update.set.name !== undefined) {
      user.name = update.set.name;
    }
    if (update.set.phone !== undefined) {
      user.phone = update.set.phone;
    }
    if (update.set.bio !== undefined) {
      user.bio = update.set.bio;
    }
    if (update.set.avatarUrl !== undefined) {
      user.avatarUrl = update.set.avatarUrl;
    }
    for (const field of update.unset) {
      delete user[field];
    }
    user.updatedAt = this.now();
    return cloneUser(user);
  }

  async deleteUserById(userId: string): Promise<void> {
    this.deletedUserIds.push(userId);
    this.users.delete(userId);
  }

  async createOperatorProfile(
    input: CreateOperatorProfileInput,
  ): Promise<void> {
    if (this.failNextOperatorProfileCreation) {
      this.failNextOperatorProfileCreation = false;
      throw new Error("Synthetic operator profile failure");
    }
    this.profiles.set(input.userId, { ...input });
  }

  async findActiveDepartmentById(
    departmentId: string,
  ): Promise<{ id: string; name: string } | null> {
    const department = this.departments.get(departmentId.toLowerCase());
    return department && department.isActive
      ? { id: department.id, name: department.name }
      : null;
  }

  addDepartment(input: {
    id?: string;
    name: string;
    isActive?: boolean;
  }): string {
    const id = (input.id ?? new Types.ObjectId().toHexString()).toLowerCase();
    this.departments.set(id, {
      id,
      name: input.name,
      isActive: input.isActive ?? true,
    });
    return id;
  }

  async linkGoogleAccount(
    userId: string,
    googleId: string,
    verifiedAt: Date,
  ): Promise<AuthUserRecord | null> {
    const user = this.users.get(userId);
    if (!user || user.googleId !== undefined) {
      return null;
    }
    for (const existing of this.users.values()) {
      if (existing.id !== userId && existing.googleId === googleId) {
        return null;
      }
    }
    user.googleId = googleId;
    user.emailVerified = true;
    user.emailVerifiedAt = new Date(verifiedAt.getTime());
    user.updatedAt = new Date(verifiedAt.getTime());
    return cloneUser(user);
  }

  async hasAdmin(): Promise<boolean> {
    for (const user of this.users.values()) {
      if (user.role === "admin") {
        return true;
      }
    }
    return false;
  }

  async createRefreshSession(
    input: CreateRefreshSessionInput,
  ): Promise<RefreshSessionRecord> {
    for (const session of this.sessions.values()) {
      if (session.tokenHash === input.tokenHash) {
        throw duplicateKeyError();
      }
    }
    const timestamp = this.now();
    const id = input.id ?? new Types.ObjectId().toHexString();
    const session: RefreshSessionRecord = {
      id,
      userId: input.userId,
      tokenHash: input.tokenHash,
      familyId: input.familyId,
      expiresAt: new Date(input.expiresAt.getTime()),
      createdAt: new Date(timestamp.getTime()),
      updatedAt: new Date(timestamp.getTime()),
    };
    this.sessions.set(id, session);
    return cloneSession(session);
  }

  async findRefreshSessionByTokenHash(
    tokenHash: string,
  ): Promise<RefreshSessionRecord | null> {
    for (const session of this.sessions.values()) {
      if (session.tokenHash === tokenHash) {
        return cloneSession(session);
      }
    }
    return null;
  }

  async rotateRefreshSession(
    sessionId: string,
    newSessionId: string,
    revokedAt: Date,
  ): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (
      !session ||
      session.revokedAt !== undefined ||
      session.replacedBySessionId !== undefined ||
      session.expiresAt.getTime() <= revokedAt.getTime()
    ) {
      return false;
    }
    session.revokedAt = new Date(revokedAt.getTime());
    session.replacedBySessionId = newSessionId;
    session.updatedAt = new Date(revokedAt.getTime());
    return true;
  }

  async revokeRefreshSession(
    sessionId: string,
    revokedAt: Date,
  ): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session && session.revokedAt === undefined) {
      session.revokedAt = new Date(revokedAt.getTime());
      session.updatedAt = new Date(revokedAt.getTime());
    }
  }

  async revokeRefreshFamily(familyId: string, revokedAt: Date): Promise<void> {
    for (const session of this.sessions.values()) {
      if (session.familyId === familyId && session.revokedAt === undefined) {
        session.revokedAt = new Date(revokedAt.getTime());
        session.updatedAt = new Date(revokedAt.getTime());
      }
    }
  }

  revokeSessionsForUser(userId: string, revokedAt: Date): number {
    let count = 0;
    for (const session of this.sessions.values()) {
      if (session.userId === userId && session.revokedAt === undefined) {
        session.revokedAt = new Date(revokedAt.getTime());
        session.updatedAt = new Date(revokedAt.getTime());
        count += 1;
      }
    }
    return count;
  }

  setUserStatus(userId: string, status: AuthUserRecord["status"]): void {
    const user = this.users.get(userId);
    if (user) {
      user.status = status;
      user.updatedAt = this.now();
    }
  }

  setUserRole(userId: string, role: AuthUserRecord["role"]): void {
    const user = this.users.get(userId);
    if (user) {
      user.role = role;
      user.updatedAt = this.now();
    }
  }

  operatorProfileFor(userId: string): CreateOperatorProfileInput | undefined {
    const profile = this.profiles.get(userId);
    return profile ? { ...profile } : undefined;
  }

  allSessions(): RefreshSessionRecord[] {
    return [...this.sessions.values()].map(cloneSession);
  }

  allUsers(): AuthUserRecord[] {
    return [...this.users.values()].map(cloneUser);
  }

  userById(userId: string): AuthUserRecord | undefined {
    const user = this.users.get(userId);
    return user ? cloneUser(user) : undefined;
  }
}
