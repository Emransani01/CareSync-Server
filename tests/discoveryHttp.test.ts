import type { Server } from "node:http";

import { Types } from "mongoose";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { createApp } from "../src/app.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";
import { InMemoryDiscoveryRepository } from "./helpers/inMemoryDiscoveryRepository.js";

const SENSITIVE_PATTERN =
  /SENTINEL|passwordHash|licenseNumber|verificationDocumentIds|imagePublicId|verificationStatus|verifiedBy|googleId|emailVerified|private@example/;

interface PaginationBody {
  page: number;
  limit: number;
  totalItems: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

interface DiscoveryListItem {
  id: string;
  name: string;
  [key: string]: unknown;
}

interface ListResponseBody {
  success: true;
  data: {
    items: DiscoveryListItem[];
    pagination: PaginationBody;
  };
}

interface ErrorResponseBody {
  success: false;
  error: {
    code: string;
    message: string;
    details?: Array<{ path: string; code: string; message: string }>;
  };
}

interface DepartmentSummary {
  id: string;
  name: string;
  slug: string;
  icon?: string;
}

interface OperatorDto {
  id: string;
  name: string;
  avatarUrl?: string;
  bio?: string;
  qualifications: string[];
  professionalTitle?: string;
  experienceYears?: number;
  directoryRecordType: "demo" | "real";
  department: DepartmentSummary | null;
  specialties: DepartmentSummary[];
  clinics: Array<{
    id: string;
    name: string;
    slug: string;
    city: string;
    address: string;
  }>;
  availableFeeRange: { minPoisha: number; maxPoisha: number } | null;
}

interface ClinicDto {
  id: string;
  name: string;
  slug: string;
  description?: string;
  address: string;
  city: string;
  location: { type: "Point"; coordinates: [number, number] };
  imageUrl?: string;
  departments: DepartmentSummary[];
  amenities: string[];
}

interface DepartmentDto {
  id: string;
  name: string;
  slug: string;
  description?: string;
  icon?: string;
}

interface SeededIds {
  deptCardiology: string;
  deptDermatology: string;
  deptNeurology: string;
  clinicAlpha: string;
  clinicBeta: string;
  clinicGamma: string;
  clinicPending: string;
  clinicRejected: string;
  opAlpha: string;
  opBeta: string;
  opGamma: string;
  opDelta: string;
  opPending: string;
  opRejected: string;
  opSuspended: string;
  opPatientRole: string;
  opNoProfile: string;
}

const repository = new InMemoryDiscoveryRepository();
let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const app = createApp({
    config: makeTestAuthConfig(),
    repository: new InMemoryAuthRepository(),
    discoveryRepository: repository,
    authRateLimit: { limit: 10_000, windowMs: 60_000 },
  });
  server = await new Promise<Server>((resolve) => {
    const listeningServer = app.listen(0, () => resolve(listeningServer));
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Test server did not expose a TCP port.");
  }
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
});

beforeEach(() => {
  repository.users.length = 0;
  repository.profiles.length = 0;
  repository.clinics.length = 0;
  repository.departments.length = 0;
  repository.slots.length = 0;
});

async function get(path: string) {
  const response = await fetch(`${baseUrl}${path}`);
  const text = await response.text();
  const body: unknown = text.length > 0 ? JSON.parse(text) : undefined;
  return { status: response.status, body, text };
}

function expectListSuccess(
  result: Awaited<ReturnType<typeof get>>,
): ListResponseBody {
  expect(result.status).toBe(200);
  const body = result.body as ListResponseBody;
  expect(body.success).toBe(true);
  expect(Object.keys(result.body as object).sort()).toEqual([
    "data",
    "success",
  ]);
  expect(Object.keys(body.data).sort()).toEqual(["items", "pagination"]);
  expect(Array.isArray(body.data.items)).toBe(true);
  expect(Object.keys(body.data.pagination).sort()).toEqual([
    "hasNextPage",
    "hasPreviousPage",
    "limit",
    "page",
    "totalItems",
    "totalPages",
  ]);
  expect(result.text).not.toMatch(SENSITIVE_PATTERN);
  return body;
}

function expectError(
  result: Awaited<ReturnType<typeof get>>,
  status: number,
  code: string,
): ErrorResponseBody {
  expect(result.status).toBe(status);
  const body = result.body as ErrorResponseBody;
  expect(body.success).toBe(false);
  expect(Object.keys(result.body as object).sort()).toEqual([
    "error",
    "success",
  ]);
  expect(body.error.code).toBe(code);
  expect(typeof body.error.message).toBe("string");
  expect(body.error.message.length).toBeGreaterThan(0);
  for (const key of Object.keys(body.error)) {
    expect(["code", "details", "message"]).toContain(key);
  }
  if (body.error.details) {
    for (const issue of body.error.details) {
      expect(Object.keys(issue).sort()).toEqual(["code", "message", "path"]);
    }
  }
  return body;
}

function namesOf(body: ListResponseBody): string[] {
  return body.data.items.map((item) => item.name);
}

function idsOf(body: ListResponseBody): string[] {
  return body.data.items.map((item) => item.id);
}

async function getOperatorDetail(id: string): Promise<OperatorDto> {
  const result = await get(`/api/v1/operators/${id}`);
  expect(result.status).toBe(200);
  const body = result.body as {
    success: true;
    data: { operator: OperatorDto };
  };
  expect(body.success).toBe(true);
  expect(Object.keys(body.data)).toEqual(["operator"]);
  expect(result.text).not.toMatch(SENSITIVE_PATTERN);
  return body.data.operator;
}

async function getClinicDetail(identifier: string): Promise<ClinicDto> {
  const result = await get(`/api/v1/clinics/${identifier}`);
  expect(result.status).toBe(200);
  const body = result.body as {
    success: true;
    data: { clinic: ClinicDto };
  };
  expect(body.success).toBe(true);
  expect(Object.keys(body.data)).toEqual(["clinic"]);
  expect(result.text).not.toMatch(SENSITIVE_PATTERN);
  return body.data.clinic;
}

async function getDepartmentDetail(identifier: string): Promise<DepartmentDto> {
  const result = await get(`/api/v1/departments/${identifier}`);
  expect(result.status).toBe(200);
  const body = result.body as {
    success: true;
    data: { department: DepartmentDto };
  };
  expect(body.success).toBe(true);
  expect(Object.keys(body.data)).toEqual(["department"]);
  return body.data.department;
}

