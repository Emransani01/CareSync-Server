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

import { ClinicAdminService } from "../clinics/clinicService.js";
import { createMongooseClinicRepository } from "../clinics/mongooseClinicRepository.js";

// ==================================================
// CONFIGURATION
// ==================================================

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

// ==================================================
// TYPES
// ==================================================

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

type RunMode = "preview" | "apply";

type ExistingClinicResult = {
  clinicIds: Map<string, string>;
  existingCount: number;
};

type ExistingDoctorResult = {
  userExists: boolean;
  profileExists: boolean;
};

// ==================================================
// DEMO DATA
// ==================================================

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

// ==================================================
// RUN MODE
// ==================================================

function getRunMode(): RunMode {
  const args = process.argv.slice(2);

  if (args.length === 0) {
    return "preview";
  }

  if (
    args.length === 2 &&
    args.includes("--apply") &&
    args.includes("--confirm-production-caresync")
  ) {
    return "apply";
  }

  throw new Error(
    "Preview: no arguments. Apply: --apply --confirm-production-caresync",
  );
}

// ==================================================
// DATABASE CONFIGURATION
// ==================================================

function getDatabaseConfig() {
  const uri = process.env.MONGODB_URI;
  const dbName = resolveMongodbDbName();

  if (!uri) {
    throw new Error("MONGODB_URI is missing.");
  }

  if (dbName !== TARGET_DATABASE) {
    throw new Error(
      `Database safety check failed. Expected database: ${TARGET_DATABASE}.`,
    );
  }

  return { uri, dbName };
}

// ==================================================
// HELPERS
// ==================================================

function getDoctorEmail(index: number): string {
  return `demo.doctor.${String(index).padStart(2, "0")}@${EMAIL_DOMAIN}`;
}

function getDoctorLicense(index: number): string {
  return `${LICENSE_PREFIX}-${String(index).padStart(2, "0")}`;
}

function getTotalDoctors(): number {
  return departments.reduce(
    (total, department) => total + department.doctors.length,
    0,
  );
}

function getDoctorEntries() {
  const entries: Array<{
    department: DemoDepartment;
    doctor: DemoDoctor;
    index: number;
  }> = [];

  let index = 0;

  for (const department of departments) {
    for (const doctor of department.doctors) {
      index++;
      entries.push({ department, doctor, index });
    }
  }

  return entries;
}

function sameId(value: unknown, expected: string): boolean {
  return value !== undefined && value !== null && String(value) === expected;
}

function sameString(value: unknown, expected: string): boolean {
  return typeof value === "string" && value === expected;
}

function hasDepartmentId(
  values: unknown,
  expectedDepartmentId: string,
): boolean {
  if (!Array.isArray(values)) {
    return false;
  }

  return values.some((value) => sameId(value, expectedDepartmentId));
}

function hasClinicId(values: unknown, expectedClinicId: string): boolean {
  if (!Array.isArray(values)) {
    return false;
  }

  return values.some((value) => sameId(value, expectedClinicId));
}

// ==================================================
// PREVIEW
// ==================================================

function printPreview(): void {
  console.log("\n========================================");
  console.log("CARESYNC DEMO DIRECTORY BOOTSTRAP");
  console.log("========================================");

  console.log(`Database: ${TARGET_DATABASE}`);
  console.log(`Clinics: ${departments.length}`);
  console.log(`Doctors: ${getTotalDoctors()}`);

  for (const entry of getDoctorEntries()) {
    console.log("\n----------------------------------------");
    console.log(`Department: ${entry.department.name}`);
    console.log(`Clinic: ${entry.department.clinic}`);
    console.log(`Location: ${entry.department.city}, Bangladesh`);
    console.log(`Doctor: ${entry.doctor.name}`);
    console.log(`Email: ${getDoctorEmail(entry.index)}`);
    console.log(`License: ${getDoctorLicense(entry.index)}`);
    console.log(`Experience: ${entry.doctor.experienceYears} years`);
    console.log(`Image: ${entry.doctor.image}`);
  }

  console.log("\n========================================");
  console.log("IMPORTANT SAFETY RULES");
  console.log("========================================");
  console.log("- All doctors are fictional demo profiles.");
  console.log("- No real BM&DC registration is claimed.");
  console.log("- Doctor verification remains pending.");
  console.log("- Clinic verification remains pending.");
  console.log("- No password or Google account is created.");
  console.log("- No availability rules or appointment slots.");
}

// ==================================================
// ADMIN VALIDATION
// ==================================================

async function getActiveAdmin() {
  const admin = await User.findOne({
    email: ADMIN_EMAIL,
    role: "admin",
    status: "active",
  })
    .select("_id email role status")
    .lean();

  if (!admin) {
    throw new Error("Active CareSync Admin account was not found.");
  }

  console.log("Admin validation: passed.");

  return admin;
}

