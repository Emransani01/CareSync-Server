import {
  Types,
  type PipelineStage,
  type QueryFilter,
} from "mongoose";

import { Clinic, type ClinicFields } from "../models/Clinic.model.js";
import {
  Department,
  type DepartmentFields,
} from "../models/Department.model.js";
import { OperatorProfile } from "../models/OperatorProfile.model.js";
import { COLLECTION_NAMES } from "../models/shared/collectionNames.js";
import type { BmdcConfirmationStatus } from "../models/shared/enums.js";
import { Slot } from "../models/Slot.model.js";
import { User } from "../models/User.model.js";
import {
  caseInsensitiveContainsPattern,
  caseInsensitiveExactPattern,
} from "./queryUtils.js";
import type {
  ClinicPublicRecord,
  ClinicSortField,
  DepartmentPublicRecord,
  DepartmentSortField,
  DiscoveryRepository,
  ListClinicsQuery,
  ListDepartmentsQuery,
  ListOperatorsQuery,
  OperatorClinicAssociation,
  OperatorFeeRange,
  OperatorPublicRecord,
  OperatorSortField,
  PublicDepartmentSummary,
} from "./discoveryRepository.js";

const OBJECT_ID_HEX_PATTERN = /^[a-f0-9]{24}$/i;
const AVAILABLE_SLOT_STATUS = "available" as const;

function isObjectIdHex(value: string): boolean {
  return OBJECT_ID_HEX_PATTERN.test(value);
}

function toObjectId(value: string): Types.ObjectId {
  return new Types.ObjectId(value);
}

function uniqueObjectIds(
  values: readonly (Types.ObjectId | undefined | null)[],
): Types.ObjectId[] {
  const map = new Map<string, Types.ObjectId>();
  for (const value of values) {
    if (value) {
      map.set(value.toString(), value);
    }
  }
  return [...map.values()];
}

