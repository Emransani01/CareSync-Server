import "dotenv/config";

import mongoose, { Types } from "mongoose";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

import { connectDatabase, disconnectDatabase } from "../config/database.js";
import { resolveMongodbDbName } from "../config/mongoDbName.js";

import { User } from "../models/User.model.js";
import { OperatorProfile } from "../models/OperatorProfile.model.js";
import { Clinic } from "../models/Clinic.model.js";
import { Department } from "../models/Department.model.js";
import { AuditLog } from "../models/AuditLog.model.js";

const TARGET_DATABASE = "caresync";
const ADMIN_EMAIL = "admin@caresync.com";

const EMAIL_DOMAIN = "caresync.example";
const LICENSE_PREFIX = "SYNTHETIC-LIC";

const CLINIC_DESCRIPTION =
  "Fictional CareSync demonstration clinic. This is not a real healthcare facility.";

const DOCTOR_USER_BIO =
  "Fictional CareSync demo profile. Not a real medical professional. Not available for patient care.";

const DOCTOR_PROFILE_BIO =
  "Fictional demonstration profile only. This person is not a real doctor and must not provide medical care.";

const DEMO_QUALIFICATIONS = [
  "Synthetic demo qualification - not a real credential",
];

const DEMO_PROFESSIONAL_TITLE = "Demo Specialist - Not a verified clinician";

type DemoDoctor = {
  name: string;
  experienceYears: number;
  image: string;
};

type DemoDepartment = {
  id: string;
  name: string;
  clinic: string;
  division: string;
  district: string;
  city: string;
  coordinates: [number, number];
  doctors: DemoDoctor[];
};

type DoctorEntry = {
  department: DemoDepartment;
  doctor: DemoDoctor;
  index: number;
};

type RecordData = Record<string, unknown>;

const departments: DemoDepartment[] = [
  {
    id: "6b2abb0a2597296af0615327",
    name: "Cardiology",
    clinic: "CareSync Demo Clinic Dhaka",
    division: "dhaka",
    district: "dhaka",
    city: "Dhaka",
    coordinates: [90.4125, 23.8103],
    doctors: [
      {
        name: "Dr. Arian Rahman",
        experienceYears: 8,
        image: "https://i.ibb.co/zg86KbH/25ddcddf2105.jpg",
      },
      {
        name: "Dr. Nadia Karim",
        experienceYears: 6,
        image: "https://i.ibb.co/Q3T0sTtc/d671b3a25d1f.jpg",
      },
    ],
  },
  {
    id: "6b2abb0a2597296af0615328",
    name: "Neurology",
    clinic: "CareSync Demo Clinic Chattogram",
    division: "chattogram",
    district: "chattogram",
    city: "Chattogram",
    coordinates: [91.7832, 22.3569],
    doctors: [
      {
        name: "Dr. Samiul Hasan",
        experienceYears: 9,
        image: "https://i.ibb.co/GgbBpVy/ccd6b2099f54.jpg",
      },
      {
        name: "Dr. Farhana Islam",
        experienceYears: 5,
        image: "https://i.ibb.co/DP9L9CNv/e61016e6a902.jpg",
      },
    ],
  },
  {
    id: "6b2abb0a2597296af0615329",
    name: "Pediatrics",
    clinic: "CareSync Demo Clinic Rajshahi",
    division: "rajshahi",
    district: "rajshahi",
    city: "Rajshahi",
    coordinates: [88.6042, 24.3745],
    doctors: [
      {
        name: "Dr. Rafi Ahmed",
        experienceYears: 7,
        image: "https://i.ibb.co/HTLhT0y6/22ccf4e0f04b.jpg",
      },
      {
        name: "Dr. Tasnim Akter",
        experienceYears: 4,
        image: "https://i.ibb.co/Kj0QBBMJ/ecad4f06d2cc.jpg",
      },
    ],
  },
  {
    id: "6b2abb0a2597296af061532a",
    name: "Dermatology",
    clinic: "CareSync Demo Clinic Khulna",
    division: "khulna",
    district: "khulna",
    city: "Khulna",
    coordinates: [89.5403, 22.8456],
    doctors: [
      {
        name: "Dr. Mahin Chowdhury",
        experienceYears: 6,
        image: "https://i.ibb.co/5WDfWWBH/2becf5a81e2d.jpg",
      },
      {
        name: "Dr. Samira Noor",
        experienceYears: 5,
        image: "https://i.ibb.co/NnNZk0L1/1aa2f277429f.jpg",
      },
    ],
  },
  {
    id: "6b2abb0a2597296af061532b",
    name: "Orthopedics",
    clinic: "CareSync Demo Clinic Sylhet",
    division: "sylhet",
    district: "sylhet",
    city: "Sylhet",
    coordinates: [91.8687, 24.8949],
    doctors: [
      {
        name: "Dr. Zayan Hossain",
        experienceYears: 10,
        image: "https://i.ibb.co/KcMT6rkk/d56c82d22e25.jpg",
      },
      {
        name: "Dr. Nabila Sultana",
        experienceYears: 7,
        image: "https://i.ibb.co/271f238Q/256f6d0099ac.jpg",
      },
    ],
  },
  {
    id: "6b2abb0b2597296af061532c",
    name: "General Medicine",
    clinic: "CareSync Demo Clinic Rangpur",
    division: "rangpur",
    district: "rangpur",
    city: "Rangpur",
    coordinates: [89.2752, 25.7439],
    doctors: [
      {
        name: "Dr. Imran Kabir",
        experienceYears: 8,
        image: "https://i.ibb.co/DfQYxbXH/33be53b20f68.jpg",
      },
      {
        name: "Dr. Mehnaz Jahan",
        experienceYears: 5,
        image: "https://i.ibb.co/DPVHkXvB/cc9861277928.jpg",
      },
    ],
  },
];

