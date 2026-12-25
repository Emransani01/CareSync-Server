import { Types } from "mongoose";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  ListClinicsQuery,
  ListDepartmentsQuery,
  ListOperatorsQuery,
} from "../src/discovery/discoveryRepository.js";
import { createMongooseDiscoveryRepository } from "../src/discovery/mongooseDiscoveryRepository.js";
import { Clinic } from "../src/models/Clinic.model.js";
import { Department } from "../src/models/Department.model.js";
import { OperatorProfile } from "../src/models/OperatorProfile.model.js";
import { Slot } from "../src/models/Slot.model.js";
import { User } from "../src/models/User.model.js";

const OPERATOR_ID = new Types.ObjectId();
const DEPARTMENT_ID = new Types.ObjectId();
const CLINIC_ID = new Types.ObjectId();
const CREATED_AT = new Date("2026-01-01T00:00:00.000Z");
const NOW = new Date("2026-06-01T00:00:00.000Z");

function createRepository() {
  return createMongooseDiscoveryRepository({ now: () => NOW });
}

interface RecordedCall {
  method: string;
  args: unknown[];
}

interface QueryMock {
  chain: never;
  calls: RecordedCall[];
}

function createQueryMock<T>(result: T): QueryMock {
  const calls: RecordedCall[] = [];
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "sort", "skip", "limit", "lean"]) {
    chain[method] = (...args: unknown[]) => {
      calls.push({ method, args });
      return chain;
    };
  }
  chain.exec = async () => {
    calls.push({ method: "exec", args: [] });
    return result;
  };
  return { chain: chain as never, calls };
}

function createExecMock<T>(result: T) {
  return {
    exec: vi.fn().mockResolvedValue(result),
  } as never;
}

function callArgs(calls: RecordedCall[], method: string): unknown[] {
  const call = calls.find((item) => item.method === method);
  if (!call) {
    throw new Error(`Expected call to ${method}`);
  }
  return call.args;
}

const DEPARTMENT_ROW = {
  _id: DEPARTMENT_ID,
  name: "Cardiology",
  slug: "cardiology",
  description: "Heart care",
  icon: "heart",
  internalSecret: "SENTINEL-DEPARTMENT-INTERNAL",
};

const CLINIC_ROW = {
  _id: CLINIC_ID,
  name: "Test Clinic",
  slug: "test-clinic",
  description: "Public clinic description",
  address: "123 Test Road",
  city: "Dhaka",
  location: { type: "Point", coordinates: [90.4125, 23.8103] },
  imageUrl: "https://cdn.example.test/clinic.png",
  imagePublicId: "SENTINEL-CLINIC-IMAGE-KEY",
  departmentIds: [DEPARTMENT_ID],
  amenities: ["Parking"],
  verificationStatus: "verified",
  verificationDocumentIds: [new Types.ObjectId()],
  verifiedBy: OPERATOR_ID,
  verifiedAt: CREATED_AT,
  createdAt: CREATED_AT,
  email: "SENTINEL-CLINIC-EMAIL",
};

const PROFILE_ROW = {
  userId: OPERATOR_ID,
  licenseNumber: "SENTINEL-LICENSE-NUMBER",
  bio: "Public operator bio",
  qualifications: ["MBBS", "FCPS"],
  experienceYears: 10,
  departmentId: DEPARTMENT_ID,
  clinicIds: [CLINIC_ID],
  verificationStatus: "verified",
  verifiedBy: OPERATOR_ID,
  verificationDocumentIds: [new Types.ObjectId()],
};

