import { Types, type QueryFilter } from "mongoose";

import { toAuditLogDocument } from "../audit/auditDocument.js";
import { withTransaction } from "../config/database.js";
import { AuditLog } from "../models/AuditLog.model.js";
import {
  AvailabilityRule,
  type AvailabilityRuleDocument,
} from "../models/AvailabilityRule.model.js";
import { Clinic } from "../models/Clinic.model.js";
import { Department } from "../models/Department.model.js";
import { OperatorProfile } from "../models/OperatorProfile.model.js";
import { ScheduleLock } from "../models/ScheduleLock.model.js";
import {
  Slot,
  type SlotDocument,
  type SlotFields,
} from "../models/Slot.model.js";
import { User } from "../models/User.model.js";
import type {
  AvailabilityRuleRecord,
  CreateAvailabilityRuleCommand,
  CreateSlotCommand,
  CreateSlotResult,
  ListSlotsQuery,
  PaginatedSlotRecords,
  ScheduleLockRecord,
  SchedulingRepository,
  SlotRecord,
  UpdateAvailabilityRuleCommand,
  DeleteSlotCommand,
  DeleteSlotResult,
  UpdateSlotCommand,
  UpdateSlotResult,
} from "./schedulingRepository.js";

const OBJECT_ID_HEX_PATTERN = /^[a-f0-9]{24}$/i;

function isObjectIdHex(value: string): boolean {
  return OBJECT_ID_HEX_PATTERN.test(value);
}