// ==================================================
// DEPARTMENT VALIDATION
// ==================================================

async function validateDepartments(): Promise<void> {
  const departmentIds = departments.map(
    (department) => new Types.ObjectId(department.id),
  );

  const existingDepartments = await Department.find({
    _id: { $in: departmentIds },
    isActive: true,
  })
    .select("_id name")
    .lean();

  if (existingDepartments.length !== departments.length) {
    throw new Error(
      `Department validation failed. Expected ${departments.length}; found ${existingDepartments.length}.`,
    );
  }

  for (const department of departments) {
    const found = existingDepartments.find(
      (item) => item._id.toString() === department.id,
    );

    if (!found || found.name !== department.name) {
      throw new Error(`Department mismatch: ${department.name}.`);
    }
  }

  console.log("Department validation: passed.");
}

// ==================================================
// CLINIC RECOVERY VALIDATION
// ==================================================

function validateExistingClinic(
  clinic: Record<string, unknown>,
  department: DemoDepartment,
): void {
  const expectedAddress = `DEMO ONLY - Not a real healthcare facility. ${department.city}, Bangladesh.`;

  const location = clinic.location as
    | { coordinates?: unknown }
    | undefined;

  const coordinates = location?.coordinates;

  const coordinatesMatch =
    Array.isArray(coordinates) &&
    coordinates.length === 2 &&
    Number(coordinates[0]) === department.coordinates[0] &&
    Number(coordinates[1]) === department.coordinates[1];

  const valid =
    sameString(clinic.name, department.clinic) &&
    sameString(clinic.address, expectedAddress) &&
    sameString(clinic.city, department.city) &&
    sameString(clinic.division, department.division) &&
    sameString(clinic.district, department.district) &&
    sameString(clinic.description, CLINIC_DESCRIPTION) &&
    sameString(clinic.verificationStatus, "pending") &&
    hasDepartmentId(clinic.departmentIds, department.id) &&
    coordinatesMatch;

  if (!valid) {
    throw new Error(
      `A clinic named "${department.clinic}" already exists, but it does not exactly match the expected demo record. Manual review is required.`,
    );
  }
}

async function inspectExistingClinics(): Promise<ExistingClinicResult> {
  const clinicIds = new Map<string, string>();
  let existingCount = 0;

  for (const department of departments) {
    const clinic = await Clinic.findOne({
      name: department.clinic,
    }).lean();

    if (!clinic) {
      continue;
    }

    validateExistingClinic(
      clinic as unknown as Record<string, unknown>,
      department,
    );

    const clinicId = String(clinic._id);

    const clinicAudit = await AuditLog.findOne({
      entityType: "Clinic",
      entityId: new Types.ObjectId(clinicId),
      action: "clinic.created",
    })
      .select("_id")
      .lean();

    if (!clinicAudit) {
      throw new Error(
        `Existing demo clinic "${department.clinic}" has no expected creation audit record. Manual review is required.`,
      );
    }

    clinicIds.set(department.id, clinicId);
    existingCount++;
  }

  console.log(
    `Clinic recovery check: ${existingCount} existing, ${departments.length - existingCount} to create.`,
  );

  return { clinicIds, existingCount };
}

// ==================================================
// DOCTOR RECOVERY VALIDATION
// ==================================================