const USER_ROW = {
  _id: OPERATOR_ID,
  name: "Dr. Test Operator",
  avatarUrl: "https://cdn.example.test/avatar.png",
  email: "SENTINEL-OPERATOR-EMAIL",
  passwordHash: "SENTINEL-PASSWORD-HASH",
  googleId: "SENTINEL-GOOGLE-ID",
  role: "operator",
  status: "active",
  emailVerified: true,
  createdAt: CREATED_AT,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("mongoose discovery repository - operators", () => {
  it("builds the visibility pipeline with all filters, slot fee status, safe regex projection, and deterministic pagination", async () => {
    const clinicDistinctSpy = vi
      .spyOn(Clinic, "distinct")
      .mockReturnValue(createExecMock([CLINIC_ID]));
    const slotDistinctSpy = vi
      .spyOn(Slot, "distinct")
      .mockReturnValue(createExecMock([OPERATOR_ID]));
    const userAggregateSpy = vi.spyOn(User, "aggregate").mockReturnValue(
      createExecMock([
        {
          items: [
            {
              ...USER_ROW,
              profile: PROFILE_ROW,
              extraInternal: "SENTINEL-AGGREGATION-ROW",
            },
          ],
          total: [{ count: 7 }],
        },
      ]),
    );
    const departmentFind = createQueryMock([DEPARTMENT_ROW]);
    const departmentFindSpy = vi
      .spyOn(Department, "find")
      .mockReturnValue(departmentFind.chain);
    const clinicFind = createQueryMock([
      { ...CLINIC_ROW, approvalNote: "SENTINEL-APPROVAL-NOTE" },
    ]);
    const clinicFindSpy = vi
      .spyOn(Clinic, "find")
      .mockReturnValue(clinicFind.chain);
    const slotAggregateSpy = vi.spyOn(Slot, "aggregate").mockReturnValue(
      createExecMock([
        { _id: OPERATOR_ID, minPoisha: 100000, maxPoisha: 200000 },
      ]),
    );

    const query: ListOperatorsQuery = {
      q: "a.*b",
      departmentId: DEPARTMENT_ID.toHexString(),
      city: "Dhaka",
      minFeePoisha: 100000,
      maxFeePoisha: 200000,
      sortField: "experienceYears",
      sortDirection: "desc",
      skip: 10,
      limit: 5,
    };

    const result =
      await createRepository().listOperators(query);

    expect(result.totalItems).toBe(7);
    expect(result.items).toHaveLength(1);
    const record = result.items[0];
    expect(record).toBeDefined();
    expect(record?.id).toBe(OPERATOR_ID.toHexString());
    expect(record?.name).toBe("Dr. Test Operator");
    expect(record?.department).toEqual({
      id: DEPARTMENT_ID.toHexString(),
      name: "Cardiology",
      slug: "cardiology",
      icon: "heart",
    });
    expect(record?.clinics).toEqual([
      {
        id: CLINIC_ID.toHexString(),
        name: "Test Clinic",
        slug: "test-clinic",
        city: "Dhaka",
        address: "123 Test Road",
      },
    ]);
    expect(record?.availableFeeRange).toEqual({
      minPoisha: 100000,
      maxPoisha: 200000,
    });
    expect(record?.createdAt).toEqual(CREATED_AT);
    expect(JSON.stringify(result)).not.toMatch(
      /SENTINEL|passwordHash|licenseNumber|verificationStatus|verificationDocumentIds|verifiedBy|imagePublicId|email|extraInternal/,
    );

    const clinicDistinctFilter = clinicDistinctSpy.mock.calls[0]?.[1] as {
      verificationStatus: string;
      $or: Array<Record<string, RegExp>>;
    };
    expect(clinicDistinctSpy).toHaveBeenCalledWith("_id", expect.any(Object));
    expect(clinicDistinctFilter.verificationStatus).toBe("verified");
    expect(clinicDistinctFilter.$or).toEqual([
      { city: /Dhaka/i },
      { upazila: /Dhaka/i },
      { district: /Dhaka/i },
      { division: /Dhaka/i },
      { address: /Dhaka/i },
    ]);

    expect(slotDistinctSpy).toHaveBeenCalledWith("operatorId", {
      status: "available",
      startsAt: { $gt: NOW },
      feePoisha: { $gte: 100000, $lte: 200000 },
    });

    const pipeline = userAggregateSpy.mock.calls[0]?.[0] as unknown as Array<
      Record<string, unknown>
    >;
    expect(pipeline[0]).toEqual({
      $match: { role: "operator", status: "active" },
    });
    expect(pipeline[1]).toEqual({
      $lookup: {
        from: "operator_profiles",
        localField: "_id",
        foreignField: "userId",
        as: "profile",
      },
    });
    expect(pipeline[2]).toEqual({ $unwind: "$profile" });

    const profileMatch = (pipeline[3] as { $match: Record<string, unknown> })
      .$match;
    expect(profileMatch["profile.verificationStatus"]).toBe("verified");
    expect(profileMatch.$or).toEqual([
      { "profile.directoryRecordType": { $ne: "real" } },
      {
        "profile.directoryRecordType": "real",
        "profile.directoryReviewStatus": "approved",
        "profile.directoryApprovalExpiresAt": { $gt: NOW },
      },
    ]);
    const departmentBranches = (
      (profileMatch.$and as Array<{ $or: Array<Record<string, unknown>> }>)[0]
        .$or
    );
    expect(
      (departmentBranches[0]?.["profile.departmentId"] as Types.ObjectId).equals(
        DEPARTMENT_ID,
      ),
    ).toBe(true);
    expect(
      (departmentBranches[1]?.["profile.specialtyDepartmentIds"] as Types.ObjectId).equals(
        DEPARTMENT_ID,
      ),
    ).toBe(true);
    expect(
      Object.values(
        profileMatch["profile.clinicIds"] as { $in: Types.ObjectId[] },
      )[0].map(String),
    ).toEqual([CLINIC_ID.toHexString()]);
    expect(
      Object.values(
        profileMatch["profile.userId"] as { $in: Types.ObjectId[] },
      )[0].map(String),
    ).toEqual([OPERATOR_ID.toHexString()]);

    const searchMatch = (pipeline[4] as { $match: Record<string, unknown> })
      .$match;
    const orBranches = searchMatch.$or as Array<Record<string, RegExp>>;
    expect(orBranches).toHaveLength(3);
    expect(Object.keys(orBranches[0] ?? {})).toEqual(["name"]);
    expect(Object.keys(orBranches[1] ?? {})).toEqual(["profile.professionalTitle"]);
    expect(Object.keys(orBranches[2] ?? {})).toEqual(["profile.bio"]);
    for (const branch of orBranches) {
      const pattern = Object.values(branch)[0] as RegExp;
      expect(pattern).toBeInstanceOf(RegExp);
      expect(pattern.source).toBe("a\\.\\*b");
      expect(pattern.flags).toBe("i");
    }

    const projection = (pipeline[5] as { $project: Record<string, number> })
      .$project;
    expect(Object.keys(projection).sort()).toEqual(
      [
        "name",
        "avatarUrl",
        "createdAt",
        "profile.userId",
        "profile.bio",
        "profile.professionalTitle",
        "profile.qualifications",
        "profile.experienceYears",
        "profile.departmentId",
        "profile.specialtyDepartmentIds",
        "profile.directoryRecordType",
        "profile.directoryReviewStatus",
        "profile.clinicIds",
        "profile.bmdcConfirmationStatus",
      ].sort(),
    );
    expect(JSON.stringify(pipeline)).not.toMatch(
      /passwordHash|licenseNumber|bmdcRegistrationNumber|verificationDocumentIds|bmdcEvidenceDocumentIds|verifiedBy|bmdcConfirmedBy|email|googleId/,
    );

    expect(pipeline).toContainEqual({
      $sort: { "profile.experienceYears": -1, _id: -1 },
    });
    const facetStage = pipeline.find((stage) => "$facet" in stage);
    expect(facetStage).toEqual({
      $facet: {
        items: [{ $skip: 10 }, { $limit: 5 }],
        total: [{ $count: "count" }],
      },
    });
    expect(pipeline.filter((stage) => "$limit" in stage)).toHaveLength(0);
    expect(userAggregateSpy).toHaveBeenCalledTimes(1);

    const departmentFindFilter = departmentFindSpy.mock.calls[0]?.[0] as {
      _id: { $in: Types.ObjectId[] };
    };
    expect(departmentFindFilter._id.$in.map(String)).toEqual([
      DEPARTMENT_ID.toHexString(),
    ]);
    expect(callArgs(departmentFind.calls, "select")[0]).toEqual({
      name: 1,
      slug: 1,
      icon: 1,
    });

    const clinicFindFilter = clinicFindSpy.mock.calls[0]?.[0] as {
      _id: { $in: Types.ObjectId[] };
      verificationStatus: string;
    };
    expect(clinicFindFilter.verificationStatus).toBe("verified");
    expect(clinicFindFilter._id.$in.map(String)).toEqual([
      CLINIC_ID.toHexString(),
    ]);
    expect(callArgs(clinicFind.calls, "select")[0]).toEqual({
      name: 1,
      slug: 1,
      city: 1,
      upazila: 1,
      division: 1,
      district: 1,
      address: 1,
    });

    const feeRangePipeline = slotAggregateSpy.mock.calls[0]?.[0] as unknown as Array<
      Record<string, unknown>
    >;
    expect(feeRangePipeline).toEqual([
      {
        $match: {
          operatorId: { $in: [OPERATOR_ID] },
          status: "available",
          startsAt: { $gt: NOW },
        },
      },
      {
        $group: {
          _id: "$operatorId",
          minPoisha: { $min: "$feePoisha" },
          maxPoisha: { $max: "$feePoisha" },
        },
      },
    ]);
    expect(slotAggregateSpy).toHaveBeenCalledTimes(1);
  });

  it("short-circuits city and fee filters when no eligible clinics or available slots match", async () => {
    const clinicDistinctSpy = vi
      .spyOn(Clinic, "distinct")
      .mockReturnValue(createExecMock([]));
    const userAggregateSpy = vi.spyOn(User, "aggregate");
    const baseQuery: Omit<ListOperatorsQuery, "city"> = {
      sortField: "name",
      sortDirection: "asc",
      skip: 0,
      limit: 10,
    };

    const cityResult =
      await createRepository().listOperators({
        ...baseQuery,
        city: "Nowhere",
      });
    expect(cityResult).toEqual({ items: [], totalItems: 0 });
    expect(userAggregateSpy).not.toHaveBeenCalled();
    const cityFilter = clinicDistinctSpy.mock.calls[0]?.[1] as {
      verificationStatus: string;
      city: RegExp;
    };
    expect(cityFilter.verificationStatus).toBe("verified");

    vi.restoreAllMocks();
    const slotDistinctSpy = vi
      .spyOn(Slot, "distinct")
      .mockReturnValue(createExecMock([]));
    const aggregateAfterReset = vi.spyOn(User, "aggregate");

    const feeResult =
      await createRepository().listOperators({
        ...baseQuery,
        minFeePoisha: 100000,
      });
    expect(feeResult).toEqual({ items: [], totalItems: 0 });
    expect(slotDistinctSpy).toHaveBeenCalledWith("operatorId", {
      status: "available",
      startsAt: { $gt: NOW },
      feePoisha: { $gte: 100000 },
    });
    expect(aggregateAfterReset).not.toHaveBeenCalled();
    expect(slotDistinctSpy).toHaveBeenCalledTimes(1);
  });

  it("returns operator detail only for an active operator user with a verified profile", async () => {
    const userFindOne = createQueryMock(USER_ROW);
    const userFindOneSpy = vi
      .spyOn(User, "findOne")
      .mockReturnValue(userFindOne.chain);
    const profileFindOne = createQueryMock(PROFILE_ROW);
    const profileFindOneSpy = vi
      .spyOn(OperatorProfile, "findOne")
      .mockReturnValue(profileFindOne.chain);
    const departmentFind = createQueryMock([DEPARTMENT_ROW]);
    vi.spyOn(Department, "find").mockReturnValue(departmentFind.chain);
    const clinicFind = createQueryMock([CLINIC_ROW]);
    vi.spyOn(Clinic, "find").mockReturnValue(clinicFind.chain);
    vi.spyOn(Slot, "aggregate").mockReturnValue(
      createExecMock([
        { _id: OPERATOR_ID, minPoisha: 125000, maxPoisha: 175000 },
      ]),
    );

    const result = await createRepository().findOperatorById(
      OPERATOR_ID.toHexString(),
    );

    expect(result?.id).toBe(OPERATOR_ID.toHexString());
    expect(result?.availableFeeRange).toEqual({
      minPoisha: 125000,
      maxPoisha: 175000,
    });
    expect(JSON.stringify(result)).not.toMatch(
      /SENTINEL|passwordHash|licenseNumber|verificationStatus|verificationDocumentIds|verifiedBy|imagePublicId|email/,
    );

    const userFilter = userFindOneSpy.mock.calls[0]?.[0] as {
      _id: Types.ObjectId;
      role: string;
      status: string;
    };
    expect(userFilter._id.equals(OPERATOR_ID)).toBe(true);
    expect(userFilter.role).toBe("operator");
    expect(userFilter.status).toBe("active");
    expect(callArgs(userFindOne.calls, "select")[0]).toEqual({
      name: 1,
      avatarUrl: 1,
      createdAt: 1,
    });

    const profileFilter = profileFindOneSpy.mock.calls[0]?.[0] as {
      userId: Types.ObjectId;
      verificationStatus: string;
    };
    expect(profileFilter.userId.equals(OPERATOR_ID)).toBe(true);
    expect(profileFilter.verificationStatus).toBe("verified");
    expect(profileFilter.$or).toEqual([
      { directoryRecordType: { $ne: "real" } },
      {
        directoryRecordType: "real",
        directoryReviewStatus: "approved",
        directoryApprovalExpiresAt: { $gt: NOW },
      },
    ]);
    expect(callArgs(profileFindOne.calls, "select")[0]).toEqual({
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
    });
  });

  it("returns null without reading a profile when the linked active operator user is missing", async () => {
    vi.spyOn(User, "findOne").mockReturnValue(createQueryMock(null).chain);
    const profileFindOne = vi.spyOn(OperatorProfile, "findOne");

    const result = await createRepository().findOperatorById(
      OPERATOR_ID.toHexString(),
    );

    expect(result).toBeNull();
    expect(profileFindOne).not.toHaveBeenCalled();

    const invalidIdResult =
      await createRepository().findOperatorById("not-an-id");
    expect(invalidIdResult).toBeNull();
  });
});

describe("mongoose discovery repository - clinics", () => {
  it("applies verified visibility and public filters to list and count queries with sorting and pagination", async () => {
    const clinicFind = createQueryMock([CLINIC_ROW]);
    const clinicFindSpy = vi
      .spyOn(Clinic, "find")
      .mockReturnValue(clinicFind.chain);
    const countSpy = vi
      .spyOn(Clinic, "countDocuments")
      .mockReturnValue(createExecMock(3));
    const departmentFind = createQueryMock([DEPARTMENT_ROW]);
    vi.spyOn(Department, "find").mockReturnValue(departmentFind.chain);

    const query: ListClinicsQuery = {
      q: "x+y",
      departmentId: DEPARTMENT_ID.toHexString(),
      city: "Dhaka",
      sortField: "city",
      sortDirection: "desc",
      skip: 4,
      limit: 2,
    };

    const result = await createRepository().listClinics(query);

    expect(result.totalItems).toBe(3);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      id: CLINIC_ID.toHexString(),
      name: "Test Clinic",
      slug: "test-clinic",
      address: "123 Test Road",
      city: "Dhaka",
      location: { longitude: 90.4125, latitude: 23.8103 },
      departments: [
        { id: DEPARTMENT_ID.toHexString(), name: "Cardiology", slug: "cardiology" },
      ],
      amenities: ["Parking"],
    });
    expect(JSON.stringify(result)).not.toMatch(
      /SENTINEL|imagePublicId|verificationStatus|verificationDocumentIds|verifiedBy|email|approvalNote/,
    );

    const filter = clinicFindSpy.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(filter.verificationStatus).toBe("verified");
    expect((filter.departmentIds as Types.ObjectId).equals(DEPARTMENT_ID)).toBe(
      true,
    );
    expect((filter.city as RegExp).source).toBe("^Dhaka$");
    expect((filter.city as RegExp).flags).toBe("i");

    const orBranches = filter.$or as Array<Record<string, RegExp>>;
    expect(orBranches.map((branch) => Object.keys(branch)[0])).toEqual([
      "name",
      "description",
      "city",
      "address",
    ]);
    for (const branch of orBranches) {
      const pattern = Object.values(branch)[0] as RegExp;
      expect(pattern.source).toBe("x\\+y");
      expect(pattern.flags).toBe("i");
    }

    expect(countSpy.mock.calls[0]?.[0]).toBe(filter);
    expect(callArgs(clinicFind.calls, "select")[0]).toEqual({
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
    });
    expect(callArgs(clinicFind.calls, "sort")[0]).toEqual({
      city: -1,
      _id: -1,
    });
    expect(callArgs(clinicFind.calls, "skip")[0]).toBe(4);
    expect(callArgs(clinicFind.calls, "limit")[0]).toBe(2);
    expect(
      clinicFind.calls.some((call) => call.method === "lean"),
    ).toBe(true);
  });

  it("applies verified visibility to clinic detail lookups by id and slug", async () => {
    const byIdQuery = createQueryMock(CLINIC_ROW);
    const bySlugQuery = createQueryMock(CLINIC_ROW);
    const clinicFindOneSpy = vi
      .spyOn(Clinic, "findOne")
      .mockReturnValueOnce(byIdQuery.chain)
      .mockReturnValueOnce(bySlugQuery.chain);
    const departmentFindById = createQueryMock([DEPARTMENT_ROW]);
    const departmentFindBySlug = createQueryMock([DEPARTMENT_ROW]);
    vi.spyOn(Department, "find")
      .mockReturnValueOnce(departmentFindById.chain)
      .mockReturnValueOnce(departmentFindBySlug.chain);

    const repo = createRepository();
    const byId = await repo.findClinicById(CLINIC_ID.toHexString());
    const bySlug = await repo.findClinicBySlug("test-clinic");

    expect(byId?.id).toBe(CLINIC_ID.toHexString());
    expect(bySlug?.slug).toBe("test-clinic");

    const idFilter = clinicFindOneSpy.mock.calls[0]?.[0] as {
      _id: Types.ObjectId;
      verificationStatus: string;
    };
    expect(idFilter._id.equals(CLINIC_ID)).toBe(true);
    expect(idFilter.verificationStatus).toBe("verified");
    expect(clinicFindOneSpy.mock.calls[1]?.[0]).toEqual({
      slug: "test-clinic",
      verificationStatus: "verified",
    });

    expect(callArgs(byIdQuery.calls, "select")[0]).toEqual({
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
    });
    expect(callArgs(bySlugQuery.calls, "select")[0]).toEqual(
      callArgs(byIdQuery.calls, "select")[0],
    );
  });
});