function seedBase(): SeededIds {
  const deptCardiology = repository.addDepartment({
    name: "Cardiology",
    slug: "cardiology",
    description: "Heart and cardiovascular care",
    icon: "heart",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
  });
  const deptDermatology = repository.addDepartment({
    name: "Dermatology",
    slug: "dermatology",
    description: "Skin care and dermatology",
    icon: "skin",
    createdAt: new Date("2026-01-02T00:00:00.000Z"),
  });
  const deptNeurology = repository.addDepartment({
    name: "Neurology",
    slug: "neurology",
    description: "Brain and nervous system care",
    icon: "brain",
    createdAt: new Date("2026-01-03T00:00:00.000Z"),
  });

  const clinicAlpha = repository.addClinic({
    name: "Alpha Heart Clinic",
    slug: "alpha-heart-clinic",
    description: "Advanced cardiac diagnostics",
    address: "12 Heart Road",
    city: "Dhaka",
    location: { longitude: 90.4125, latitude: 23.8103 },
    imageUrl: "https://cdn.example.test/clinic-alpha.png",
    imagePublicId: "SENTINEL-CLINIC-PUBLIC-ID",
    departmentIds: [deptCardiology, deptNeurology],
    amenities: ["Parking", "Pharmacy"],
    verificationStatus: "verified",
    verifiedBy: "SENTINEL-VERIFIER",
    verificationDocumentIds: ["SENTINEL-CLINIC-DOCUMENT"],
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
  });
  const clinicBeta = repository.addClinic({
    name: "Beta Skin Center",
    slug: "beta-skin-center",
    description: "Dermatology and skin surgery",
    address: "45 Skin Avenue",
    city: "Chattogram",
    location: { longitude: 91.83, latitude: 22.35 },
    imageUrl: "https://cdn.example.test/clinic-beta.png",
    imagePublicId: "SENTINEL-BETA-PUBLIC-ID",
    departmentIds: [deptDermatology],
    amenities: ["Wheelchair access"],
    verificationStatus: "verified",
    createdAt: new Date("2026-01-02T00:00:00.000Z"),
  });
  const clinicGamma = repository.addClinic({
    name: "Gamma Neuro Hospital",
    slug: "gamma-neuro-hospital",
    description: "Neurology inpatient care",
    address: "78 Brain Street",
    city: "Dhaka",
    location: { longitude: 90.45, latitude: 23.82 },
    departmentIds: [deptNeurology],
    amenities: ["Emergency", "Parking"],
    verificationStatus: "verified",
    createdAt: new Date("2026-01-03T00:00:00.000Z"),
  });
  const clinicPending = repository.addClinic({
    name: "Hidden Pending Clinic",
    slug: "hidden-pending-clinic",
    description: "Pending verification clinic",
    address: "1 Pending Road",
    city: "Dhaka",
    departmentIds: [deptCardiology],
    verificationStatus: "pending",
  });
  const clinicRejected = repository.addClinic({
    name: "Hidden Rejected Clinic",
    slug: "hidden-rejected-clinic",
    description: "Rejected verification clinic",
    address: "2 Rejected Road",
    city: "Dhaka",
    departmentIds: [deptDermatology],
    verificationStatus: "rejected",
  });

  const opAlpha = repository.addUser({
    name: "Dr. Ayesha Rahman",
    role: "operator",
    status: "active",
    email: "ayesha.private@example.test",
    passwordHash: "SENTINEL-PASSWORD-HASH",
    googleId: "SENTINEL-GOOGLE-ID",
    emailVerified: true,
    avatarUrl: "https://cdn.example.test/ayesha.png",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
  });
  repository.addOperatorProfile({
    userId: opAlpha,
    licenseNumber: "LIC-ALPHA-SENTINEL",
    bio: "Senior cardiologist focusing on preventive heart care",
    qualifications: ["MBBS", "FCPS Cardiology"],
    experienceYears: 12,
    departmentId: deptCardiology,
    clinicIds: [clinicAlpha, clinicPending],
    verificationStatus: "verified",
    verifiedBy: "SENTINEL-VERIFIER",
    verificationDocumentIds: ["SENTINEL-OPERATOR-DOCUMENT"],
  });

  const opBeta = repository.addUser({
    name: "Dr. Bilal Ahmed",
    role: "operator",
    status: "active",
    email: "bilal.private@example.test",
    passwordHash: "SENTINEL-PASSWORD-HASH-BETA",
    createdAt: new Date("2026-01-02T00:00:00.000Z"),
  });
  repository.addOperatorProfile({
    userId: opBeta,
    licenseNumber: "LIC-BETA-SENTINEL",
    bio: "Dermatologist with laser therapy expertise",
    qualifications: ["MBBS", "DDV"],
    experienceYears: 7,
    departmentId: deptDermatology,
    clinicIds: [clinicBeta],
    verificationStatus: "verified",
  });

  const opGamma = repository.addUser({
    name: "Dr. Camila Chowdhury",
    role: "operator",
    status: "active",
    email: "camila.private@example.test",
    createdAt: new Date("2026-01-03T00:00:00.000Z"),
  });
  repository.addOperatorProfile({
    userId: opGamma,
    licenseNumber: "LIC-GAMMA-SENTINEL",
    bio: "Neurologist treating migraine and epilepsy",
    qualifications: ["MBBS", "FCPS Neurology"],
    experienceYears: 15,
    departmentId: deptNeurology,
    clinicIds: [clinicGamma],
    verificationStatus: "verified",
  });

  const opDelta = repository.addUser({
    name: "Dr. Delta NoSlots",
    role: "operator",
    status: "active",
    createdAt: new Date("2026-01-04T00:00:00.000Z"),
  });
  repository.addOperatorProfile({
    userId: opDelta,
    licenseNumber: "LIC-DELTA-SENTINEL",
    bio: "General consultation without available slots",
    qualifications: ["MBBS"],
    experienceYears: 5,
    departmentId: deptCardiology,
    clinicIds: [clinicAlpha],
    verificationStatus: "verified",
  });

  const opPending = repository.addUser({
    name: "Dr. Pending Profile",
    role: "operator",
    status: "active",
  });
  repository.addOperatorProfile({
    userId: opPending,
    departmentId: deptCardiology,
    clinicIds: [clinicAlpha],
    verificationStatus: "pending",
  });

  const opRejected = repository.addUser({
    name: "Dr. Rejected Profile",
    role: "operator",
    status: "active",
  });
  repository.addOperatorProfile({
    userId: opRejected,
    departmentId: deptCardiology,
    clinicIds: [clinicAlpha],
    verificationStatus: "rejected",
  });

  const opSuspended = repository.addUser({
    name: "Dr. Suspended Account",
    role: "operator",
    status: "suspended",
  });
  repository.addOperatorProfile({
    userId: opSuspended,
    departmentId: deptCardiology,
    clinicIds: [clinicAlpha],
    verificationStatus: "verified",
  });

  const opPatientRole = repository.addUser({
    name: "Synthetic Wrong Role",
    role: "patient",
    status: "active",
  });
  repository.addOperatorProfile({
    userId: opPatientRole,
    departmentId: deptCardiology,
    clinicIds: [clinicAlpha],
    verificationStatus: "verified",
  });

  const opNoProfile = repository.addUser({
    name: "Dr. No Profile",
    role: "operator",
    status: "active",
  });

  repository.addSlot({ operatorId: opAlpha, feePoisha: 150000, status: "available" });
  repository.addSlot({ operatorId: opAlpha, feePoisha: 200000, status: "available" });
  repository.addSlot({ operatorId: opAlpha, feePoisha: 50000, status: "booked" });
  repository.addSlot({ operatorId: opAlpha, feePoisha: 120000, status: "held" });
  repository.addSlot({ operatorId: opAlpha, feePoisha: 30000, status: "cancelled" });

  repository.addSlot({ operatorId: opBeta, feePoisha: 90000, status: "available" });
  repository.addSlot({ operatorId: opBeta, feePoisha: 110000, status: "available" });
  repository.addSlot({ operatorId: opBeta, feePoisha: 60000, status: "booked" });

  repository.addSlot({ operatorId: opGamma, feePoisha: 250000, status: "available" });
  repository.addSlot({ operatorId: opGamma, feePoisha: 100000, status: "held" });

  repository.addSlot({ operatorId: opDelta, feePoisha: 100000, status: "held" });
  repository.addSlot({ operatorId: opDelta, feePoisha: 60000, status: "booked" });
  repository.addSlot({ operatorId: opDelta, feePoisha: 30000, status: "cancelled" });

  for (const hiddenOperatorId of [
    opPending,
    opRejected,
    opSuspended,
    opPatientRole,
  ]) {
    repository.addSlot({
      operatorId: hiddenOperatorId,
      feePoisha: 50000,
      status: "available",
    });
  }

  return {
    deptCardiology,
    deptDermatology,
    deptNeurology,
    clinicAlpha,
    clinicBeta,
    clinicGamma,
    clinicPending,
    clinicRejected,
    opAlpha,
    opBeta,
    opGamma,
    opDelta,
    opPending,
    opRejected,
    opSuspended,
    opPatientRole,
    opNoProfile,
  };
}