async function inspectExistingDoctor(
  department: DemoDepartment,
  doctor: DemoDoctor,
  clinicId: string,
  doctorIndex: number,
): Promise<ExistingDoctorResult> {
  const email = getDoctorEmail(doctorIndex);
  const licenseNumber = getDoctorLicense(doctorIndex);

  const [user, profile] = await Promise.all([
    User.findOne({ email })
      .select(
        "+passwordHash +googleId name email role status emailVerified avatarUrl bio",
      )
      .lean(),

    OperatorProfile.findOne({ licenseNumber }).lean(),
  ]);

  if (!user && !profile) {
    return { userExists: false, profileExists: false };
  }

  if (!user || !profile) {
    throw new Error(
      `Incomplete demo doctor record detected for ${email}. User and Profile must both exist. Manual review is required.`,
    );
  }

  const userRecord = user as unknown as Record<string, unknown>;
  const profileRecord = profile as unknown as Record<string, unknown>;

  const userMatches =
    sameString(userRecord.name, doctor.name) &&
    sameString(userRecord.email, email) &&
    sameString(userRecord.role, "operator") &&
    sameString(userRecord.status, "active") &&
    userRecord.emailVerified === false &&
    sameString(userRecord.avatarUrl, doctor.image) &&
    sameString(userRecord.bio, DOCTOR_USER_BIO) &&
    userRecord.passwordHash === undefined &&
    userRecord.googleId === undefined;

  const profileMatches =
    sameId(profileRecord.userId, String(user._id)) &&
    sameString(profileRecord.licenseNumber, licenseNumber) &&
    sameString(
      profileRecord.professionalTitle,
      "Demo Specialist - Not a verified clinician",
    ) &&
    sameString(profileRecord.bio, DOCTOR_PROFILE_BIO) &&
    Array.isArray(profileRecord.qualifications) &&
    profileRecord.qualifications.length === DEMO_QUALIFICATIONS.length &&
    profileRecord.qualifications.every(
      (value, index) => value === DEMO_QUALIFICATIONS[index],
    ) &&
    Number(profileRecord.experienceYears) === doctor.experienceYears &&
    sameId(profileRecord.departmentId, department.id) &&
    sameString(profileRecord.directoryRecordType, "demo") &&
    sameString(profileRecord.directoryReviewStatus, "not_required") &&
    sameString(profileRecord.verificationStatus, "pending") &&
    hasClinicId(profileRecord.clinicIds, clinicId) &&
    Array.isArray(profileRecord.verificationEvidenceHistory) &&
    profileRecord.verificationEvidenceHistory.length === 0 &&
    Array.isArray(profileRecord.verificationDocumentIds) &&
    profileRecord.verificationDocumentIds.length === 0 &&
    profileRecord.bmdcRegistrationNumber === undefined;

  if (!userMatches || !profileMatches) {
    throw new Error(
      `Existing records for ${email} do not exactly match the expected fictional demo doctor. Manual review is required.`,
    );
  }

  const doctorAudit = await AuditLog.findOne({
    entityType: "OperatorProfile",
    entityId: profile._id,
    action: "demo.directory.doctor.created",
  })
    .select("_id")
    .lean();

  if (!doctorAudit) {
    throw new Error(
      `Existing demo doctor "${doctor.name}" has no expected creation audit record. Manual review is required.`,
    );
  }

  return { userExists: true, profileExists: true };
}

// ==================================================
// CLINIC CREATION / RECOVERY
// ==================================================

async function createOrRecoverDemoClinics(
  adminId: string,
  existing: ExistingClinicResult,
): Promise<Map<string, string>> {
  const clinicService = new ClinicAdminService({
    repository: createMongooseClinicRepository(),
  });

  const clinicIds = new Map(existing.clinicIds);

  for (const department of departments) {
    if (clinicIds.has(department.id)) {
      console.log(`Reused existing demo clinic: ${department.clinic}`);
      continue;
    }

    const clinic = await clinicService.createClinic(
      {
        actorId: adminId,
        actorRole: "admin",
      },
      {
        name: department.clinic,
        address: `DEMO ONLY - Not a real healthcare facility. ${department.city}, Bangladesh.`,
        city: department.city,
        division: department.division,
        district: department.district,
        location: {
          type: "Point",
          coordinates: department.coordinates,
        },
        departmentIds: [department.id],
        amenities: [],
        description: CLINIC_DESCRIPTION,
      },
    );

    clinicIds.set(department.id, clinic.id);

    console.log(`Created clinic: ${department.clinic}`);
  }

  return clinicIds;
}

// ==================================================
// DOCTOR CREATION
// ==================================================

async function createDemoDoctor(
  adminId: string,
  department: DemoDepartment,
  doctor: DemoDoctor,
  clinicId: string,
  doctorIndex: number,
): Promise<"created" | "reused"> {
  const existing = await inspectExistingDoctor(
    department,
    doctor,
    clinicId,
    doctorIndex,
  );

  if (existing.userExists && existing.profileExists) {
    console.log(`Reused existing demo doctor: ${doctor.name}`);
    return "reused";
  }

  const session = await mongoose.startSession();

  try {
    await session.withTransaction(async () => {
      const createdUsers = await User.create(
        [
          {
            name: doctor.name,
            email: getDoctorEmail(doctorIndex),
            role: "operator",
            status: "active",
            emailVerified: false,
            avatarUrl: doctor.image,
            bio: DOCTOR_USER_BIO,
          },
        ],
        { session },
      );

      const user = createdUsers[0];

      if (!user) {
        throw new Error(
          `Failed to create demo user: ${getDoctorEmail(doctorIndex)}`,
        );
      }

      const profileId = new Types.ObjectId();

      await OperatorProfile.create(
        [
          {
            _id: profileId,
            userId: user._id,
            licenseNumber: getDoctorLicense(doctorIndex),

            professionalTitle: "Demo Specialist - Not a verified clinician",

            bio: DOCTOR_PROFILE_BIO,

            qualifications: DEMO_QUALIFICATIONS,

            experienceYears: doctor.experienceYears,

            departmentId: new Types.ObjectId(department.id),

            specialtyDepartmentIds: [],

            directoryRecordType: "demo",
            directoryReviewStatus: "not_required",

            directoryReviewHistory: [],
            profileProvenance: [],

            clinicIds: [new Types.ObjectId(clinicId)],

            bookingEligibilityVersion: 0,

            verificationStatus: "pending",
            verificationSubmittedAt: new Date(),

            verificationEvidenceHistory: [],
            verificationDocumentIds: [],

            bmdcConfirmationStatus: "not_submitted",
            bmdcEvidenceDocumentIds: [],
            bmdcReviewHistory: [],
          },
        ],
        { session },
      );

      await AuditLog.create(
        [
          {
            actorType: "user",
            actorId: new Types.ObjectId(adminId),
            actorRole: "admin",
            action: "demo.directory.doctor.created",
            entityType: "OperatorProfile",
            entityId: profileId,
            redactedSummary: `Fictional demo doctor profile created for ${department.name}. Verification remains pending.`,
          },
        ],
        { session },
      );
    });

    console.log(`Created demo doctor: ${doctor.name}`);
    return "created";
  } finally {
    await session.endSession();
  }
}