describe("mongoose discovery repository - departments", () => {
  it("lists departments with public search fields, deterministic sort, pagination, and identical count filter", async () => {
    const departmentFind = createQueryMock([DEPARTMENT_ROW]);
    const departmentFindSpy = vi
      .spyOn(Department, "find")
      .mockReturnValue(departmentFind.chain);
    const countSpy = vi
      .spyOn(Department, "countDocuments")
      .mockReturnValue(createExecMock(4));

    const query: ListDepartmentsQuery = {
      q: "x+y",
      sortField: "createdAt",
      sortDirection: "desc",
      skip: 2,
      limit: 5,
    };

    const result =
      await createRepository().listDepartments(query);

    expect(result.totalItems).toBe(4);
    expect(result.items).toEqual([
      {
        id: DEPARTMENT_ID.toHexString(),
        name: "Cardiology",
        slug: "cardiology",
        description: "Heart care",
        icon: "heart",
      },
    ]);
    expect(JSON.stringify(result)).not.toMatch(
      /SENTINEL|internalSecret|createdAt|updatedAt/,
    );

    const filter = departmentFindSpy.mock.calls[0]?.[0] as Record<
      string,
      unknown
    >;
    const orBranches = filter.$or as Array<Record<string, RegExp>>;
    expect(orBranches.map((branch) => Object.keys(branch)[0])).toEqual([
      "name",
      "description",
    ]);
    for (const branch of orBranches) {
      const pattern = Object.values(branch)[0] as RegExp;
      expect(pattern.source).toBe("x\\+y");
      expect(pattern.flags).toBe("i");
    }
    expect(countSpy.mock.calls[0]?.[0]).toBe(filter);
    expect(callArgs(departmentFind.calls, "select")[0]).toEqual({
      name: 1,
      slug: 1,
      description: 1,
      icon: 1,
    });
    expect(callArgs(departmentFind.calls, "sort")[0]).toEqual({
      createdAt: -1,
      _id: -1,
    });
    expect(callArgs(departmentFind.calls, "skip")[0]).toBe(2);
    expect(callArgs(departmentFind.calls, "limit")[0]).toBe(5);
    expect(
      departmentFind.calls.some((call) => call.method === "lean"),
    ).toBe(true);
  });

  it("finds departments by id or slug using public projections", async () => {
    const byIdQuery = createQueryMock(DEPARTMENT_ROW);
    const bySlugQuery = createQueryMock(DEPARTMENT_ROW);
    const findOneSpy = vi
      .spyOn(Department, "findOne")
      .mockReturnValueOnce(byIdQuery.chain)
      .mockReturnValueOnce(bySlugQuery.chain);

    const repo = createRepository();
    const byId = await repo.findDepartmentById(DEPARTMENT_ID.toHexString());
    const bySlug = await repo.findDepartmentBySlug("cardiology");

    expect(byId?.id).toBe(DEPARTMENT_ID.toHexString());
    expect(bySlug?.slug).toBe("cardiology");

    const idFilter = findOneSpy.mock.calls[0]?.[0] as {
      _id: Types.ObjectId;
      isActive: boolean;
    };
    expect(idFilter._id.equals(DEPARTMENT_ID)).toBe(true);
    expect(idFilter.isActive).toBe(true);
    expect(findOneSpy.mock.calls[1]?.[0]).toEqual({
      slug: "cardiology",
      isActive: true,
    });

    for (const queryMock of [byIdQuery, bySlugQuery]) {
      expect(callArgs(queryMock.calls, "select")[0]).toEqual({
        name: 1,
        slug: 1,
        description: 1,
        icon: 1,
      });
      expect(
        queryMock.calls.some((call) => call.method === "lean"),
      ).toBe(true);
    }
  });
});