describe("GET /api/v1/operators", () => {
  it("exposes the canonical Bangladesh division and district tree", async () => {
    const result = await get("/api/v1/locations");
    expect(result.status).toBe(200);

    const body = result.body as {
      success: true;
      data: {
        divisions: Array<{
          code: string;
          slug: string;
          name: string;
          districts: Array<{
            code: string;
            slug: string;
            name: string;
            divisionSlug: string;
          }>;
        }>;
      };
    };
    expect(body.success).toBe(true);

    const divisions = body.data.divisions;
    expect(divisions).toHaveLength(8);
    expect(divisions.map((division) => division.code).sort()).toEqual([
      "BD-A",
      "BD-B",
      "BD-C",
      "BD-D",
      "BD-E",
      "BD-F",
      "BD-G",
      "BD-H",
    ]);

    const districts = divisions.flatMap((division) => division.districts);
    expect(districts).toHaveLength(64);
    expect(new Set(districts.map((district) => district.code)).size).toBe(64);
    for (const division of divisions) {
      for (const district of division.districts) {
        expect(district.divisionSlug).toBe(division.slug);
      }
    }

    const dhakaDivision = divisions.find(
      (division) => division.slug === "dhaka",
    );
    expect(dhakaDivision?.districts).toHaveLength(13);
    expect(dhakaDivision?.districts).toContainEqual(
      expect.objectContaining({ code: "BD-13", slug: "dhaka" }),
    );
    expect(
      divisions
        .find((division) => division.slug === "khulna")
        ?.districts.map((district) => district.slug),
    ).not.toContain("dhaka");
  });

  it("lists only verified active operators with default name order and public DTOs", async () => {
    const ids = seedBase();
    const result = await get("/api/v1/operators");
    const body = expectListSuccess(result);

    expect(namesOf(body)).toEqual([
      "Dr. Ayesha Rahman",
      "Dr. Bilal Ahmed",
      "Dr. Camila Chowdhury",
      "Dr. Delta NoSlots",
    ]);
    expect(idsOf(body)).toEqual([
      ids.opAlpha,
      ids.opBeta,
      ids.opGamma,
      ids.opDelta,
    ]);
    expect(body.data.pagination).toEqual({
      page: 1,
      limit: 10,
      totalItems: 4,
      totalPages: 1,
      hasNextPage: false,
      hasPreviousPage: false,
    });

    const alpha = body.data.items[0] as unknown as OperatorDto;
    expect(Object.keys(alpha).sort()).toEqual(
      [
        "id",
        "name",
        "avatarUrl",
        "bio",
        "qualifications",
        "experienceYears",
        "department",
        "specialties",
        "directoryRecordType",
        "clinics",
        "availableFeeRange",
      ].sort(),
    );
    expect(alpha.id).toBe(ids.opAlpha);
    expect(alpha.department).toEqual({
      id: ids.deptCardiology,
      name: "Cardiology",
      slug: "cardiology",
      icon: "heart",
    });
    expect(alpha.clinics).toEqual([
      {
        id: ids.clinicAlpha,
        name: "Alpha Heart Clinic",
        slug: "alpha-heart-clinic",
        city: "Dhaka",
        address: "12 Heart Road",
      },
    ]);
    expect(alpha.availableFeeRange).toEqual({
      minPoisha: 150000,
      maxPoisha: 200000,
    });
    expect(alpha.qualifications).toEqual(["MBBS", "FCPS Cardiology"]);

    const delta = body.data.items[3] as unknown as OperatorDto;
    expect(delta.availableFeeRange).toBeNull();

    expect(result.text).not.toContain("Hidden Pending Clinic");
    expect(result.text).not.toContain("Dr. Pending Profile");
    expect(result.text).not.toContain("Dr. Suspended Account");
    expect(result.text).not.toContain("Synthetic Wrong Role");
    expect(result.text).not.toContain("Dr. No Profile");
  });

  it("publishes demo records with an explicit label and gates real records on directory approval", async () => {
    const primary = repository.addDepartment({
      name: "Primary Specialty",
      slug: "primary-specialty",
    });
    const additional = repository.addDepartment({
      name: "Additional Specialty",
      slug: "additional-specialty",
    });
    const clinic = repository.addClinic({
      name: "Verified Directory Clinic",
      slug: "verified-directory-clinic",
      city: "Dhaka",
      departmentIds: [primary, additional],
      verificationStatus: "verified",
    });

    const pendingReal = repository.addUser({
      name: "Synthetic Pending Real",
      role: "operator",
      status: "active",
    });
    repository.addOperatorProfile({
      userId: pendingReal,
      departmentId: primary,
      specialtyDepartmentIds: [additional],
      directoryRecordType: "real",
      directoryReviewStatus: "pending",
      clinicIds: [clinic],
      verificationStatus: "verified",
      professionalTitle: "Consultant",
    });

    const approvedReal = repository.addUser({
      name: "Synthetic Approved Real",
      role: "operator",
      status: "active",
    });
    repository.addOperatorProfile({
      userId: approvedReal,
      departmentId: primary,
      specialtyDepartmentIds: [additional],
      directoryRecordType: "real",
      directoryReviewStatus: "approved",
      directoryApprovalExpiresAt: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000),
      clinicIds: [clinic],
      verificationStatus: "verified",
      professionalTitle: "Consultant",
    });

    const expiredReal = repository.addUser({
      name: "Synthetic Expired Real",
      role: "operator",
      status: "active",
    });
    repository.addOperatorProfile({
      userId: expiredReal,
      departmentId: primary,
      directoryRecordType: "real",
      directoryReviewStatus: "approved",
      directoryApprovalExpiresAt: new Date(Date.now() - 1),
      verificationStatus: "verified",
    });

    const list = expectListSuccess(await get("/api/v1/operators?limit=50"));
    expect(idsOf(list)).toEqual([approvedReal]);
    const item = list.data.items[0] as unknown as OperatorDto;
    expect(item.directoryRecordType).toBe("real");
    expect(item.professionalTitle).toBe("Consultant");
    expect(item.specialties.map((department) => department.id)).toEqual([
      additional,
      primary,
    ]);

    const filteredByAdditional = expectListSuccess(
      await get(`/api/v1/operators?departmentId=${additional}`),
    );
    expect(idsOf(filteredByAdditional)).toEqual([approvedReal]);
    expectError(
      await get(`/api/v1/operators/${pendingReal}`),
      404,
      "RESOURCE_NOT_FOUND",
    );
  });

  it("keeps hidden records indistinguishable on list and detail", async () => {
    const ids = seedBase();
    const list = expectListSuccess(await get("/api/v1/operators?limit=50"));
    for (const hiddenId of [
      ids.opPending,
      ids.opRejected,
      ids.opSuspended,
      ids.opPatientRole,
      ids.opNoProfile,
    ]) {
      expect(idsOf(list)).not.toContain(hiddenId);
    }
    expect(list.data.pagination.totalItems).toBe(4);

    const missingId = new Types.ObjectId().toHexString();
    const missing = await get(`/api/v1/operators/${missingId}`);
    const missingBody = expectError(missing, 404, "RESOURCE_NOT_FOUND");

    for (const hiddenId of [
      ids.opPending,
      ids.opRejected,
      ids.opSuspended,
      ids.opPatientRole,
      ids.opNoProfile,
    ]) {
      const hidden = await get(`/api/v1/operators/${hiddenId}`);
      const hiddenBody = expectError(hidden, 404, "RESOURCE_NOT_FOUND");
      expect(hiddenBody).toEqual(missingBody);
      expect(hidden.text).toBe(missing.text);
    }
  });

  it("returns operator details with stable user id, verified clinics, and slot fee range", async () => {
    const ids = seedBase();
    const alpha = await getOperatorDetail(ids.opAlpha);

    expect(Object.keys(alpha).sort()).toEqual(
      [
        "id",
        "name",
        "avatarUrl",
        "bio",
        "qualifications",
        "experienceYears",
        "department",
        "specialties",
        "directoryRecordType",
        "clinics",
        "availableFeeRange",
      ].sort(),
    );
    expect(alpha.id).toBe(ids.opAlpha);
    expect(alpha.clinics).toEqual([
      {
        id: ids.clinicAlpha,
        name: "Alpha Heart Clinic",
        slug: "alpha-heart-clinic",
        city: "Dhaka",
        address: "12 Heart Road",
      },
    ]);
    expect(alpha.availableFeeRange).toEqual({
      minPoisha: 150000,
      maxPoisha: 200000,
    });

    const delta = await getOperatorDetail(ids.opDelta);
    expect(delta.availableFeeRange).toBeNull();

    const invalid = await get("/api/v1/operators/not-an-object-id");
    const invalidBody = expectError(invalid, 400, "VALIDATION_ERROR");
    expect(invalid.text).not.toContain("not-an-object-id");
    expect(invalidBody.error.details?.[0]?.path).toBe("(root)");

    const invalidHex = await get(`/api/v1/operators/${"z".repeat(24)}`);
    expectError(invalidHex, 400, "VALIDATION_ERROR");

    const notFound = await get(
      `/api/v1/operators/${new Types.ObjectId().toHexString()}`,
    );
    expectError(notFound, 404, "RESOURCE_NOT_FOUND");
  });

  it("filters by department, available-slot fee range, and verified clinic city", async () => {
    const ids = seedBase();

    const cardiology = expectListSuccess(
      await get(`/api/v1/operators?departmentId=${ids.deptCardiology}`),
    );
    expect(idsOf(cardiology)).toEqual([ids.opAlpha, ids.opDelta]);

    const minFee = expectListSuccess(
      await get("/api/v1/operators?minFee=100000"),
    );
    expect(idsOf(minFee)).toEqual([ids.opAlpha, ids.opBeta, ids.opGamma]);

    const maxFee = expectListSuccess(
      await get("/api/v1/operators?maxFee=100000"),
    );
    expect(idsOf(maxFee)).toEqual([ids.opBeta]);

    const combined = expectListSuccess(
      await get("/api/v1/operators?minFee=100000&maxFee=150000"),
    );
    expect(idsOf(combined)).toEqual([ids.opAlpha, ids.opBeta]);

    const exact = expectListSuccess(
      await get("/api/v1/operators?minFee=150000&maxFee=150000"),
    );
    expect(idsOf(exact)).toEqual([ids.opAlpha]);

    const gap = expectListSuccess(
      await get("/api/v1/operators?minFee=120000&maxFee=140000"),
    );
    expect(idsOf(gap)).toEqual([]);
    expect(gap.data.pagination).toMatchObject({
      totalItems: 0,
      totalPages: 0,
      hasNextPage: false,
    });

    const tooLow = expectListSuccess(
      await get("/api/v1/operators?maxFee=80000"),
    );
    expect(idsOf(tooLow)).toEqual([]);

    const dhaka = expectListSuccess(await get("/api/v1/operators?city=dhaka"));
    expect(idsOf(dhaka)).toEqual([ids.opAlpha, ids.opGamma, ids.opDelta]);

    const chattogram = expectListSuccess(
      await get("/api/v1/operators?city=CHATTOGRAM"),
    );
    expect(idsOf(chattogram)).toEqual([ids.opBeta]);

    const pendingOnlyClinicOperator = repository.addUser({
      name: "Dr. Zeta Pending Clinic",
      role: "operator",
      status: "active",
    });
    repository.addOperatorProfile({
      userId: pendingOnlyClinicOperator,
      departmentId: ids.deptDermatology,
      clinicIds: [ids.clinicPending],
      verificationStatus: "verified",
      experienceYears: 3,
    });
    repository.addSlot({
      operatorId: pendingOnlyClinicOperator,
      feePoisha: 80000,
      status: "available",
    });

    const dhakaAfter = expectListSuccess(
      await get("/api/v1/operators?city=Dhaka"),
    );
    expect(idsOf(dhakaAfter)).toEqual([
      ids.opAlpha,
      ids.opGamma,
      ids.opDelta,
    ]);
    expect(idsOf(dhakaAfter)).not.toContain(pendingOnlyClinicOperator);

    const zetaSearch = expectListSuccess(
      await get("/api/v1/operators?q=Zeta"),
    );
    expect(idsOf(zetaSearch)).toEqual([pendingOnlyClinicOperator]);

    const cityWithFee = expectListSuccess(
      await get(
        `/api/v1/operators?city=Dhaka&departmentId=${ids.deptDermatology}&minFee=70000&maxFee=90000`,
      ),
    );
    expect(idsOf(cityWithFee)).toEqual([]);
  });

  it("filters operators and clinics by structured Bangladesh division and district", async () => {
    const deptStructured = repository.addDepartment({
      name: "Structured Location",
      slug: "structured-location",
    });
    const dhakaClinic = repository.addClinic({
      name: "Dhaka Structured Chamber",
      slug: "dhaka-structured-chamber",
      city: "Dhaka",
      division: "dhaka",
      district: "dhaka",
      departmentIds: [deptStructured],
      verificationStatus: "verified",
    });
    const khulnaClinic = repository.addClinic({
      name: "Khulna Structured Chamber",
      slug: "khulna-structured-chamber",
      city: "Khulna",
      division: "khulna",
      district: "khulna",
      departmentIds: [deptStructured],
      verificationStatus: "verified",
    });
    const dhakaClinicSecond = repository.addClinic({
      name: "Dhaka Structured Chamber Two",
      slug: "dhaka-structured-chamber-two",
      city: "Dhaka",
      division: "dhaka",
      district: "dhaka",
      departmentIds: [deptStructured],
      verificationStatus: "verified",
    });
    const dhakaOperator = repository.addUser({
      name: "Dr. Structured Dhaka",
      role: "operator",
    });
    repository.addOperatorProfile({
      userId: dhakaOperator,
      departmentId: deptStructured,
      // Two matching clinics must still produce one doctor row.
      clinicIds: [dhakaClinic, dhakaClinicSecond],
      verificationStatus: "verified",
    });
    const suspendedOperator = repository.addUser({
      name: "Dr. Structured Suspended",
      role: "operator",
      status: "suspended",
    });
    repository.addOperatorProfile({
      userId: suspendedOperator,
      departmentId: deptStructured,
      clinicIds: [dhakaClinic],
      verificationStatus: "verified",
    });
    const unverifiedOperator = repository.addUser({
      name: "Dr. Structured Unverified",
      role: "operator",
    });
    repository.addOperatorProfile({
      userId: unverifiedOperator,
      departmentId: deptStructured,
      clinicIds: [dhakaClinic],
      verificationStatus: "pending",
    });
    const khulnaOperator = repository.addUser({
      name: "Dr. Structured Khulna",
      role: "operator",
    });
    repository.addOperatorProfile({
      userId: khulnaOperator,
      departmentId: deptStructured,
      clinicIds: [khulnaClinic],
      verificationStatus: "verified",
    });

    const dhaka = expectListSuccess(
      await get("/api/v1/operators?division=dhaka&district=dhaka"),
    );
    // One row for a doctor with two matching clinics; suspended and unverified
    // doctors are never exposed by location filtering.
    expect(idsOf(dhaka)).toEqual([dhakaOperator]);

    const khulna = expectListSuccess(
      await get("/api/v1/operators?division=khulna"),
    );
    expect(idsOf(khulna)).toEqual([khulnaOperator]);

    const districtOnly = expectListSuccess(
      await get("/api/v1/operators?district=khulna"),
    );
    expect(idsOf(districtOnly)).toEqual([khulnaOperator]);

    const clinics = expectListSuccess(
      await get("/api/v1/clinics?division=khulna&district=khulna"),
    );
    expect(idsOf(clinics)).toEqual([khulnaClinic]);

    expectError(
      await get("/api/v1/operators?division=dhaka&district=khulna"),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await get("/api/v1/operators?division=atlantis"),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await get("/api/v1/clinics?district=atlantis"),
      400,
      "VALIDATION_ERROR",
    );
  });

  it("ignores past available slots in fee ranges and fee filters", async () => {
    const ids = seedBase();
    repository.addSlot({
      operatorId: ids.opAlpha,
      feePoisha: 999_999,
      startsAt: new Date("2020-01-01T00:00:00.000Z"),
      status: "available",
    });

    const list = expectListSuccess(
      await get("/api/v1/operators?limit=50"),
    );
    const alpha = list.data.items.find(
      (item) => item.id === ids.opAlpha,
    ) as unknown as { availableFeeRange: unknown };
    expect(alpha.availableFeeRange).toEqual({
      minPoisha: 150000,
      maxPoisha: 200000,
    });

    const filtered = expectListSuccess(
      await get("/api/v1/operators?minFee=999999&limit=50"),
    );
    expect(idsOf(filtered)).not.toContain(ids.opAlpha);
    expect(idsOf(filtered)).toEqual([]);
  });

  it("narrows compound department, city, minFee, and maxFee filters with AND semantics", async () => {
    const cardiology = repository.addDepartment({
      name: "Cardiology",
      slug: "cardiology",
    });
    const dermatology = repository.addDepartment({
      name: "Dermatology",
      slug: "dermatology",
    });
    const dhakaClinic = repository.addClinic({
      name: "Dhaka Clinic",
      slug: "dhaka-clinic",
      city: "Dhaka",
      departmentIds: [cardiology],
    });
    const chattogramClinic = repository.addClinic({
      name: "Chattogram Clinic",
      slug: "chattogram-clinic",
      city: "Chattogram",
      departmentIds: [cardiology],
    });

    const addDoctor = (
      name: string,
      departmentId: string,
      clinicId: string,
      slots: Array<{
        feePoisha: number;
        status?: "available" | "held" | "booked" | "cancelled";
      }>,
    ): string => {
      const id = repository.addUser({
        name,
        role: "operator",
        status: "active",
      });
      repository.addOperatorProfile({
        userId: id,
        departmentId,
        clinicIds: [clinicId],
        verificationStatus: "verified",
      });
      for (const slot of slots) {
        repository.addSlot({ operatorId: id, ...slot });
      }
      return id;
    };

    const opA = addDoctor("Dr. A Compound", cardiology, dhakaClinic, [
      { feePoisha: 100000, status: "available" },
    ]);
    const opB = addDoctor("Dr. B Compound", cardiology, dhakaClinic, [
      { feePoisha: 95000, status: "available" },
    ]);
    const opC = addDoctor("Dr. C Wrong City", cardiology, chattogramClinic, [
      { feePoisha: 100000, status: "available" },
    ]);
    const opD = addDoctor("Dr. D Wrong Dept", dermatology, dhakaClinic, [
      { feePoisha: 100000, status: "available" },
    ]);
    const opE = addDoctor(
      "Dr. E Wrong Dept City",
      dermatology,
      chattogramClinic,
      [{ feePoisha: 95000, status: "available" }],
    );
    const opF = addDoctor("Dr. F Fee Too High", cardiology, dhakaClinic, [
      { feePoisha: 200000, status: "available" },
    ]);
    const opG = addDoctor(
      "Dr. G Fee Unavailable",
      cardiology,
      dhakaClinic,
      [{ feePoisha: 100000, status: "held" }],
    );
    const opH = addDoctor("Dr. H Fee Too Low", cardiology, dhakaClinic, [
      { feePoisha: 50000, status: "available" },
    ]);

    const deptOnly = expectListSuccess(
      await get(`/api/v1/operators?departmentId=${cardiology}`),
    );
    expect(idsOf(deptOnly)).toEqual([
      opA,
      opB,
      opC,
      opF,
      opG,
      opH,
    ]);
    expect(deptOnly.data.pagination.totalItems).toBe(6);

    const cityOnly = expectListSuccess(
      await get("/api/v1/operators?city=Dhaka"),
    );
    expect(idsOf(cityOnly)).toEqual([opA, opB, opD, opF, opG, opH]);
    expect(cityOnly.data.pagination.totalItems).toBe(6);

    const feeOnly = expectListSuccess(
      await get("/api/v1/operators?minFee=90000&maxFee=110000"),
    );
    expect(idsOf(feeOnly)).toEqual([opA, opB, opC, opD, opE]);
    expect(feeOnly.data.pagination.totalItems).toBe(5);

    const combined = expectListSuccess(
      await get(
        `/api/v1/operators?departmentId=${cardiology}&city=Dhaka&minFee=90000&maxFee=110000`,
      ),
    );
    expect(idsOf(combined)).toEqual([opA, opB]);
    expect(combined.data.pagination).toEqual({
      page: 1,
      limit: 10,
      totalItems: 2,
      totalPages: 1,
      hasNextPage: false,
      hasPreviousPage: false,
    });
  });

  it("does not duplicate operators or inflate totals for multiple or duplicate matching available slots", async () => {
    const cardiology = repository.addDepartment({
      name: "Cardiology",
      slug: "cardiology",
    });
    const clinic = repository.addClinic({
      name: "Alpha Clinic",
      slug: "alpha-clinic",
      city: "Dhaka",
      departmentIds: [cardiology],
    });

    const addDoctorWithSlots = (
      name: string,
      slots: Array<{
        feePoisha: number;
        status?: "available" | "held" | "booked" | "cancelled";
      }>,
    ): string => {
      const id = repository.addUser({
        name,
        role: "operator",
        status: "active",
      });
      repository.addOperatorProfile({
        userId: id,
        departmentId: cardiology,
        clinicIds: [clinic],
        verificationStatus: "verified",
      });
      for (const slot of slots) {
        repository.addSlot({ operatorId: id, ...slot });
      }
      return id;
    };

    const opMulti = addDoctorWithSlots("Dr. Multi Slot", [
      { feePoisha: 100000, status: "available" },
      { feePoisha: 100000, status: "available" },
      { feePoisha: 200000, status: "available" },
      { feePoisha: 50000, status: "booked" },
      { feePoisha: 30000, status: "held" },
      { feePoisha: 10000, status: "cancelled" },
    ]);
    const opSecond = addDoctorWithSlots("Dr. Second Slot", [
      { feePoisha: 100000, status: "available" },
    ]);
    const opUnavailableOnly = addDoctorWithSlots("Dr. Unavailable Only", [
      { feePoisha: 100000, status: "held" },
      { feePoisha: 9000000, status: "held" },
      { feePoisha: 8000000, status: "booked" },
      { feePoisha: 7000000, status: "cancelled" },
    ]);

    const filtered = expectListSuccess(
      await get("/api/v1/operators?minFee=100000&maxFee=100000"),
    );
    expect(idsOf(filtered)).toEqual([opMulti, opSecond]);
    expect(idsOf(filtered)).not.toContain(opUnavailableOnly);
    expect(filtered.data.pagination).toEqual({
      page: 1,
      limit: 10,
      totalItems: 2,
      totalPages: 1,
      hasNextPage: false,
      hasPreviousPage: false,
    });

    const page1 = expectListSuccess(
      await get("/api/v1/operators?minFee=100000&maxFee=100000&page=1&limit=1"),
    );
    const page2 = expectListSuccess(
      await get("/api/v1/operators?minFee=100000&maxFee=100000&page=2&limit=1"),
    );
    expect(idsOf(page1)).toEqual([opMulti]);
    expect(idsOf(page2)).toEqual([opSecond]);
    expect(page1.data.pagination).toEqual({
      page: 1,
      limit: 1,
      totalItems: 2,
      totalPages: 2,
      hasNextPage: true,
      hasPreviousPage: false,
    });
    expect(page2.data.pagination).toEqual({
      page: 2,
      limit: 1,
      totalItems: 2,
      totalPages: 2,
      hasNextPage: false,
      hasPreviousPage: true,
    });

    const highBound = expectListSuccess(
      await get("/api/v1/operators?minFee=5000000"),
    );
    expect(highBound.data.items).toEqual([]);
    expect(highBound.data.pagination.totalItems).toBe(0);

    const unavailableDetail = await getOperatorDetail(opUnavailableOnly);
    expect(unavailableDetail.availableFeeRange).toBeNull();
  });

  it("keeps availableFeeRange as the full available-slot range independent of fee filters", async () => {
    const cardiology = repository.addDepartment({
      name: "Cardiology",
      slug: "cardiology",
    });
    const clinic = repository.addClinic({
      name: "Alpha Clinic",
      slug: "alpha-clinic",
      city: "Dhaka",
      departmentIds: [cardiology],
    });
    const addDoctorWithSlots = (
      name: string,
      slots: Array<{
        feePoisha: number;
        status?: "available" | "held" | "booked" | "cancelled";
      }>,
    ): string => {
      const id = repository.addUser({
        name,
        role: "operator",
        status: "active",
      });
      repository.addOperatorProfile({
        userId: id,
        departmentId: cardiology,
        clinicIds: [clinic],
        verificationStatus: "verified",
      });
      for (const slot of slots) {
        repository.addSlot({ operatorId: id, ...slot });
      }
      return id;
    };

    const opMulti = addDoctorWithSlots("Dr. Multi Slot", [
      { feePoisha: 100000, status: "available" },
      { feePoisha: 200000, status: "available" },
      { feePoisha: 50000, status: "booked" },
      { feePoisha: 30000, status: "held" },
      { feePoisha: 10000, status: "cancelled" },
    ]);
    const opOther = addDoctorWithSlots("Dr. Other Slot", [
      { feePoisha: 100000, status: "available" },
    ]);

    const lowerBound = expectListSuccess(
      await get("/api/v1/operators?minFee=150000&maxFee=250000"),
    );
    expect(idsOf(lowerBound)).toEqual([opMulti]);
    expect(
      (lowerBound.data.items[0] as unknown as OperatorDto).availableFeeRange,
    ).toEqual({ minPoisha: 100000, maxPoisha: 200000 });
    expect(lowerBound.data.pagination.totalItems).toBe(1);

    const maxOnly = expectListSuccess(
      await get("/api/v1/operators?maxFee=100000"),
    );
    expect(idsOf(maxOnly)).toEqual([opMulti, opOther]);
    expect(
      (maxOnly.data.items[0] as unknown as OperatorDto).availableFeeRange,
    ).toEqual({ minPoisha: 100000, maxPoisha: 200000 });

    const exactHigh = expectListSuccess(
      await get("/api/v1/operators?minFee=200000&maxFee=200000"),
    );
    expect(idsOf(exactHigh)).toEqual([opMulti]);
    expect(
      (exactHigh.data.items[0] as unknown as OperatorDto).availableFeeRange,
    ).toEqual({ minPoisha: 100000, maxPoisha: 200000 });

    const detail = await getOperatorDetail(opMulti);
    expect(detail.availableFeeRange).toEqual({
      minPoisha: 100000,
      maxPoisha: 200000,
    });
  });

  it("searches only approved public operator name and bio fields", async () => {
    seedBase();

    expect(
      idsOf(
        expectListSuccess(await get("/api/v1/operators?q=HEART")),
      ),
    ).toHaveLength(1);
    expect(
      namesOf(expectListSuccess(await get("/api/v1/operators?q=HEART"))),
    ).toEqual(["Dr. Ayesha Rahman"]);

    expect(
      namesOf(expectListSuccess(await get("/api/v1/operators?q=neurologist"))),
    ).toEqual(["Dr. Camila Chowdhury"]);
    expect(
      namesOf(expectListSuccess(await get("/api/v1/operators?q=ayesha"))),
    ).toEqual(["Dr. Ayesha Rahman"]);

    for (const privateSearch of [
      "ayesha.private@example.test",
      "LIC-ALPHA-SENTINEL",
      "SENTINEL",
      "verified",
      "pending",
      "drawing",
    ]) {
      const result = expectListSuccess(
        await get(`/api/v1/operators?q=${encodeURIComponent(privateSearch)}`),
      );
      expect(result.data.items).toEqual([]);
      expect(result.data.pagination).toMatchObject({
        totalItems: 0,
        totalPages: 0,
        hasNextPage: false,
        hasPreviousPage: false,
      });
    }

    for (const literalSearch of [".*", "(", "^Dr", "[a-z]+"]) {
      const result = expectListSuccess(
        await get(`/api/v1/operators?q=${encodeURIComponent(literalSearch)}`),
      );
      expect(result.data.items).toEqual([]);
    }
  });

  it("supports allowlisted sorting with deterministic _id tie-breaking", async () => {
    const ids = seedBase();

    const nameDesc = expectListSuccess(
      await get("/api/v1/operators?sort=name&order=desc"),
    );
    expect(idsOf(nameDesc)).toEqual([
      ids.opDelta,
      ids.opGamma,
      ids.opBeta,
      ids.opAlpha,
    ]);

    const expDesc = expectListSuccess(
      await get("/api/v1/operators?sort=experienceYears&order=desc"),
    );
    expect(idsOf(expDesc)).toEqual([
      ids.opGamma,
      ids.opAlpha,
      ids.opBeta,
      ids.opDelta,
    ]);

    const expAsc = expectListSuccess(
      await get("/api/v1/operators?sort=experienceYears&order=asc"),
    );
    expect(idsOf(expAsc)).toEqual([
      ids.opDelta,
      ids.opBeta,
      ids.opAlpha,
      ids.opGamma,
    ]);

    const createdDesc = expectListSuccess(
      await get("/api/v1/operators?sort=createdAt&order=desc"),
    );
    expect(idsOf(createdDesc)).toEqual([
      ids.opDelta,
      ids.opGamma,
      ids.opBeta,
      ids.opAlpha,
    ]);

    const tieA = repository.addUser({
      name: "Dr. Same Name",
      role: "operator",
      status: "active",
    });
    const tieB = repository.addUser({
      name: "Dr. Same Name",
      role: "operator",
      status: "active",
    });
    for (const id of [tieA, tieB]) {
      repository.addOperatorProfile({
        userId: id,
        departmentId: ids.deptCardiology,
        clinicIds: [ids.clinicAlpha],
        verificationStatus: "verified",
      });
    }
    const expectedAsc = [tieA, tieB].sort();
    const expectedDesc = [...expectedAsc].reverse();

    const firstAsc = expectListSuccess(
      await get("/api/v1/operators?q=Same&page=1&limit=1"),
    );
    const secondAsc = expectListSuccess(
      await get("/api/v1/operators?q=Same&page=2&limit=1"),
    );
    expect(idsOf(firstAsc)).toEqual([expectedAsc[0]]);
    expect(idsOf(secondAsc)).toEqual([expectedAsc[1]]);
    expect(firstAsc.data.pagination).toEqual({
      page: 1,
      limit: 1,
      totalItems: 2,
      totalPages: 2,
      hasNextPage: true,
      hasPreviousPage: false,
    });
    expect(secondAsc.data.pagination).toEqual({
      page: 2,
      limit: 1,
      totalItems: 2,
      totalPages: 2,
      hasNextPage: false,
      hasPreviousPage: true,
    });

    const firstDesc = expectListSuccess(
      await get("/api/v1/operators?q=Same&order=desc&page=1&limit=1"),
    );
    const secondDesc = expectListSuccess(
      await get("/api/v1/operators?q=Same&order=desc&page=2&limit=1"),
    );
    expect(idsOf(firstDesc)).toEqual([expectedDesc[0]]);
    expect(idsOf(secondDesc)).toEqual([expectedDesc[1]]);

    expectError(
      await get("/api/v1/operators?sort=email"),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await get("/api/v1/operators?order=sideways"),
      400,
      "VALIDATION_ERROR",
    );
  });

  it("paginates stably with accurate totals and handles empty pages", async () => {
    const ids = seedBase();
    const page1 = expectListSuccess(
      await get("/api/v1/operators?page=1&limit=2"),
    );
    const page2 = expectListSuccess(
      await get("/api/v1/operators?page=2&limit=2"),
    );
    const page3 = expectListSuccess(
      await get("/api/v1/operators?page=3&limit=2"),
    );

    expect(idsOf(page1)).toEqual([ids.opAlpha, ids.opBeta]);
    expect(idsOf(page2)).toEqual([ids.opGamma, ids.opDelta]);
    expect(idsOf(page3)).toEqual([]);
    expect(page1.data.pagination).toEqual({
      page: 1,
      limit: 2,
      totalItems: 4,
      totalPages: 2,
      hasNextPage: true,
      hasPreviousPage: false,
    });
    expect(page2.data.pagination).toEqual({
      page: 2,
      limit: 2,
      totalItems: 4,
      totalPages: 2,
      hasNextPage: false,
      hasPreviousPage: true,
    });
    expect(page3.data.pagination).toEqual({
      page: 3,
      limit: 2,
      totalItems: 4,
      totalPages: 2,
      hasNextPage: false,
      hasPreviousPage: true,
    });

    const empty = expectListSuccess(
      await get("/api/v1/operators?q=no-match-anywhere"),
    );
    expect(empty.data.items).toEqual([]);
    expect(empty.data.pagination).toEqual({
      page: 1,
      limit: 10,
      totalItems: 0,
      totalPages: 0,
      hasNextPage: false,
      hasPreviousPage: false,
    });

    expectError(
      await get("/api/v1/operators?page=0"),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await get("/api/v1/operators?limit=51"),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await get("/api/v1/operators?limit=0"),
      400,
      "VALIDATION_ERROR",
    );
  });

  it("rejects malformed and injection-style operator queries without echoing input", async () => {
    seedBase();
    const longQuery = "a".repeat(101);
    const paths = [
      "/api/v1/operators?departmentId=not-an-id",
      "/api/v1/operators?departmentId[$ne]=null",
      "/api/v1/operators?q[$regex]=.*",
      "/api/v1/operators?q=",
      "/api/v1/operators?q=%20%20",
      `/api/v1/operators?q=${longQuery}`,
      "/api/v1/operators?minFee=-1",
      "/api/v1/operators?minFee=10.5",
      "/api/v1/operators?minFee=abc",
      "/api/v1/operators?minFee=",
      "/api/v1/operators?minFee=200000&maxFee=100000",
      "/api/v1/operators?minFee=999999999999999999999",
      "/api/v1/operators?page=0",
      "/api/v1/operators?page=999999999999999999999",
      "/api/v1/operators?page=9007199254740991&limit=50",
      "/api/v1/operators?limit=51",
      "/api/v1/operators?sort=email",
      "/api/v1/operators?sort=SENTINEL_INJECTION",
      "/api/v1/operators?order=descending",
      "/api/v1/operators?sort[$where]=SENTINEL_INJECTION",
      "/api/v1/operators?%24where=SENTINEL_INJECTION",
      "/api/v1/operators?page=1&page=2",
      "/api/v1/operators?q=a&q=b",
      "/api/v1/operators?extra=SENTINEL_INJECTION",
    ];

    for (const path of paths) {
      const result = await get(path);
      const body = expectError(result, 400, "VALIDATION_ERROR");
      expect(body.error.details?.length).toBeGreaterThan(0);
      expect(result.text).not.toContain("SENTINEL_INJECTION");
    }
  });
});