// ==================================================
// MAIN
// ==================================================

async function main(): Promise<void> {
  const mode = getRunMode();

  printPreview();

  const config = getDatabaseConfig();

  if (
    mode === "apply" &&
    process.env.DEMO_DIRECTORY_BOOTSTRAP_ENABLED !== "true"
  ) {
    throw new Error(
      "Apply blocked. DEMO_DIRECTORY_BOOTSTRAP_ENABLED must be true.",
    );
  }

  await connectDatabase(config.uri, {
    dbName: config.dbName,
  });

  try {
    console.log("\nConnected to target database.");

    const admin = await getActiveAdmin();

    await validateDepartments();

    const existingClinics = await inspectExistingClinics();

    // Inspect doctor identity collisions before any write.
    // Existing complete doctors are validated again after clinic IDs are known.
    for (const entry of getDoctorEntries()) {
      const email = getDoctorEmail(entry.index);
      const licenseNumber = getDoctorLicense(entry.index);

      const [user, profile] = await Promise.all([
        User.findOne({ email }).select("_id").lean(),
        OperatorProfile.findOne({ licenseNumber }).select("_id").lean(),
      ]);

      if (Boolean(user) !== Boolean(profile)) {
        throw new Error(
          `Incomplete doctor records detected for ${email}. Bootstrap stopped before writing.`,
        );
      }
    }

    console.log("Doctor identity collision check: passed.");

    if (mode === "preview") {
      console.log("\nREAD-ONLY PREVIEW SUCCESSFUL.");
      console.log(
        `Existing matching clinics: ${existingClinics.existingCount}`,
      );
      console.log(
        `Clinics that would be created: ${departments.length - existingClinics.existingCount}`,
      );
      console.log(`Doctors in target plan: ${getTotalDoctors()}`);
      console.log("No database records were changed.");
      return;
    }

    console.log("\nStarting demo directory creation...");

    const clinicIds = await createOrRecoverDemoClinics(
      admin._id.toString(),
      existingClinics,
    );

    let doctorsCreated = 0;
    let doctorsReused = 0;

    for (const entry of getDoctorEntries()) {
      const clinicId = clinicIds.get(entry.department.id);

      if (!clinicId) {
        throw new Error(
          `Clinic ID missing for ${entry.department.name}.`,
        );
      }

      const result = await createDemoDoctor(
        admin._id.toString(),
        entry.department,
        entry.doctor,
        clinicId,
        entry.index,
      );

      if (result === "created") {
        doctorsCreated++;
      } else {
        doctorsReused++;
      }
    }

    console.log("\n========================================");
    console.log("DEMO DIRECTORY BOOTSTRAP COMPLETED");
    console.log("========================================");
    console.log(`Clinics reused: ${existingClinics.existingCount}`);
    console.log(
      `Clinics created: ${departments.length - existingClinics.existingCount}`,
    );
    console.log(`Doctors created: ${doctorsCreated}`);
    console.log(`Doctors reused: ${doctorsReused}`);
  } finally {
    await disconnectDatabase();
  }
}

// ==================================================
// DIRECT EXECUTION
// ==================================================

const entryPath = process.argv[1] ? resolve(process.argv[1]) : "";

if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  main().catch((error: unknown) => {
    const message =
      error instanceof Error ? error.message : "Unknown bootstrap error";

    console.error("\nBootstrap failed:", message);

    process.exitCode = 1;
  });
}