function compareText(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

function basePaginationPipeline(
  sortSpec: Record<string, 1 | -1>,
  skip: number,
  limit: number,
): PipelineStage[] {
  return [
    { $sort: sortSpec },
    {
      $facet: {
        items: [{ $skip: skip }, { $limit: limit }],
        total: [{ $count: "count" }],
      },
    },
  ];
}

interface DepartmentLeanRow {
  _id: Types.ObjectId;
  name: string;
  slug: string;
  description?: string;
  icon?: string;
}

interface ClinicLeanRow {
  _id: Types.ObjectId;
  name: string;
  slug: string;
  description?: string;
  address: string;
  city: string;
  upazila?: string;
  division?: string;
  district?: string;
  location: {
    type: "Point";
    coordinates: [number, number];
  };
  imageUrl?: string;
  departmentIds: Types.ObjectId[];
  amenities: string[];
  createdAt: Date;
}

interface OperatorProfileLeanRow {
  userId: Types.ObjectId;
  bio?: string;
  qualifications?: string[];
  professionalTitle?: string;
  experienceYears?: number;
  departmentId: Types.ObjectId;
  specialtyDepartmentIds?: Types.ObjectId[];
  directoryRecordType?: "demo" | "real";
  directoryReviewStatus?: "not_required" | "pending" | "approved" | "rejected";
  clinicIds?: Types.ObjectId[];
  bmdcConfirmationStatus?: BmdcConfirmationStatus;
}

interface OperatorUserLeanRow {
  _id: Types.ObjectId;
  name: string;
  avatarUrl?: string;
  createdAt: Date;
}

interface OperatorAggregationRow {
  _id: Types.ObjectId;
  name: string;
  avatarUrl?: string;
  createdAt: Date;
  profile: OperatorProfileLeanRow;
}

interface OperatorFacetResult {
  items: OperatorAggregationRow[];
  total: Array<{ count: number }>;
}

async function loadDepartmentSummaries(
  ids: readonly Types.ObjectId[],
): Promise<Map<string, PublicDepartmentSummary>> {
  if (ids.length === 0) {
    return new Map();
  }

  const rows = (await Department.find({ _id: { $in: ids }, isActive: true })
    .select({ name: 1, slug: 1, icon: 1 })
    .lean()
    .exec()) as unknown as DepartmentLeanRow[];

  const map = new Map<string, PublicDepartmentSummary>();
  for (const row of rows) {
    map.set(row._id.toString(), {
      id: row._id.toString(),
      name: row.name,
      slug: row.slug,
      ...(row.icon !== undefined ? { icon: row.icon } : {}),
    });
  }
  return map;
}

async function loadVerifiedClinicAssociations(
  ids: readonly Types.ObjectId[],
): Promise<Map<string, OperatorClinicAssociation>> {
  if (ids.length === 0) {
    return new Map();
  }

  const rows = (await Clinic.find({
    _id: { $in: ids },
    verificationStatus: "verified",
  })
    .select({ name: 1, slug: 1, city: 1, upazila: 1, division: 1, district: 1, address: 1 })
    .lean()
    .exec()) as unknown as Array<{
    _id: Types.ObjectId;
    name: string;
    slug: string;
    city: string;
    upazila?: string;
    division?: string;
    district?: string;
    address: string;
  }>;

  const map = new Map<string, OperatorClinicAssociation>();
  for (const row of rows) {
    map.set(row._id.toString(), {
      id: row._id.toString(),
      name: row.name,
      slug: row.slug,
      city: row.city,
      address: row.address,
      ...(row.upazila !== undefined ? { upazila: row.upazila } : {}),
      ...(row.division !== undefined ? { division: row.division } : {}),
      ...(row.district !== undefined ? { district: row.district } : {}),
    });
  }
  return map;
}

async function loadAvailableFeeRanges(
  operatorIds: readonly Types.ObjectId[],
  now: Date,
): Promise<Map<string, OperatorFeeRange>> {
  if (operatorIds.length === 0) {
    return new Map();
  }

  const rows = await Slot.aggregate<{
    _id: Types.ObjectId;
    minPoisha: number;
    maxPoisha: number;
  }>([
    {
      $match: {
        operatorId: { $in: [...operatorIds] },
        status: AVAILABLE_SLOT_STATUS,
        // Past slots are not bookable and must not affect the fee range.
        startsAt: { $gt: now },
      },
    },
    {
      $group: {
        _id: "$operatorId",
        minPoisha: { $min: "$feePoisha" },
        maxPoisha: { $max: "$feePoisha" },
      },
    },
  ]).exec();

  const map = new Map<string, OperatorFeeRange>();
  for (const row of rows) {
    map.set(row._id.toString(), {
      minPoisha: row.minPoisha,
      maxPoisha: row.maxPoisha,
    });
  }
  return map;
}

async function enrichOperatorRows(
  rows: readonly OperatorAggregationRow[],
  now: Date,
): Promise<OperatorPublicRecord[]> {
  if (rows.length === 0) {
    return [];
  }

  const userObjectIds = rows.map((row) => row._id);
  const departmentIds = uniqueObjectIds(
    rows.flatMap((row) => [
      row.profile.departmentId,
      ...(row.profile.specialtyDepartmentIds ?? []),
    ]),
  );
  const clinicIds = uniqueObjectIds(
    rows.flatMap((row) => row.profile.clinicIds ?? []),
  );

  const [departments, clinics, feeRanges] = await Promise.all([
    loadDepartmentSummaries(departmentIds),
    loadVerifiedClinicAssociations(clinicIds),
    loadAvailableFeeRanges(userObjectIds, now),
  ]);

  return rows.map((row) => {
    const id = row._id.toString();
    const department = departments.get(row.profile.departmentId.toString());
    const specialties = uniqueObjectIds([
      row.profile.departmentId,
      ...(row.profile.specialtyDepartmentIds ?? []),
    ])
      .map((departmentId) => departments.get(departmentId.toString()))
      .filter(
        (item): item is PublicDepartmentSummary => Boolean(item),
      )
      .sort(
        (left, right) =>
          compareText(left.name, right.name) || compareText(left.id, right.id),
      );
    const associatedClinics = (row.profile.clinicIds ?? [])
      .map((clinicId) => clinics.get(clinicId.toString()))
      .filter((clinic): clinic is OperatorClinicAssociation => Boolean(clinic))
      .sort(
        (left, right) =>
          compareText(left.name, right.name) ||
          compareText(left.id, right.id),
      );

    return {
      id,
      name: row.name,
      ...(row.avatarUrl !== undefined ? { avatarUrl: row.avatarUrl } : {}),
      ...(row.profile.bio !== undefined ? { bio: row.profile.bio } : {}),
      ...(row.profile.professionalTitle !== undefined
        ? { professionalTitle: row.profile.professionalTitle }
        : {}),
      qualifications: [...(row.profile.qualifications ?? [])],
      ...(row.profile.experienceYears !== undefined
        ? { experienceYears: row.profile.experienceYears }
        : {}),
      directoryRecordType:
        row.profile.directoryRecordType === "real" ? "real" : "demo",
      department: department ?? null,
      specialties,
      clinics: associatedClinics,
      availableFeeRange: feeRanges.get(id) ?? null,
      ...(row.profile.bmdcConfirmationStatus === "officially_confirmed"
        ? { bmdcEvidenceConfirmed: true }
        : {}),
      createdAt: row.createdAt,
    };
  });
}

const OPERATOR_SORT_PATHS: Record<OperatorSortField, string> = {
  name: "name",
  experienceYears: "profile.experienceYears",
  createdAt: "createdAt",
};

const CLINIC_SORT_PATHS: Record<ClinicSortField, string> = {
  name: "name",
  city: "city",
  createdAt: "createdAt",
};

const DEPARTMENT_SORT_PATHS: Record<DepartmentSortField, string> = {
  name: "name",
  createdAt: "createdAt",
};

function buildSortSpec(
  field: string,
  direction: "asc" | "desc",
): Record<string, 1 | -1> {
  const sortDirection = direction === "asc" ? 1 : -1;
  return { [field]: sortDirection, _id: sortDirection };
}

async function enrichClinicRows(
  rows: readonly ClinicLeanRow[],
): Promise<ClinicPublicRecord[]> {
  if (rows.length === 0) {
    return [];
  }

  const departmentIds = uniqueObjectIds(
    rows.flatMap((row) => row.departmentIds ?? []),
  );
  const departments = await loadDepartmentSummaries(departmentIds);

  return rows.map((row) => {
    const rowDepartments = (row.departmentIds ?? [])
      .map((departmentId) => departments.get(departmentId.toString()))
      .filter(
        (department): department is PublicDepartmentSummary =>
          Boolean(department),
      )
      .sort(
        (left, right) =>
          compareText(left.name, right.name) ||
          compareText(left.id, right.id),
      );
    const [longitude, latitude] = row.location.coordinates;

    return {
      id: row._id.toString(),
      name: row.name,
      slug: row.slug,
      ...(row.description !== undefined
        ? { description: row.description }
        : {}),
      address: row.address,
      city: row.city,
      ...(row.upazila !== undefined ? { upazila: row.upazila } : {}),
      ...(row.division !== undefined ? { division: row.division } : {}),
      ...(row.district !== undefined ? { district: row.district } : {}),
      location: { longitude, latitude },
      ...(row.imageUrl !== undefined ? { imageUrl: row.imageUrl } : {}),
      departments: rowDepartments,
      amenities: [...(row.amenities ?? [])],
      createdAt: row.createdAt,
    };
  });
}

function toDepartmentRecord(row: DepartmentLeanRow): DepartmentPublicRecord {
  return {
    id: row._id.toString(),
    name: row.name,
    slug: row.slug,
    ...(row.description !== undefined ? { description: row.description } : {}),
    ...(row.icon !== undefined ? { icon: row.icon } : {}),
  };
}

async function listOperatorRows(
  query: ListOperatorsQuery,
  now: Date,
): Promise<{ rows: OperatorAggregationRow[]; totalItems: number }> {
  const profileMatch: Record<string, unknown> = {
    "profile.verificationStatus": "verified",
    $or: [
      { "profile.directoryRecordType": { $ne: "real" } },
      {
        "profile.directoryRecordType": "real",
        "profile.directoryReviewStatus": "approved",
        "profile.directoryApprovalExpiresAt": { $gt: now },
      },
    ],
  };

  if (query.departmentId) {
    const departmentId = toObjectId(query.departmentId);
    profileMatch.$and = [
      {
        $or: [
          { "profile.departmentId": departmentId },
          { "profile.specialtyDepartmentIds": departmentId },
        ],
      },
    ];
  }

  if (query.city || query.division || query.district) {
    // A location filter matches only clinics that are themselves verified,
    // so a doctor needs at least one verified clinic to appear for it.
    const clinicFilter: QueryFilter<ClinicFields> = {
      verificationStatus: "verified",
    };
    if (query.city) {
      const locationPattern = caseInsensitiveContainsPattern(query.city);
      clinicFilter.$or = [
        { city: locationPattern },
        { upazila: locationPattern },
        { district: locationPattern },
        { division: locationPattern },
        { address: locationPattern },
      ];
    }
    if (query.division) {
      clinicFilter.division = query.division;
    }
    if (query.district) {
      clinicFilter.district = query.district;
    }

    const clinicIds = (
      await Clinic.distinct("_id", clinicFilter).exec()
    ).map((value) => toObjectId(String(value)));

    if (clinicIds.length === 0) {
      return { rows: [], totalItems: 0 };
    }
    profileMatch["profile.clinicIds"] = { $in: clinicIds };
  }

  if (query.minFeePoisha !== undefined || query.maxFeePoisha !== undefined) {
    const slotMatch: Record<string, unknown> = {
      status: AVAILABLE_SLOT_STATUS,
      startsAt: { $gt: now },
    };
    const feeMatch: Record<string, number> = {};
    if (query.minFeePoisha !== undefined) {
      feeMatch.$gte = query.minFeePoisha;
    }
    if (query.maxFeePoisha !== undefined) {
      feeMatch.$lte = query.maxFeePoisha;
    }
    slotMatch.feePoisha = feeMatch;

    const operatorIds = (
      await Slot.distinct("operatorId", slotMatch).exec()
    ).map((value) => toObjectId(String(value)));

    if (operatorIds.length === 0) {
      return { rows: [], totalItems: 0 };
    }
    profileMatch["profile.userId"] = { $in: operatorIds };
  }

  const pipeline: PipelineStage[] = [
    { $match: { role: "operator", status: "active" } },
    {
      $lookup: {
        from: COLLECTION_NAMES.operatorProfiles,
        localField: "_id",
        foreignField: "userId",
        as: "profile",
      },
    },
    { $unwind: "$profile" },
    { $match: profileMatch as PipelineStage.Match["$match"] },
  ];

  if (query.q) {
    const pattern = caseInsensitiveContainsPattern(query.q);
    pipeline.push({
      $match: {
        $or: [
        { name: pattern },
        { "profile.professionalTitle": pattern },
        { "profile.bio": pattern },
      ],
      },
    });
  }

  pipeline.push({
    $project: {
      name: 1,
      avatarUrl: 1,
      createdAt: 1,
      "profile.userId": 1,
      "profile.bio": 1,
      "profile.professionalTitle": 1,
      "profile.qualifications": 1,
      "profile.experienceYears": 1,
      "profile.departmentId": 1,
      "profile.specialtyDepartmentIds": 1,
      "profile.directoryRecordType": 1,
      "profile.directoryReviewStatus": 1,
      "profile.clinicIds": 1,
      "profile.bmdcConfirmationStatus": 1,
    },
  });

  const sortField = OPERATOR_SORT_PATHS[query.sortField];
  pipeline.push(
    ...basePaginationPipeline(
      buildSortSpec(sortField, query.sortDirection),
      query.skip,
      query.limit,
    ),
  );

  const [facet] = await User.aggregate<OperatorFacetResult>(pipeline).exec();
  return {
    rows: facet?.items ?? [],
    totalItems: facet?.total[0]?.count ?? 0,
  };
}

export interface MongooseDiscoveryRepositoryOptions {
  /** Clock used to exclude past slots; injectable for deterministic tests. */
  now?: () => Date;
}

export function createMongooseDiscoveryRepository(
  options: MongooseDiscoveryRepositoryOptions = {},
): DiscoveryRepository {
  const now = options.now ?? (() => new Date());
  return {
    async listOperators(query) {
      const at = now();
      const { rows, totalItems } = await listOperatorRows(query, at);
      return {
        items: await enrichOperatorRows(rows, at),
        totalItems,
      };
    },

    async findOperatorById(id) {
      if (!isObjectIdHex(id)) {
        return null;
      }

      const user = (await User.findOne({
        _id: toObjectId(id),
        role: "operator",
        status: "active",
      })
        .select({ name: 1, avatarUrl: 1, createdAt: 1 })
        .lean()
        .exec()) as unknown as OperatorUserLeanRow | null;

      if (!user) {
        return null;
      }

      const profile = (await OperatorProfile.findOne({
        userId: user._id,
        verificationStatus: "verified",
        $or: [
          { directoryRecordType: { $ne: "real" } },
          {
            directoryRecordType: "real",
            directoryReviewStatus: "approved",
            directoryApprovalExpiresAt: { $gt: now() },
          },
        ],
      })
        .select({
          userId: 1,
          bio: 1,
          professionalTitle: 1,
          qualifications: 1,
          experienceYears: 1,
          departmentId: 1,
          specialtyDepartmentIds: 1,
          directoryRecordType: 1,
          directoryReviewStatus: 1,
          clinicIds: 1,
          bmdcConfirmationStatus: 1,
        })
        .lean()
        .exec()) as unknown as OperatorProfileLeanRow | null;

      if (!profile) {
        return null;
      }

      const records = await enrichOperatorRows(
        [
          {
            _id: user._id,
            name: user.name,
            ...(user.avatarUrl !== undefined
              ? { avatarUrl: user.avatarUrl }
              : {}),
            createdAt: user.createdAt,
            profile,
          },
        ],
        now(),
      );
      return records[0] ?? null;
    },

    async listClinics(query: ListClinicsQuery) {
      const filter: QueryFilter<ClinicFields> = {
        verificationStatus: "verified",
      };

      if (query.departmentId) {
        filter.departmentIds = toObjectId(query.departmentId);
      }
      if (query.city) {
        filter.city = caseInsensitiveExactPattern(query.city);
      }
      if (query.division) {
        filter.division = query.division;
      }
      if (query.district) {
        filter.district = query.district;
      }
      if (query.q) {
        const pattern = caseInsensitiveContainsPattern(query.q);
        filter.$or = [
          { name: pattern },
          { description: pattern },
          { city: pattern },
          { address: pattern },
        ];
      }

      const sortSpec = buildSortSpec(
        CLINIC_SORT_PATHS[query.sortField],
        query.sortDirection,
      );

      const [docs, totalItems] = await Promise.all([
        Clinic.find(filter)
          .select({
            name: 1,
            slug: 1,
            description: 1,
            address: 1,
            city: 1,
            upazila: 1,
            division: 1,
            district: 1,
            location: 1,
            imageUrl: 1,
            departmentIds: 1,
            amenities: 1,
            createdAt: 1,
          })
          .sort(sortSpec)
          .skip(query.skip)
          .limit(query.limit)
          .lean()
          .exec() as unknown as Promise<ClinicLeanRow[]>,
        Clinic.countDocuments(filter).exec(),
      ]);

      return {
        items: await enrichClinicRows(docs),
        totalItems,
      };
    },

    async findClinicById(id) {
      if (!isObjectIdHex(id)) {
        return null;
      }
      const row = (await Clinic.findOne({
        _id: toObjectId(id),
        verificationStatus: "verified",
      })
        .select({
          name: 1,
          slug: 1,
          description: 1,
          address: 1,
          city: 1,
          upazila: 1,
          division: 1,
          district: 1,
          location: 1,
          imageUrl: 1,
          departmentIds: 1,
          amenities: 1,
          createdAt: 1,
        })
        .lean()
        .exec()) as unknown as ClinicLeanRow | null;

      if (!row) {
        return null;
      }
      const [record] = await enrichClinicRows([row]);
      return record ?? null;
    },

    async findClinicBySlug(slug) {
      const row = (await Clinic.findOne({
        slug,
        verificationStatus: "verified",
      })
        .select({
          name: 1,
          slug: 1,
          description: 1,
          address: 1,
          city: 1,
          upazila: 1,
          division: 1,
          district: 1,
          location: 1,
          imageUrl: 1,
          departmentIds: 1,
          amenities: 1,
          createdAt: 1,
        })
        .lean()
        .exec()) as unknown as ClinicLeanRow | null;

      if (!row) {
        return null;
      }
      const [record] = await enrichClinicRows([row]);
      return record ?? null;
    },

    async listDepartments(query: ListDepartmentsQuery) {
      // Deactivated departments are platform configuration only; the public
      // API never exposes them.
      const filter: QueryFilter<DepartmentFields> = { isActive: true };
      if (query.q) {
        const pattern = caseInsensitiveContainsPattern(query.q);
        filter.$or = [{ name: pattern }, { description: pattern }];
      }

      const sortSpec = buildSortSpec(
        DEPARTMENT_SORT_PATHS[query.sortField],
        query.sortDirection,
      );

      const [rows, totalItems] = await Promise.all([
        Department.find(filter)
          .select({ name: 1, slug: 1, description: 1, icon: 1 })
          .sort(sortSpec)
          .skip(query.skip)
          .limit(query.limit)
          .lean()
          .exec() as unknown as Promise<DepartmentLeanRow[]>,
        Department.countDocuments(filter).exec(),
      ]);

      return {
        items: rows.map(toDepartmentRecord),
        totalItems,
      };
    },

    async findDepartmentById(id) {
      if (!isObjectIdHex(id)) {
        return null;
      }
      const row = (await Department.findOne({
        _id: toObjectId(id),
        isActive: true,
      })
        .select({ name: 1, slug: 1, description: 1, icon: 1 })
        .lean()
        .exec()) as unknown as DepartmentLeanRow | null;
      return row ? toDepartmentRecord(row) : null;
    },

    async findDepartmentBySlug(slug) {
      const row = (await Department.findOne({ slug, isActive: true })
        .select({ name: 1, slug: 1, description: 1, icon: 1 })
        .lean()
        .exec()) as unknown as DepartmentLeanRow | null;
      return row ? toDepartmentRecord(row) : null;
    },

    async findDoctorById(id: string) {
      if (!isObjectIdHex(id)) {
        return null;
      }

      const now = new Date();

      const user = (await User.findOne({
        _id: toObjectId(id),
        status: "active",
      })
        .select({ name: 1, avatarUrl: 1, createdAt: 1 })
        .lean()
        .exec()) as unknown as {
          _id: Types.ObjectId;
          name: string;
          avatarUrl?: string;
          createdAt: Date;
        } | null;

      if (!user) {
        return null;
      }

      const profile = (await OperatorProfile.findOne({
        userId: user._id,
        verificationStatus: "verified",
        $or: [
          {
            directoryRecordType: "demo",
            directoryReviewStatus: "not_required",
          },
          {
            directoryRecordType: "real",
            directoryReviewStatus: "approved",
            directoryApprovalExpiresAt: { $gt: now },
          },
        ],
      })
        .select({
          userId: 1,
          name: 1,
          avatarUrl: 1,
          professionalTitle: 1,
          qualifications: 1,
          experienceYears: 1,
          directoryRecordType: 1,
          directoryReviewStatus: 1,
          department: 1,
          clinicIds: 1,
          specialties: 1,
          availableFeeRange: 1,
          verificationSubmittedAt: 1,
          verifiedAt: 1,
          verifiedBy: 1,
          createdAt: 1,
          bmdcEvidenceConfirmed: 1,
        })
        .lean()
        .exec()) as unknown as {
          userId: Types.ObjectId;
          name: string;
          avatarUrl?: string;
          professionalTitle?: string;
          qualifications: string[];
          experienceYears?: number;
          directoryRecordType: "demo" | "real";
          directoryReviewStatus: "not_required" | "pending" | "approved" | "rejected";
          department?: Types.ObjectId | null;
          clinicIds: Types.ObjectId[];
          specialties: Types.ObjectId[];
          availableFeeRange?: { minPoisha: number; maxPoisha: number } | null;
          verificationSubmittedAt?: Date;
          verifiedAt?: Date;
          verifiedBy?: Types.ObjectId;
          createdAt: Date;
          bmdcEvidenceConfirmed?: boolean;
        } | null;

      if (!profile) {
        return null;
      }

      const departmentSummaries = await loadDepartmentSummaries(
        profile.department ? [profile.department] : []
      );

      const clinicAssociations = await loadVerifiedClinicAssociations(
        profile.clinicIds
      );

      const department = profile.department
        ? (departmentSummaries.get(profile.department.toString()) ?? null)
        : null;

      const clinics: OperatorClinicAssociation[] = profile.clinicIds.map(
        (clinicId: Types.ObjectId) => {
          const result = clinicAssociations.get(clinicId.toString()) ?? null;
          return result;
        }
      ).filter(Boolean) as OperatorClinicAssociation[];

      return {
        id: profile.userId.toString(),
        name: profile.name,
        avatarUrl: profile.avatarUrl,
        professionalTitle: profile.professionalTitle,
        qualifications: profile.qualifications,
        experienceYears: profile.experienceYears,
        directoryRecordType: profile.directoryRecordType,
        directoryReviewStatus: profile.directoryReviewStatus,
        department,
        clinicIds: profile.clinicIds,
        clinics,
        specialties: departmentSummaries.size > 0
          ? Array.from(departmentSummaries.values())
          : [],
        bmdcEvidenceConfirmed: profile.bmdcEvidenceConfirmed,
        availableFeeRange: profile.availableFeeRange ?? null,
        verificationSubmittedAt: profile.verificationSubmittedAt,
        verifiedAt: profile.verifiedAt,
        verifiedBy: profile.verifiedBy,
        createdAt: profile.createdAt,
      };
    },
  };
}