describe("GET /api/v1/clinics", () => {
  it("lists and views only verified clinics through allowlisted public DTOs", async () => {
    const ids = seedBase();
    const list = expectListSuccess(await get("/api/v1/clinics"));

    expect(namesOf(list)).toEqual([
      "Alpha Heart Clinic",
      "Beta Skin Center",
      "Gamma Neuro Hospital",
    ]);
    expect(list.data.pagination).toEqual({
      page: 1,
      limit: 10,
      totalItems: 3,
      totalPages: 1,
      hasNextPage: false,
      hasPreviousPage: false,
    });
    expect(JSON.stringify(list)).not.toContain("Hidden Pending Clinic");
    expect(JSON.stringify(list)).not.toContain("Hidden Rejected Clinic");

    const alpha = list.data.items[0] as unknown as ClinicDto;
    expect(Object.keys(alpha).sort()).toEqual(
      [
        "id",
        "name",
        "slug",
        "description",
        "address",
        "city",
        "location",
        "imageUrl",
        "departments",
        "amenities",
      ].sort(),
    );
    expect(alpha.location).toEqual({
      type: "Point",
      coordinates: [90.4125, 23.8103],
    });
    expect(alpha.departments).toEqual([
      { id: ids.deptCardiology, name: "Cardiology", slug: "cardiology", icon: "heart" },
      { id: ids.deptNeurology, name: "Neurology", slug: "neurology", icon: "brain" },
    ]);
    expect(alpha.amenities).toEqual(["Parking", "Pharmacy"]);

    const byId = await getClinicDetail(ids.clinicAlpha);
    const bySlug = await getClinicDetail("alpha-heart-clinic");
    expect(byId).toEqual(alpha);
    expect(bySlug).toEqual(alpha);

    const missing = await get(
      `/api/v1/clinics/${new Types.ObjectId().toHexString()}`,
    );
    const missingBody = expectError(missing, 404, "RESOURCE_NOT_FOUND");

    for (const hidden of [
      await get(`/api/v1/clinics/${ids.clinicPending}`),
      await get("/api/v1/clinics/hidden-pending-clinic"),
      await get(`/api/v1/clinics/${ids.clinicRejected}`),
      await get("/api/v1/clinics/hidden-rejected-clinic"),
    ]) {
      const hiddenBody = expectError(hidden, 404, "RESOURCE_NOT_FOUND");
      expect(hiddenBody).toEqual(missingBody);
      expect(hidden.text).toBe(missing.text);
    }

    const invalidIdentifier = await get("/api/v1/clinics/bad_slug!");
    expectError(invalidIdentifier, 400, "VALIDATION_ERROR");
    const missingSlug = await get("/api/v1/clinics/missing-clinic");
    expectError(missingSlug, 404, "RESOURCE_NOT_FOUND");
  });

  it("filters clinics by department, city, public search fields, and combinations", async () => {
    const ids = seedBase();

    const neurology = expectListSuccess(
      await get(`/api/v1/clinics?departmentId=${ids.deptNeurology}`),
    );
    expect(idsOf(neurology)).toEqual([ids.clinicAlpha, ids.clinicGamma]);

    const cardiology = expectListSuccess(
      await get(`/api/v1/clinics?departmentId=${ids.deptCardiology}`),
    );
    expect(idsOf(cardiology)).toEqual([ids.clinicAlpha]);

    const dhaka = expectListSuccess(await get("/api/v1/clinics?city=dhaka"));
    expect(idsOf(dhaka)).toEqual([ids.clinicAlpha, ids.clinicGamma]);

    const chattogram = expectListSuccess(
      await get("/api/v1/clinics?city=CHATTOGRAM"),
    );
    expect(idsOf(chattogram)).toEqual([ids.clinicBeta]);

    const combined = expectListSuccess(
      await get(
        `/api/v1/clinics?city=Dhaka&departmentId=${ids.deptNeurology}`,
      ),
    );
    expect(idsOf(combined)).toEqual([ids.clinicAlpha, ids.clinicGamma]);

    const byName = expectListSuccess(await get("/api/v1/clinics?q=skin"));
    expect(idsOf(byName)).toEqual([ids.clinicBeta]);

    const byDescription = expectListSuccess(
      await get("/api/v1/clinics?q=cardiac%20diagnostics"),
    );
    expect(idsOf(byDescription)).toEqual([ids.clinicAlpha]);

    const byAddress = expectListSuccess(
      await get("/api/v1/clinics?q=heart%20road"),
    );
    expect(idsOf(byAddress)).toEqual([ids.clinicAlpha]);

    const byCitySearch = expectListSuccess(
      await get("/api/v1/clinics?q=chattogram"),
    );
    expect(idsOf(byCitySearch)).toEqual([ids.clinicBeta]);

    for (const hiddenSearch of [
      "SENTINEL",
      "private-alpha-key",
      "hidden-pending",
      "verified",
      "pending",
    ]) {
      const result = expectListSuccess(
        await get(`/api/v1/clinics?q=${encodeURIComponent(hiddenSearch)}`),
      );
      expect(result.data.items).toEqual([]);
    }

    const literalRegex = expectListSuccess(
      await get("/api/v1/clinics?q=.*"),
    );
    expect(literalRegex.data.items).toEqual([]);
  });

  it("narrows city and department filters with discriminating AND semantics", async () => {
    const cardiology = repository.addDepartment({
      name: "Cardiology",
      slug: "cardiology",
    });
    const neurology = repository.addDepartment({
      name: "Neurology",
      slug: "neurology",
    });
    const addClinic = (
      name: string,
      slug: string,
      city: string,
      departmentIds: string[],
    ): string =>
      repository.addClinic({
        name,
        slug,
        city,
        departmentIds,
        verificationStatus: "verified",
      });

    const alpha = addClinic(
      "Alpha Cross Clinic",
      "alpha-cross-clinic",
      "Dhaka",
      [cardiology, neurology],
    );
    const beta = addClinic(
      "Beta Dhaka Cardiology",
      "beta-dhaka-cardiology",
      "Dhaka",
      [cardiology],
    );
    const gamma = addClinic(
      "Gamma Dhaka Neurology",
      "gamma-dhaka-neurology",
      "Dhaka",
      [neurology],
    );
    const delta = addClinic(
      "Delta Chattogram Neurology",
      "delta-chattogram-neurology",
      "Chattogram",
      [neurology],
    );
    const epsilon = addClinic(
      "Epsilon Chattogram Cardiology",
      "epsilon-chattogram-cardiology",
      "Chattogram",
      [cardiology],
    );

    const cityOnly = expectListSuccess(
      await get("/api/v1/clinics?city=Dhaka"),
    );
    expect(idsOf(cityOnly)).toEqual([alpha, beta, gamma]);
    expect(cityOnly.data.pagination.totalItems).toBe(3);

    const deptOnly = expectListSuccess(
      await get(`/api/v1/clinics?departmentId=${neurology}`),
    );
    expect(idsOf(deptOnly)).toEqual([alpha, delta, gamma]);
    expect(deptOnly.data.pagination.totalItems).toBe(3);

    const combined = expectListSuccess(
      await get(`/api/v1/clinics?city=Dhaka&departmentId=${neurology}`),
    );
    expect(idsOf(combined)).toEqual([alpha, gamma]);
    expect(combined.data.pagination).toEqual({
      page: 1,
      limit: 10,
      totalItems: 2,
      totalPages: 1,
      hasNextPage: false,
      hasPreviousPage: false,
    });
    expect(idsOf(combined)).not.toContain(beta);
    expect(idsOf(combined)).not.toContain(delta);
    expect(idsOf(combined)).not.toContain(epsilon);
  });

  it("sorts clinics with allowlisted fields and deterministic tie-breaking", async () => {
    const ids = seedBase();

    const nameDesc = expectListSuccess(
      await get("/api/v1/clinics?sort=name&order=desc"),
    );
    expect(idsOf(nameDesc)).toEqual([
      ids.clinicGamma,
      ids.clinicBeta,
      ids.clinicAlpha,
    ]);

    const cityAsc = expectListSuccess(
      await get("/api/v1/clinics?sort=city&order=asc"),
    );
    const dhakaAsc = [ids.clinicAlpha, ids.clinicGamma].sort();
    expect(idsOf(cityAsc)).toEqual([ids.clinicBeta, ...dhakaAsc]);

    const cityDesc = expectListSuccess(
      await get("/api/v1/clinics?sort=city&order=desc"),
    );
    expect(idsOf(cityDesc)).toEqual([
      ...[ids.clinicAlpha, ids.clinicGamma].sort().reverse(),
      ids.clinicBeta,
    ]);

    const createdDesc = expectListSuccess(
      await get("/api/v1/clinics?sort=createdAt&order=desc"),
    );
    expect(idsOf(createdDesc)).toEqual([
      ids.clinicGamma,
      ids.clinicBeta,
      ids.clinicAlpha,
    ]);

    const tieA = repository.addClinic({
      name: "Tie Clinic",
      slug: "tie-clinic-a",
      city: "Dhaka",
    });
    const tieB = repository.addClinic({
      name: "Tie Clinic",
      slug: "tie-clinic-b",
      city: "Dhaka",
    });
    const expectedAsc = [tieA, tieB].sort();
    const firstAsc = expectListSuccess(
      await get("/api/v1/clinics?q=Tie%20Clinic&page=1&limit=1"),
    );
    const secondAsc = expectListSuccess(
      await get("/api/v1/clinics?q=Tie%20Clinic&page=2&limit=1"),
    );
    expect(idsOf(firstAsc)).toEqual([expectedAsc[0]]);
    expect(idsOf(secondAsc)).toEqual([expectedAsc[1]]);

    const descPage = expectListSuccess(
      await get("/api/v1/clinics?q=Tie%20Clinic&order=desc&page=1&limit=1"),
    );
    expect(idsOf(descPage)).toEqual([expectedAsc[1]]);

    expectError(
      await get("/api/v1/clinics?sort=slug"),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await get("/api/v1/clinics?order=up"),
      400,
      "VALIDATION_ERROR",
    );
  });

  it("paginates clinics, handles empty results, and validates query/identifier formats", async () => {
    const ids = seedBase();
    const page1 = expectListSuccess(
      await get("/api/v1/clinics?page=1&limit=2"),
    );
    const page2 = expectListSuccess(
      await get("/api/v1/clinics?page=2&limit=2"),
    );
    const page3 = expectListSuccess(
      await get("/api/v1/clinics?page=3&limit=2"),
    );
    expect(idsOf(page1)).toEqual([ids.clinicAlpha, ids.clinicBeta]);
    expect(idsOf(page2)).toEqual([ids.clinicGamma]);
    expect(idsOf(page3)).toEqual([]);
    expect(page1.data.pagination).toMatchObject({
      page: 1,
      limit: 2,
      totalItems: 3,
      totalPages: 2,
      hasNextPage: true,
      hasPreviousPage: false,
    });
    expect(page2.data.pagination).toMatchObject({
      page: 2,
      limit: 2,
      totalItems: 3,
      totalPages: 2,
      hasNextPage: false,
      hasPreviousPage: true,
    });
    expect(page3.data.pagination).toMatchObject({
      page: 3,
      limit: 2,
      totalItems: 3,
      totalPages: 2,
      hasNextPage: false,
      hasPreviousPage: true,
    });

    const empty = expectListSuccess(
      await get("/api/v1/clinics?q=no-match-anywhere"),
    );
    expect(empty.data.items).toEqual([]);
    expect(empty.data.pagination).toMatchObject({
      totalItems: 0,
      totalPages: 0,
    });

    for (const path of [
      "/api/v1/clinics?departmentId=not-an-id",
      "/api/v1/clinics?departmentId[$ne]=x",
      "/api/v1/clinics?city[$regex]=.*",
      "/api/v1/clinics?q[$regex]=.*",
      "/api/v1/clinics?q=",
      "/api/v1/clinics?minFee=100",
      "/api/v1/clinics?extra=SENTINEL_INJECTION",
      "/api/v1/clinics?sort=slug",
      "/api/v1/clinics?order=up",
      "/api/v1/clinics?limit=51",
      "/api/v1/clinics?page=0",
      "/api/v1/clinics?q=a&q=b",
    ]) {
      const result = await get(path);
      const body = expectError(result, 400, "VALIDATION_ERROR");
      expect(body.error.details?.length).toBeGreaterThan(0);
      expect(result.text).not.toContain("SENTINEL_INJECTION");
    }

    for (const identifier of [
      "bad_slug!",
      "UpperCase",
      "a".repeat(161),
    ]) {
      expectError(
        await get(`/api/v1/clinics/${identifier}`),
        400,
        "VALIDATION_ERROR",
      );
    }
    expectError(
      await get("/api/v1/clinics/missing-clinic"),
      404,
      "RESOURCE_NOT_FOUND",
    );
  });
});