function getDoctorEntries(): DoctorEntry[] {
  const entries: DoctorEntry[] = [];
  let index = 0;

  for (const department of departments) {
    for (const doctor of department.doctors) {
      index += 1;
      entries.push({ department, doctor, index });
    }
  }

  return entries;
}

function getDoctorEmail(index: number): string {
  return `demo.doctor.${String(index).padStart(2, "0")}@${EMAIL_DOMAIN}`;
}

function getDoctorLicense(index: number): string {
  return `${LICENSE_PREFIX}-${String(index).padStart(2, "0")}`;
}

function sameString(value: unknown, expected: string): boolean {
  return typeof value === "string" && value === expected;
}

function sameId(value: unknown, expected: string): boolean {
  return value !== undefined && value !== null && String(value) === expected;
}

function hasId(values: unknown, expected: string): boolean {
  return (
    Array.isArray(values) && values.some((value) => sameId(value, expected))
  );
}

function isEmptyOrMissingArray(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (Array.isArray(value) && value.length === 0)
  );
}

function assertValid(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(message);
  }
}

function getDatabaseConfig() {
  const uri = process.env.MONGODB_URI;
  const dbName = resolveMongodbDbName();

  assertValid(Boolean(uri), "MONGODB_URI is missing.");

  assertValid(
    dbName === TARGET_DATABASE,
    `Database safety check failed. Expected ${TARGET_DATABASE}.`,
  );

  return {
    uri: uri as string,
    dbName,
  };
}

function printDiagnostic(
  doctorName: string,
  checks: Record<string, boolean>,
  actual: RecordData,
  expected: RecordData,
): never {
  const failedChecks = Object.entries(checks)
    .filter(([, passed]) => !passed)
    .map(([field]) => ({
      field,
      expected: expected[field],
      actual: actual[field],
    }));

  console.error(`\nPROFILE DIAGNOSTIC: ${doctorName}`);
  console.error(JSON.stringify(failedChecks, null, 2));

  throw new Error(`OperatorProfile data mismatch: ${doctorName}.`);
}

async function verifyAdmin(): Promise<void> {
  const admin = await User.findOne({
    email: ADMIN_EMAIL,
    role: "admin",
    status: "active",
  })
    .select("_id")
    .lean();

  assertValid(Boolean(admin), "Active CareSync Admin not found.");

  console.log("PASS: Active admin account.");
}

