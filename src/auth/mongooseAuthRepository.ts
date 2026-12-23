import { Types } from "mongoose";

import { Department } from "../models/Department.model.js";
import { OperatorProfile } from "../models/OperatorProfile.model.js";
import { RefreshSession } from "../models/RefreshSession.model.js";
import {
  normalizeEmail,
  User,
  type UserDocument,
} from "../models/User.model.js";
import type {
  AuthRepository,
  AuthUserRecord,
  CreateRefreshSessionInput,
  RefreshSessionRecord,
} from "./authRepository.js";

const OBJECT_ID_HEX_PATTERN = /^[a-f0-9]{24}$/i;

function isObjectIdHex(value: string): boolean {
  return OBJECT_ID_HEX_PATTERN.test(value);
}

function toAuthUserRecord(document: UserDocument): AuthUserRecord {
  return {
    id: document._id.toString(),
    name: document.name,
    email: document.email,
    ...(document.passwordHash !== undefined
      ? { passwordHash: document.passwordHash }
      : {}),
    ...(document.googleId !== undefined ? { googleId: document.googleId } : {}),
    role: document.role,
    status: document.status,
    emailVerified: document.emailVerified,
    ...(document.emailVerifiedAt !== undefined
      ? { emailVerifiedAt: document.emailVerifiedAt }
      : {}),
    ...(document.avatarUrl !== undefined
      ? { avatarUrl: document.avatarUrl }
      : {}),
    ...(document.phone !== undefined ? { phone: document.phone } : {}),
    ...(document.bio !== undefined ? { bio: document.bio } : {}),
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

function toRefreshSessionRecord(
  document: InstanceType<typeof RefreshSession>,
): RefreshSessionRecord {
  return {
    id: document._id.toString(),
    userId: document.userId.toString(),
    tokenHash: document.tokenHash,
    familyId: document.familyId,
    expiresAt: document.expiresAt,
    ...(document.revokedAt !== undefined
      ? { revokedAt: document.revokedAt }
      : {}),
    ...(document.replacedBySessionId !== undefined
      ? { replacedBySessionId: document.replacedBySessionId.toString() }
      : {}),
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

export function createMongooseAuthRepository(): AuthRepository {
  return {
    async findUserByEmail(email, options = {}) {
      const query = User.findOne({ email: normalizeEmail(email) });
      if (options.includePasswordHash) {
        query.select("+passwordHash");
      }
      const document = await query.exec();
      return document ? toAuthUserRecord(document) : null;
    },

    async findUserById(userId) {
      if (!isObjectIdHex(userId)) {
        return null;
      }
      const document = await User.findById(userId).exec();
      return document ? toAuthUserRecord(document) : null;
    },

    async findUserByGoogleId(googleId) {
      if (!googleId) {
        return null;
      }
      const document = await User.findOne({ googleId }).exec();
      return document ? toAuthUserRecord(document) : null;
    },

    async createUser(input) {
      const document = await User.create(input);
      return toAuthUserRecord(document);
    },

    async updateUserProfile(userId, update) {
      if (!isObjectIdHex(userId)) {
        return null;
      }
      const set: Record<string, unknown> = {};
      const unset: Record<string, 1> = {};
      if (update.set.name !== undefined) {
        set.name = update.set.name;
      }
      if (update.set.phone !== undefined) {
        set.phone = update.set.phone;
      }
      if (update.set.bio !== undefined) {
        set.bio = update.set.bio;
      }
      if (update.set.avatarUrl !== undefined) {
        set.avatarUrl = update.set.avatarUrl;
      }
      for (const field of update.unset) {
        unset[field] = 1;
      }
      const document = await User.findOneAndUpdate(
        { _id: userId },
        {
          ...(Object.keys(set).length > 0 ? { $set: set } : {}),
          ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}),
        },
        { returnDocument: "after", runValidators: true },
      ).exec();
      return document ? toAuthUserRecord(document) : null;
    },

    async deleteUserById(userId) {
      if (!isObjectIdHex(userId)) {
        return;
      }
      await User.deleteOne({ _id: userId }).exec();
    },

    async createOperatorProfile(input) {
      await OperatorProfile.create({
        userId: new Types.ObjectId(input.userId),
        licenseNumber: input.licenseNumber,
        departmentId: new Types.ObjectId(input.departmentId),
        clinicIds: input.clinicIds.map((id) => new Types.ObjectId(id)),
        ...(input.bio !== undefined ? { bio: input.bio } : {}),
        ...(input.qualifications !== undefined
          ? { qualifications: input.qualifications }
          : {}),
        ...(input.experienceYears !== undefined
          ? { experienceYears: input.experienceYears }
          : {}),
        verificationStatus: input.verificationStatus,
        verificationSubmittedAt: input.verificationSubmittedAt,
        verificationDocumentIds: [],
      });
    },

    async findActiveDepartmentById(departmentId) {
      if (!isObjectIdHex(departmentId)) {
        return null;
      }
      const document = await Department.findOne({
        _id: new Types.ObjectId(departmentId),
        isActive: true,
      })
        .select({ name: 1 })
        .lean()
        .exec();
      return document
        ? { id: document._id.toString(), name: document.name }
        : null;
    },

    async linkGoogleAccount(userId, googleId, verifiedAt) {
      if (!isObjectIdHex(userId)) {
        return null;
      }
      const document = await User.findOneAndUpdate(
        { _id: userId, googleId: { $exists: false } },
        {
          $set: {
            googleId,
            emailVerified: true,
            emailVerifiedAt: verifiedAt,
          },
        },
        { returnDocument: "after", runValidators: true },
      ).exec();
      return document ? toAuthUserRecord(document) : null;
    },

    async hasAdmin() {
      const existing = await User.exists({ role: "admin" });
      return existing !== null;
    },

    async createRefreshSession(input: CreateRefreshSessionInput) {
      const document = await RefreshSession.create({
        ...(input.id ? { _id: new Types.ObjectId(input.id) } : {}),
        userId: new Types.ObjectId(input.userId),
        tokenHash: input.tokenHash,
        familyId: input.familyId,
        expiresAt: input.expiresAt,
      });
      return toRefreshSessionRecord(document);
    },

    async findRefreshSessionByTokenHash(tokenHash) {
      const document = await RefreshSession.findOne({ tokenHash })
        .select("+tokenHash")
        .exec();
      return document ? toRefreshSessionRecord(document) : null;
    },

    async rotateRefreshSession(sessionId, newSessionId, revokedAt) {
      if (!isObjectIdHex(sessionId) || !isObjectIdHex(newSessionId)) {
        return false;
      }
      const result = await RefreshSession.updateOne(
        {
          _id: new Types.ObjectId(sessionId),
          revokedAt: { $exists: false },
          replacedBySessionId: { $exists: false },
          expiresAt: { $gt: revokedAt },
        },
        {
          $set: {
            revokedAt,
            replacedBySessionId: new Types.ObjectId(newSessionId),
          },
        },
      ).exec();
      return result.modifiedCount === 1;
    },

    async revokeRefreshSession(sessionId, revokedAt) {
      if (!isObjectIdHex(sessionId)) {
        return;
      }
      await RefreshSession.updateOne(
        {
          _id: new Types.ObjectId(sessionId),
          revokedAt: { $exists: false },
        },
        { $set: { revokedAt } },
      ).exec();
    },

    async revokeRefreshFamily(familyId, revokedAt) {
      await RefreshSession.updateMany(
        { familyId, revokedAt: { $exists: false } },
        { $set: { revokedAt } },
      ).exec();
    },
  };
}