describe("GET /api/v1/departments", () => {
  it("lists, views, and searches departments using public fields", async () => {
    const ids = seedBase();
    const list = expectListSuccess(await get("/api/v1/departments"));

    expect(namesOf(list)).toEqual([
      "Cardiology",
      "Dermatology",
      "Neurology",
    ]);
    expect(list.data.pagination).toEqual({
      page: 1,
      limit: 10,
      totalItems: 3,
      totalPages: 1,
      hasNextPage: false,
      hasPreviousPage: false,
    });

    const cardiology = list.data.items[0] as unknown as DepartmentDto;
    expect(Object.keys(cardiology).sort()).toEqual(
      ["id", "name", "slug", "description", "icon"].sort(),
    );
    expect(cardiology).toEqual({
      id: ids.deptCardiology,
      name: "Cardiology",
      slug: "cardiology",
      description: "Heart and cardiovascular care",
      icon: "heart",
    });

    const byId = await getDepartmentDetail(ids.deptCardiology);
    const bySlug = await getDepartmentDetail("cardiology");
    expect(byId).toEqual(cardiology);
    expect(bySlug).toEqual(cardiology);

    const heart = expectListSuccess(
      await get("/api/v1/departments?q=HEART"),
    );
    expect(namesOf(heart)).toEqual(["Cardiology"]);

    const neuro = expectListSuccess(
      await get("/api/v1/departments?q=neuro"),
    );
    expect(namesOf(neuro)).toEqual(["Neurology"]);

    const skin = expectListSuccess(
      await get("/api/v1/departments?q=skin"),
    );
    expect(namesOf(skin)).toEqual(["Dermatology"]);

    const iconSentinel = repository.addDepartment({
      name: "Sentinel Department",
      slug: "sentinel-department",
      description: "Public description",
      icon: "DEPARTMENT-ICON-SENTINEL",
    });
    const iconSearch = expectListSuccess(
      await get("/api/v1/departments?q=DEPARTMENT-ICON-SENTINEL"),
    );
    expect(iconSearch.data.items).toEqual([]);
    expect(idsOf(iconSearch)).not.toContain(iconSentinel);

    const empty = expectListSuccess(
      await get("/api/v1/departments?q=no-match-anywhere"),
    );
    expect(empty.data.items).toEqual([]);
    expect(empty.data.pagination).toMatchObject({
      totalItems: 0,
      totalPages: 0,
      hasNextPage: false,
      hasPreviousPage: false,
    });

    for (const literalSearch of [".*", "(", "^Card", "[a-z]+"]) {
      const result = expectListSuccess(
        await get(`/api/v1/departments?q=${encodeURIComponent(literalSearch)}`),
      );
      expect(result.data.items).toEqual([]);
    }

    expectError(
      await get("/api/v1/departments/missing-department"),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await get("/api/v1/departments/Bad_Slug!"),
      400,
      "VALIDATION_ERROR",
    );
  });

  it("sorts, paginates, and validates department queries", async () => {
    const ids = seedBase();

    const nameDesc = expectListSuccess(
      await get("/api/v1/departments?sort=name&order=desc"),
    );
    expect(namesOf(nameDesc)).toEqual([
      "Neurology",
      "Dermatology",
      "Cardiology",
    ]);

    const createdDesc = expectListSuccess(
      await get("/api/v1/departments?sort=createdAt&order=desc"),
    );
    expect(idsOf(createdDesc)).toEqual([
      ids.deptNeurology,
      ids.deptDermatology,
      ids.deptCardiology,
    ]);

    const createdAsc = expectListSuccess(
      await get("/api/v1/departments?sort=createdAt&order=asc"),
    );
    expect(idsOf(createdAsc)).toEqual([
      ids.deptCardiology,
      ids.deptDermatology,
      ids.deptNeurology,
    ]);

    const page1 = expectListSuccess(
      await get("/api/v1/departments?page=1&limit=2"),
    );
    const page2 = expectListSuccess(
      await get("/api/v1/departments?page=2&limit=2"),
    );
    const page3 = expectListSuccess(
      await get("/api/v1/departments?page=3&limit=2"),
    );
    expect(idsOf(page1)).toEqual([ids.deptCardiology, ids.deptDermatology]);
    expect(idsOf(page2)).toEqual([ids.deptNeurology]);
    expect(idsOf(page3)).toEqual([]);
    expect(page1.data.pagination).toMatchObject({
      page: 1,
      limit: 2,
      totalItems: 3,
      totalPages: 2,
      hasNextPage: true,
      hasPreviousPage: false,
    });
    expect(page2.data.pagination).toMatchObject({
      page: 2,
      limit: 2,
      totalItems: 3,
      totalPages: 2,
      hasNextPage: false,
      hasPreviousPage: true,
    });
    expect(page3.data.pagination).toMatchObject({
      page: 3,
      limit: 2,
      totalItems: 3,
      totalPages: 2,
      hasNextPage: false,
      hasPreviousPage: true,
    });

    const sameCreatedAt = new Date("2026-02-01T00:00:00.000Z");
    const tieA = repository.addDepartment({
      name: "Tie Alpha",
      slug: "tie-alpha",
      createdAt: sameCreatedAt,
    });
    const tieB = repository.addDepartment({
      name: "Tie Beta",
      slug: "tie-beta",
      createdAt: sameCreatedAt,
    });
    const expectedAsc = [tieA, tieB].sort();
    const firstAsc = expectListSuccess(
      await get("/api/v1/departments?q=Tie&sort=createdAt&page=1&limit=1"),
    );
    const secondAsc = expectListSuccess(
      await get("/api/v1/departments?q=Tie&sort=createdAt&page=2&limit=1"),
    );
    expect(idsOf(firstAsc)).toEqual([expectedAsc[0]]);
    expect(idsOf(secondAsc)).toEqual([expectedAsc[1]]);

    const descPage = expectListSuccess(
      await get(
        "/api/v1/departments?q=Tie&sort=createdAt&order=desc&page=1&limit=1",
      ),
    );
    expect(idsOf(descPage)).toEqual([expectedAsc[1]]);

    for (const path of [
      "/api/v1/departments?q[$regex]=.*",
      "/api/v1/departments?city=Dhaka",
      "/api/v1/departments?sort=slug",
      "/api/v1/departments?order=up",
      "/api/v1/departments?limit=51",
      "/api/v1/departments?page=0",
      "/api/v1/departments?q=",
      "/api/v1/departments?minFee=1",
      `/api/v1/departments?departmentId=${ids.deptCardiology}`,
      "/api/v1/departments?q=a&q=b",
      "/api/v1/departments?page=1&page=2",
      "/api/v1/departments?extra=SENTINEL_INJECTION",
    ]) {
      const result = await get(path);
      const body = expectError(result, 400, "VALIDATION_ERROR");
      expect(body.error.details?.length).toBeGreaterThan(0);
      expect(result.text).not.toContain("SENTINEL_INJECTION");
    }
  });
});

describe("malformed percent-encoded detail identifiers", () => {
  it("returns generic 400 responses without echoing malformed path input", async () => {
    const malformed = "%E0%A4%A";
    for (const path of [
      `/api/v1/operators/${malformed}`,
      `/api/v1/clinics/${malformed}`,
      `/api/v1/departments/${malformed}`,
    ]) {
      const result = await get(path);
      const body = expectError(result, 400, "VALIDATION_ERROR");
      expect(body.error.details).toBeUndefined();
      expect(result.text).not.toContain(malformed);
      expect(result.text).not.toContain("Failed to decode");
      expect(result.text).not.toMatch(/stack|URIError/i);
    }
  });
});