function toObjectId(value: string): Types.ObjectId {
  return new Types.ObjectId(value);
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

function toAvailabilityRuleRecord(
  document: AvailabilityRuleDocument,
): AvailabilityRuleRecord {
  return {
    id: document._id.toString(),
    operatorId: document.operatorId.toString(),
    clinicId: document.clinicId.toString(),
    departmentId: document.departmentId.toString(),
    dayOfWeek: document.dayOfWeek,
    startMinute: document.startMinute,
    endMinute: document.endMinute,
    timezone: document.timezone,
    slotDurationMinutes: document.slotDurationMinutes,
    mode: document.mode,
    ...(document.effectiveFrom !== undefined
      ? { effectiveFrom: document.effectiveFrom }
      : {}),
    ...(document.effectiveTo !== undefined
      ? { effectiveTo: document.effectiveTo }
      : {}),
    active: document.active,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

function toSlotRecord(document: SlotDocument): SlotRecord {
  return {
    id: document._id.toString(),
    operatorId: document.operatorId.toString(),
    clinicId: document.clinicId.toString(),
    departmentId: document.departmentId.toString(),
    availabilityRuleId: document.availabilityRuleId.toString(),
    startsAt: document.startsAt,
    endsAt: document.endsAt,
    mode: document.mode,
    feePoisha: document.feePoisha,
    status: document.status,
    ...(document.heldUntil !== undefined
      ? { heldUntil: document.heldUntil }
      : {}),
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

function toScheduleLockRecord(
  document: InstanceType<typeof ScheduleLock>,
): ScheduleLockRecord {
  return {
    operatorId: document.operatorId.toString(),
    ownerToken: document.ownerToken,
    active: document.active,
    acquiredAt: document.acquiredAt,
    expiresAt: document.expiresAt,
    ...(document.releasedAt !== undefined
      ? { releasedAt: document.releasedAt }
      : {}),
  };
}

function buildSlotFilter(query: ListSlotsQuery): QueryFilter<SlotFields> {
  const filter: Record<string, unknown> = {};
  if (query.operatorId) {
    filter.operatorId = toObjectId(query.operatorId);
  }
  if (query.clinicId) {
    filter.clinicId = toObjectId(query.clinicId);
  }
  if (query.departmentId) {
    filter.departmentId = toObjectId(query.departmentId);
  }
  if (query.availabilityRuleId) {
    filter.availabilityRuleId = toObjectId(query.availabilityRuleId);
  }
  if (query.mode) {
    filter.mode = query.mode;
  }
  if (query.statuses && query.statuses.length > 0) {
    filter.status = { $in: [...query.statuses] };
  }
  const startsAt: Record<string, Date> = {};
  if (query.startsAfter) {
    startsAt.$gt = query.startsAfter;
  }
  if (query.startsBefore) {
    startsAt.$lt = query.startsBefore;
  }
  if (Object.keys(startsAt).length > 0) {
    filter.startsAt = startsAt;
  }
  const endsAt: Record<string, Date> = {};
  if (query.endsAfter) {
    endsAt.$gt = query.endsAfter;
  }
  if (query.endsBefore) {
    endsAt.$lt = query.endsBefore;
  }
  if (Object.keys(endsAt).length > 0) {
    filter.endsAt = endsAt;
  }
  return filter as QueryFilter<SlotFields>;
}

async function querySlots(
  filter: QueryFilter<SlotFields>,
  query: ListSlotsQuery,
): Promise<PaginatedSlotRecords> {
  const direction = query.sortDirection === "desc" ? -1 : 1;
  const [documents, totalItems] = await Promise.all([
    Slot.find(filter)
      .sort({ startsAt: direction, _id: direction })
      .skip(query.skip)
      .limit(query.limit)
      .exec(),
    Slot.countDocuments(filter).exec(),
  ]);
  return {
    items: documents.map(toSlotRecord),
    totalItems,
  };
}

async function getVisibleOperatorIds(now: Date): Promise<string[]> {
  const activeOperatorIds = await User.distinct("_id", {
    role: "operator",
    status: "active",
  }).exec();
  if (activeOperatorIds.length === 0) {
    return [];
  }
  void now;
  const activeObjectIds = activeOperatorIds
    .filter((id): id is Types.ObjectId => id instanceof Types.ObjectId);
  const verifiedProfiles = await OperatorProfile.find({
    verificationStatus: "verified",
    userId: { $in: activeObjectIds },
  })
    .select({ userId: 1 })
    .lean()
    .exec();
  return verifiedProfiles.map((profile) => profile.userId.toString());
}

export function createMongooseSchedulingRepository(): SchedulingRepository {
  return {
    async findOperatorContext(userId) {
      if (!isObjectIdHex(userId)) {
        return null;
      }
      const account = await User.findById(userId)
        .select({ name: 1, role: 1, status: 1 })
        .lean()
        .exec();
      if (!account) {
        return null;
      }
      const profile = await OperatorProfile.findOne({
        userId: toObjectId(userId),
      })
        .select({
          userId: 1,
          departmentId: 1,
          clinicIds: 1,
          verificationStatus: 1,
        })
        .lean()
        .exec();
      return {
        account: {
          id: account._id.toString(),
          name: account.name,
          role: account.role,
          status: account.status,
        },
        profile: profile
          ? {
              id: profile._id.toString(),
              userId: profile.userId.toString(),
              departmentId: profile.departmentId.toString(),
              clinicIds: (profile.clinicIds ?? []).map((id) => id.toString()),
              verificationStatus: profile.verificationStatus,
            }
          : null,
      };
    },

    async findClinicById(clinicId) {
      if (!isObjectIdHex(clinicId)) {
        return null;
      }
      const clinic = await Clinic.findById(clinicId)
        .select({ name: 1, city: 1, address: 1, verificationStatus: 1 })
        .lean()
        .exec();
      return clinic
        ? {
            id: clinic._id.toString(),
            name: clinic.name,
            city: clinic.city,
            address: clinic.address,
            verificationStatus: clinic.verificationStatus,
          }
        : null;
    },

    async findDepartmentById(departmentId) {
      if (!isObjectIdHex(departmentId)) {
        return null;
      }
      const department = await Department.findById(departmentId)
        .select({ name: 1, slug: 1 })
        .lean()
        .exec();
      return department
        ? {
            id: department._id.toString(),
            name: department.name,
            slug: department.slug,
          }
        : null;
    },

    async acquireScheduleLock(command) {
      try {
        const document = await ScheduleLock.findOneAndUpdate(
          {
            operatorId: toObjectId(command.operatorId),
            $or: [
              { active: false },
              { expiresAt: { $lte: command.now } },
            ],
          },
          {
            $set: {
              ownerToken: command.ownerToken,
              active: true,
              acquiredAt: command.now,
              expiresAt: command.expiresAt,
            },
            $unset: { releasedAt: 1 },
          },
          {
            upsert: true,
            returnDocument: "after",
            runValidators: true,
            setDefaultsOnInsert: true,
          },
        )
          .select("+ownerToken")
          .exec();
        return document ? toScheduleLockRecord(document) : null;
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          return null;
        }
        throw error;
      }
    },

    async renewScheduleLock(command) {
      const document = await ScheduleLock.findOneAndUpdate(
        {
          operatorId: toObjectId(command.operatorId),
          ownerToken: command.ownerToken,
          active: true,
          expiresAt: { $gt: command.now },
        },
        { $set: { expiresAt: command.expiresAt } },
        { returnDocument: "after", runValidators: true },
      )
        .select("+ownerToken")
        .exec();
      return document ? toScheduleLockRecord(document) : null;
    },

    async releaseScheduleLock(command) {
      const result = await ScheduleLock.updateOne(
        {
          operatorId: toObjectId(command.operatorId),
          ownerToken: command.ownerToken,
          active: true,
        },
        { $set: { active: false, releasedAt: command.now } },
      ).exec();
      return result.modifiedCount === 1;
    },

    async findScheduleLock(operatorId) {
      if (!isObjectIdHex(operatorId)) {
        return null;
      }
      const document = await ScheduleLock.findOne({
        operatorId: toObjectId(operatorId),
      })
        .select("+ownerToken")
        .exec();
      return document ? toScheduleLockRecord(document) : null;
    },

    async createAvailabilityRule(command: CreateAvailabilityRuleCommand) {
      return withTransaction(async (session) => {
        const [document] = await AvailabilityRule.create(
          [
            {
              operatorId: toObjectId(command.operatorId),
              clinicId: toObjectId(command.clinicId),
              departmentId: toObjectId(command.departmentId),
              dayOfWeek: command.dayOfWeek,
              startMinute: command.startMinute,
              endMinute: command.endMinute,
              timezone: command.timezone,
              slotDurationMinutes: command.slotDurationMinutes,
              mode: command.mode,
              ...(command.effectiveFrom !== undefined
                ? { effectiveFrom: command.effectiveFrom }
                : {}),
              ...(command.effectiveTo !== undefined
                ? { effectiveTo: command.effectiveTo }
                : {}),
              active: command.active,
            },
          ],
          { session },
        );
        if (!document) {
          throw new Error("AvailabilityRule creation returned no document.");
        }
        await AuditLog.create(
          [
            toAuditLogDocument({
              ...command.audit,
              entityId: document._id.toString(),
            }),
          ],
          { session },
        );
        return toAvailabilityRuleRecord(document);
      });
    },

    async findAvailabilityRuleById(ruleId) {
      if (!isObjectIdHex(ruleId)) {
        return null;
      }
      const document = await AvailabilityRule.findById(ruleId).exec();
      return document ? toAvailabilityRuleRecord(document) : null;
    },

    async listAvailabilityRulesByOperator(operatorId, includeInactive) {
      if (!isObjectIdHex(operatorId)) {
        return [];
      }
      const filter: Record<string, unknown> = {
        operatorId: toObjectId(operatorId),
      };
      if (!includeInactive) {
        filter.active = true;
      }
      const documents = await AvailabilityRule.find(filter)
        .sort({ dayOfWeek: 1, startMinute: 1, _id: 1 })
        .exec();
      return documents.map(toAvailabilityRuleRecord);
    },

    async findOverlappingActiveRules(input) {
      if (!isObjectIdHex(input.operatorId)) {
        return [];
      }
      const filter: Record<string, unknown> = {
        operatorId: toObjectId(input.operatorId),
        dayOfWeek: input.dayOfWeek,
        mode: input.mode,
        active: true,
        startMinute: { $lt: input.endMinute },
        endMinute: { $gt: input.startMinute },
      };
      if (input.excludeRuleId && isObjectIdHex(input.excludeRuleId)) {
        filter._id = { $ne: toObjectId(input.excludeRuleId) };
      }
      const documents = await AvailabilityRule.find(filter).exec();
      return documents.map(toAvailabilityRuleRecord);
    },

    async updateAvailabilityRule(command: UpdateAvailabilityRuleCommand) {
      if (
        !isObjectIdHex(command.ruleId) ||
        !isObjectIdHex(command.operatorId)
      ) {
        return null;
      }
      return withTransaction(async (session) => {
        const set: Record<string, unknown> = {};
        const unset: Record<string, 1> = {};
        const patch = command.patch;
        if (patch.clinicId !== undefined) {
          set.clinicId = toObjectId(patch.clinicId);
        }
        if (patch.dayOfWeek !== undefined) {
          set.dayOfWeek = patch.dayOfWeek;
        }
        if (patch.startMinute !== undefined) {
          set.startMinute = patch.startMinute;
        }
        if (patch.endMinute !== undefined) {
          set.endMinute = patch.endMinute;
        }
        if (patch.timezone !== undefined) {
          set.timezone = patch.timezone;
        }
        if (patch.slotDurationMinutes !== undefined) {
          set.slotDurationMinutes = patch.slotDurationMinutes;
        }
        if (patch.mode !== undefined) {
          set.mode = patch.mode;
        }
        if (patch.effectiveFrom === null) {
          unset.effectiveFrom = 1;
        } else if (patch.effectiveFrom !== undefined) {
          set.effectiveFrom = patch.effectiveFrom;
        }
        if (patch.effectiveTo === null) {
          unset.effectiveTo = 1;
        } else if (patch.effectiveTo !== undefined) {
          set.effectiveTo = patch.effectiveTo;
        }
        if (patch.active !== undefined) {
          set.active = patch.active;
        }

        const document = await AvailabilityRule.findOneAndUpdate(
          {
            _id: toObjectId(command.ruleId),
            operatorId: toObjectId(command.operatorId),
          },
          {
            ...(Object.keys(set).length > 0 ? { $set: set } : {}),
            ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}),
          },
          { returnDocument: "after", runValidators: true, session },
        ).exec();
        if (!document) {
          return null;
        }
        await AuditLog.create([toAuditLogDocument(command.audit)], { session });
        return toAvailabilityRuleRecord(document);
      });
    },

    async createSlot(command: CreateSlotCommand): Promise<CreateSlotResult> {
      if (
        !isObjectIdHex(command.operatorId) ||
        !isObjectIdHex(command.clinicId) ||
        !isObjectIdHex(command.departmentId) ||
        !isObjectIdHex(command.availabilityRuleId)
      ) {
        throw new Error("createSlot received an invalid ObjectId.");
      }
      try {
        return await withTransaction(async (session) => {
          const conflict = await Slot.findOne({
            operatorId: toObjectId(command.operatorId),
            status: { $ne: "cancelled" },
            startsAt: { $lt: command.endsAt },
            endsAt: { $gt: command.startsAt },
          })
            .select({ _id: 1 })
            .session(session)
            .exec();
          if (conflict) {
            return {
              status: "overlap",
              conflictingSlotId: conflict._id.toString(),
            };
          }
          const [document] = await Slot.create(
            [
              {
                operatorId: toObjectId(command.operatorId),
                clinicId: toObjectId(command.clinicId),
                departmentId: toObjectId(command.departmentId),
                availabilityRuleId: toObjectId(command.availabilityRuleId),
                startsAt: command.startsAt,
                endsAt: command.endsAt,
                mode: command.mode,
                feePoisha: command.feePoisha,
                status: "available",
              },
            ],
            { session },
          );
          if (!document) {
            throw new Error("Slot creation returned no document.");
          }
          await AuditLog.create(
            [
              toAuditLogDocument({
                ...command.audit,
                entityId: document._id.toString(),
              }),
            ],
            { session },
          );
          return { status: "created", slot: toSlotRecord(document) };
        });
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          return { status: "overlap", conflictingSlotId: "" };
        }
        throw error;
      }
    },

    async findSlotById(slotId) {
      if (!isObjectIdHex(slotId)) {
        return null;
      }
      const document = await Slot.findById(slotId).exec();
      return document ? toSlotRecord(document) : null;
    },

    async findPublicVisibleSlotById(slotId, now) {
      if (!isObjectIdHex(slotId)) {
        return null;
      }
      const document = await Slot.findById(slotId).exec();
      if (!document) {
        return null;
      }
      const slot = toSlotRecord(document);
      if (slot.status !== "available" || slot.startsAt.getTime() <= now.getTime()) {
        return null;
      }
      const [context, clinic] = await Promise.all([
        this.findOperatorContext(slot.operatorId),
        this.findClinicById(slot.clinicId),
      ]);
      if (
        !context ||
        context.account.role !== "operator" ||
        context.account.status !== "active" ||
        !context.profile ||
        context.profile.verificationStatus !== "verified" ||
        !context.profile.clinicIds.includes(slot.clinicId) ||
        !clinic ||
        clinic.verificationStatus !== "verified"
      ) {
        return null;
      }
      return slot;
    },

    async listSlots(query) {
      return querySlots(buildSlotFilter(query), query);
    },

    async listPublicVisibleSlots(query, now) {
      const [verifiedOperatorIds, verifiedClinicIds] = await Promise.all([
        getVisibleOperatorIds(now),
        Clinic.distinct("_id", { verificationStatus: "verified" }).exec(),
      ]);
      const operatorIdSet = new Set(verifiedOperatorIds);
      const clinicIdSet = new Set(verifiedClinicIds.map((id) => String(id)));
      if (operatorIdSet.size === 0 || clinicIdSet.size === 0) {
        return { items: [], totalItems: 0 };
      }
      if (query.operatorId && !operatorIdSet.has(query.operatorId)) {
        return { items: [], totalItems: 0 };
      }
      if (query.clinicId && !clinicIdSet.has(query.clinicId)) {
        return { items: [], totalItems: 0 };
      }

      // A slot is public only when its clinic is both verified and actually
      // associated with the (verified, active) operator who owns the slot.
      // Checking the two sets independently would expose stale slots after an
      // association change.
      const profiles = await OperatorProfile.find({
        userId: {
          $in: [...operatorIdSet]
            .filter(isObjectIdHex)
            .map(toObjectId),
        },
        verificationStatus: "verified",
      })
        .select({ userId: 1, clinicIds: 1 })
        .lean()
        .exec();
      const associations = new Map<string, string[]>();
      for (const profile of profiles) {
        const clinics = (profile.clinicIds ?? [])
          .map(String)
          .filter((clinicId) => clinicIdSet.has(clinicId));
        if (clinics.length > 0) {
          associations.set(profile.userId.toString(), clinics);
        }
      }
      if (associations.size === 0) {
        return { items: [], totalItems: 0 };
      }

      const pairs: Array<{ operatorId: string; clinicIds: string[] }> = [];
      if (query.operatorId) {
        const clinics = associations.get(query.operatorId);
        if (!clinics) {
          return { items: [], totalItems: 0 };
        }
        if (query.clinicId && !clinics.includes(query.clinicId)) {
          return { items: [], totalItems: 0 };
        }
        pairs.push({
          operatorId: query.operatorId,
          clinicIds: query.clinicId ? [query.clinicId] : clinics,
        });
      } else if (query.clinicId) {
        for (const [operatorId, clinics] of associations) {
          if (clinics.includes(query.clinicId)) {
            pairs.push({
              operatorId,
              clinicIds: [query.clinicId],
            });
          }
        }
        if (pairs.length === 0) {
          return { items: [], totalItems: 0 };
        }
      } else {
        for (const [operatorId, clinics] of associations) {
          pairs.push({ operatorId, clinicIds: clinics });
        }
      }

      const effectiveQuery: ListSlotsQuery = {
        ...query,
        ...(query.operatorId
          ? {}
          : { operatorId: undefined }),
        statuses: ["available"],
        startsAfter:
          query.startsAfter && query.startsAfter.getTime() > now.getTime()
            ? query.startsAfter
            : now,
      };
      const filter = buildSlotFilter(effectiveQuery);
      filter.$or = pairs.map((pair) => ({
        operatorId: toObjectId(pair.operatorId),
        clinicId: { $in: pair.clinicIds.map(toObjectId) },
      }));
      return querySlots(filter, query);
    },

    async findConflictingSlots(input) {
      if (!isObjectIdHex(input.operatorId)) {
        return [];
      }
      const filter: Record<string, unknown> = {
        operatorId: toObjectId(input.operatorId),
        status: { $ne: "cancelled" },
        startsAt: { $lt: input.endsAt },
        endsAt: { $gt: input.startsAt },
      };
      if (input.excludeSlotId && isObjectIdHex(input.excludeSlotId)) {
        filter._id = { $ne: toObjectId(input.excludeSlotId) };
      }
      const documents = await Slot.find(filter).exec();
      return documents.map(toSlotRecord);
    },

    async updateSlot(command: UpdateSlotCommand): Promise<UpdateSlotResult> {
      if (
        !isObjectIdHex(command.slotId) ||
        !isObjectIdHex(command.operatorId)
      ) {
        return { status: "not-found" };
      }
      return withTransaction(async (session) => {
        const document = await Slot.findOne({
          _id: toObjectId(command.slotId),
          operatorId: toObjectId(command.operatorId),
        })
          .session(session)
          .exec();
        if (!document) {
          return { status: "not-found" };
        }
        const current = toSlotRecord(document);
        if (current.status !== "available" && current.status !== "cancelled") {
          return { status: "invalid-status", currentStatus: current.status };
        }
        const nextStatus = command.status ?? current.status;
        const nextFee = command.feePoisha ?? current.feePoisha;
        const nextStartsAt = command.startsAt ?? current.startsAt;
        const nextEndsAt = command.endsAt ?? current.endsAt;
        const nextMode = command.mode ?? current.mode;
        const nextClinicId =
          command.clinicId !== undefined
            ? toObjectId(command.clinicId)
            : document.clinicId;
        const statusChanged = nextStatus !== current.status;
        const feeChanged = nextFee !== current.feePoisha;
        const intervalChanged =
          nextStartsAt.getTime() !== current.startsAt.getTime() ||
          nextEndsAt.getTime() !== current.endsAt.getTime();
        const modeChanged = nextMode !== current.mode;
        const clinicChanged = !nextClinicId.equals(document.clinicId);
        const hasDetailChange =
          intervalChanged || modeChanged || clinicChanged || feeChanged;

        if (
          current.status === "cancelled" &&
          hasDetailChange &&
          !(statusChanged && nextStatus === "available")
        ) {
          return { status: "invalid-status", currentStatus: current.status };
        }
        if (nextStatus === "available" && current.status === "cancelled") {
          if (current.startsAt.getTime() <= command.now.getTime()) {
            return { status: "past" };
          }
        }

        if (
          nextStatus !== "cancelled" &&
          (intervalChanged ||
            (statusChanged && nextStatus === "available"))
        ) {
          const conflict = await Slot.findOne({
            _id: { $ne: document._id },
            operatorId: document.operatorId,
            status: { $ne: "cancelled" },
            startsAt: { $lt: nextEndsAt },
            endsAt: { $gt: nextStartsAt },
          })
            .select({ _id: 1 })
            .session(session)
            .exec();
          if (conflict) {
            return {
              status: "overlap",
              conflictingSlotId: conflict._id.toString(),
            };
          }
        }

        if (!statusChanged && !hasDetailChange) {
          return { status: "updated", slot: current };
        }

        const set: Record<string, unknown> = {};
        if (statusChanged) {
          set.status = nextStatus;
        }
        if (feeChanged) {
          set.feePoisha = nextFee;
        }
        if (intervalChanged) {
          set.startsAt = nextStartsAt;
          set.endsAt = nextEndsAt;
        }
        if (modeChanged) {
          set.mode = nextMode;
        }
        if (clinicChanged) {
          set.clinicId = nextClinicId;
        }

        let updated;
        try {
          updated = await Slot.findOneAndUpdate(
            {
              _id: document._id,
              operatorId: document.operatorId,
              status: current.status,
            },
            { $set: set },
            { returnDocument: "after", runValidators: true, session },
          ).exec();
        } catch (error) {
          // The unique duplicate-start guard also protects interval edits.
          if (isDuplicateKeyError(error)) {
            return { status: "overlap", conflictingSlotId: "" };
          }
          throw error;
        }
        if (!updated) {
          return { status: "invalid-status", currentStatus: current.status };
        }
        await AuditLog.create([toAuditLogDocument(command.audit)], { session });
        return { status: "updated", slot: toSlotRecord(updated) };
      });
    },

    async deleteSlot(command: DeleteSlotCommand): Promise<DeleteSlotResult> {
      if (
        !isObjectIdHex(command.slotId) ||
        !isObjectIdHex(command.operatorId)
      ) {
        return { status: "not-found" };
      }
      return withTransaction(async (session) => {
        const document = await Slot.findOne({
          _id: toObjectId(command.slotId),
          operatorId: toObjectId(command.operatorId),
        })
          .session(session)
          .exec();
        if (!document) {
          return { status: "not-found" };
        }
        if (document.status !== "available" && document.status !== "cancelled") {
          return { status: "invalid-status", currentStatus: document.status };
        }
        const deleted = await Slot.findOneAndDelete({
          _id: document._id,
          operatorId: document.operatorId,
          status: document.status,
        })
          .session(session)
          .exec();
        if (!deleted) {
          return { status: "invalid-status", currentStatus: document.status };
        }
        await AuditLog.create([toAuditLogDocument(command.audit)], { session });
        return { status: "deleted", slot: toSlotRecord(deleted) };
      });
    },
  };
}