async function verifyDepartments(): Promise<void> {
  const ids = departments.map(
    (department) => new Types.ObjectId(department.id),
  );

  const found = await Department.find({
    _id: { $in: ids },
    isActive: true,
  })
    .select("_id name")
    .lean();

  assertValid(
    found.length === departments.length,
    `Expected 6 active departments; found ${found.length}.`,
  );

  for (const expected of departments) {
    const actual = found.find((item) => String(item._id) === expected.id);

    assertValid(
      Boolean(actual) && actual?.name === expected.name,
      `Department mismatch: ${expected.name}.`,
    );
  }

  console.log("PASS: All 6 active departments.");
}

async function verifyClinics(): Promise<Map<string, string>> {
  const clinicIds = new Map<string, string>();

  for (const department of departments) {
    const clinic = await Clinic.findOne({
      name: department.clinic,
    }).lean();

    assertValid(Boolean(clinic), `Clinic not found: ${department.clinic}.`);

    const location = clinic!.location as {
      coordinates?: unknown;
    };

    const coordinates = location?.coordinates;

    const coordinatesMatch =
      Array.isArray(coordinates) &&
      coordinates.length === 2 &&
      Number(coordinates[0]) === department.coordinates[0] &&
      Number(coordinates[1]) === department.coordinates[1];

    const expectedAddress = `DEMO ONLY - Not a real healthcare facility. ${department.city}, Bangladesh.`;

    const clinicChecks =
      sameString(clinic!.address, expectedAddress) &&
      sameString(clinic!.city, department.city) &&
      sameString(clinic!.division, department.division) &&
      sameString(clinic!.district, department.district) &&
      sameString(clinic!.description, CLINIC_DESCRIPTION) &&
      sameString(clinic!.verificationStatus, "pending") &&
      hasId(clinic!.departmentIds, department.id) &&
      coordinatesMatch;

    assertValid(clinicChecks, `Clinic data mismatch: ${department.clinic}.`);

    const clinicAudit = await AuditLog.findOne({
      entityType: "Clinic",
      entityId: clinic!._id,
      action: "clinic.created",
    })
      .select("_id")
      .lean();

    assertValid(
      Boolean(clinicAudit),
      `Clinic creation audit missing: ${department.clinic}.`,
    );

    clinicIds.set(department.id, String(clinic!._id));

    console.log(`PASS: ${department.clinic}`);
  }

  return clinicIds;
}

async function verifyDoctors(clinicIds: Map<string, string>): Promise<void> {
  const entries = getDoctorEntries();

  for (const entry of entries) {
    const { department, doctor, index } = entry;

    const email = getDoctorEmail(index);
    const licenseNumber = getDoctorLicense(index);
    const clinicId = clinicIds.get(department.id);

    assertValid(
      Boolean(clinicId),
      `Clinic association missing for ${doctor.name}.`,
    );

    const [user, profile] = await Promise.all([
      User.findOne({ email })
        .select(
          "+passwordHash +googleId name email role status emailVerified avatarUrl bio",
        )
        .lean(),

      OperatorProfile.findOne({ licenseNumber }).lean(),
    ]);

    assertValid(
      Boolean(user) && Boolean(profile),
      `User or OperatorProfile missing: ${email}.`,
    );

    const userRecord = user as unknown as RecordData;
    const profileRecord = profile as unknown as RecordData;

    const userChecks: Record<string, boolean> = {
      name: sameString(userRecord.name, doctor.name),
      email: sameString(userRecord.email, email),
      role: sameString(userRecord.role, "operator"),
      status: sameString(userRecord.status, "active"),
      emailVerified: userRecord.emailVerified === false,
      avatarUrl: sameString(userRecord.avatarUrl, doctor.image),
      bio: sameString(userRecord.bio, DOCTOR_USER_BIO),
      passwordHash: userRecord.passwordHash === undefined,
      googleId: userRecord.googleId === undefined,
    };

    const failedUserChecks = Object.entries(userChecks)
      .filter(([, passed]) => !passed)
      .map(([field]) => ({
        field,
        actual: userRecord[field],
      }));

    if (failedUserChecks.length > 0) {
      console.error(`\nUSER DIAGNOSTIC: ${doctor.name}`);
      console.error(JSON.stringify(failedUserChecks, null, 2));

      throw new Error(`User data mismatch: ${email}.`);
    }

    const profileChecks: Record<string, boolean> = {
      userId: sameId(profileRecord.userId, String(user!._id)),

      licenseNumber: sameString(profileRecord.licenseNumber, licenseNumber),

      professionalTitle: sameString(
        profileRecord.professionalTitle,
        DEMO_PROFESSIONAL_TITLE,
      ),

      bio: sameString(profileRecord.bio, DOCTOR_PROFILE_BIO),

      qualifications:
        Array.isArray(profileRecord.qualifications) &&
        profileRecord.qualifications.length === DEMO_QUALIFICATIONS.length &&
        profileRecord.qualifications.every(
          (value, i) => value === DEMO_QUALIFICATIONS[i],
        ),

      experienceYears:
        Number(profileRecord.experienceYears) === doctor.experienceYears,

      departmentId: sameId(profileRecord.departmentId, department.id),

      directoryRecordType: sameString(
        profileRecord.directoryRecordType,
        "demo",
      ),

      directoryReviewStatus: sameString(
        profileRecord.directoryReviewStatus,
        "not_required",
      ),

      verificationStatus: sameString(
        profileRecord.verificationStatus,
        "pending",
      ),

      clinicIds: hasId(profileRecord.clinicIds, clinicId!),

      verificationEvidenceHistory: isEmptyOrMissingArray(
        profileRecord.verificationEvidenceHistory,
      ),

      verificationDocumentIds: isEmptyOrMissingArray(
        profileRecord.verificationDocumentIds,
      ),

      bmdcRegistrationNumber:
        profileRecord.bmdcRegistrationNumber === undefined ||
        profileRecord.bmdcRegistrationNumber === null,

      bmdcConfirmationStatus: sameString(
        profileRecord.bmdcConfirmationStatus,
        "not_submitted",
      ),
    };

    const expectedValues: RecordData = {
      userId: String(user!._id),
      licenseNumber,
      professionalTitle: DEMO_PROFESSIONAL_TITLE,
      bio: DOCTOR_PROFILE_BIO,
      qualifications: DEMO_QUALIFICATIONS,
      experienceYears: doctor.experienceYears,
      departmentId: department.id,
      directoryRecordType: "demo",
      directoryReviewStatus: "not_required",
      verificationStatus: "pending",
      clinicIds: [clinicId],
      verificationEvidenceHistory: [],
      verificationDocumentIds: [],
      bmdcRegistrationNumber: undefined,
      bmdcConfirmationStatus: "not_submitted",
    };

    if (Object.values(profileChecks).some((passed) => !passed)) {
      printDiagnostic(
        doctor.name,
        profileChecks,
        profileRecord,
        expectedValues,
      );
    }

    const doctorAudit = await AuditLog.findOne({
      entityType: "OperatorProfile",
      entityId: profile!._id,
      action: "demo.directory.doctor.created",
    })
      .select("_id")
      .lean();

    assertValid(
      Boolean(doctorAudit),
      `Doctor creation audit missing: ${doctor.name}.`,
    );

    console.log(
      `PASS: ${doctor.name} | ${department.name} | ${department.city}`,
    );
  }
}

async function main(): Promise<void> {
  console.log("\n========================================");
  console.log("CARESYNC PRODUCTION DEMO VERIFICATION");
  console.log("========================================");

  const config = getDatabaseConfig();

  await connectDatabase(config.uri, {
    dbName: config.dbName,
  });

  try {
    assertValid(
      mongoose.connection.name === TARGET_DATABASE,
      "Connected database name does not match caresync.",
    );

    console.log(`Connected database: ${mongoose.connection.name}`);

    await verifyAdmin();
    await verifyDepartments();

    const clinicIds = await verifyClinics();

    await verifyDoctors(clinicIds);

    console.log("\n========================================");
    console.log("VERIFICATION SUCCESSFUL");
    console.log("========================================");

    console.log("Clinics verified: 6 / 6");
    console.log("Doctors verified: 12 / 12");
    console.log("Operator Profiles verified: 12 / 12");
    console.log("Audit records: verified");
    console.log("Verification status: pending (unchanged)");
    console.log("Database changes: NONE (read-only)");
  } finally {
    await disconnectDatabase();
  }
}

const entryPath = process.argv[1] ? resolve(process.argv[1]) : "";

if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  main().catch((error: unknown) => {
    const message =
      error instanceof Error ? error.message : "Unknown verification error";

    console.error("\nVerification failed:", message);

    process.exitCode = 1;
  });
}
