import type {
  ConsultationMode,
  SlotStatus,
  UserRole,
} from "../models/shared/enums.js";

/**
 * All seed fixtures are deterministic, synthetic development data.
 * They contain no real people, clinics, credentials, or secrets.
 * Emails use the reserved `.example` domain and every display value is
 * explicitly marked "Synthetic".
 */
export const SYNTHETIC_EMAIL_DOMAIN = "caresync.example";
export const SYNTHETIC_FIXED_TIMESTAMP_ISO = "2026-01-01T00:00:00.000Z";
export const SYNTHETIC_LICENSE_PREFIX = "SYNTHETIC-LIC-";

export interface SyntheticDepartmentFixture {
  key: string;
  name: string;
  slug: string;
  description: string;
  icon: string;
}


export interface SyntheticClinicFixture {
  key: string;
  name: string;
  slug: string;
  description: string;
  address: string;
  city: string;
  location: {
    type: "Point";
    coordinates: [number, number];
  };
  departmentKeys: readonly string[];
  amenities: readonly string[];
}

export interface SyntheticUserFixture {
  key: string;
  name: string;
  email: string;
  role: UserRole;
  status: "active";
  emailVerified: false;
}

export interface SyntheticOperatorProfileFixture {
  key: string;
  userKey: string;
  licenseNumber: string;
  bio: string;
  qualifications: readonly string[];
  experienceYears: number;
  departmentKey: string;
  clinicKeys: readonly string[];
  verificationStatus: "pending";
}

export interface SyntheticAvailabilityRuleFixture {
  key: string;
  operatorKey: string;
  clinicKey: string;
  departmentKey: string;
  dayOfWeek: number;
  startMinute: number;
  endMinute: number;
  timezone: string;
  slotDurationMinutes: number;
  mode: ConsultationMode;
  active: boolean;
}

export interface SyntheticSlotFixture {
  key: string;
  availabilityRuleKey: string;
  operatorKey: string;
  clinicKey: string;
  departmentKey: string;
  startsAt: string;
  endsAt: string;
  mode: ConsultationMode;
  feePoisha: number;
  status: SlotStatus;
}

export const SYNTHETIC_DEPARTMENTS: readonly SyntheticDepartmentFixture[] = [
  {
    key: "cardiology",
    name: "Synthetic Cardiology",
    slug: "synthetic-cardiology",
    description:
      "Synthetic seed department for local development and tests only. Not a real clinical service.",
    icon: "synthetic-heart",
  },
  {
    key: "general-medicine",
    name: "Synthetic General Medicine",
    slug: "synthetic-general-medicine",
    description:
      "Synthetic seed department for local development and tests only. Not a real clinical service.",
    icon: "synthetic-stethoscope",
  },
];

export const SYNTHETIC_CLINICS: readonly SyntheticClinicFixture[] = [
  {
    key: "dhanmondi",
    name: "Synthetic Demo Clinic - Dhanmondi",
    slug: "synthetic-demo-clinic-dhanmondi",
    description:
      "Synthetic clinic fixture for authorized local development and tests only. This is not a real healthcare facility.",
    address: "Synthetic Address 1, Dhanmondi, Dhaka",
    city: "Dhaka",
    location: {
      type: "Point",
      coordinates: [90.38, 23.75],
    },
    departmentKeys: ["cardiology", "general-medicine"],
    amenities: ["Synthetic Wheelchair Access", "Synthetic On-site Pharmacy"],
  },
  {
    key: "uttara",
    name: "Synthetic Demo Clinic - Uttara",
    slug: "synthetic-demo-clinic-uttara",
    description:
      "Synthetic clinic fixture for authorized local development and tests only. This is not a real healthcare facility.",
    address: "Synthetic Address 2, Uttara, Dhaka",
    city: "Dhaka",
    location: {
      type: "Point",
      coordinates: [90.4, 23.88],
    },
    departmentKeys: ["general-medicine"],
    amenities: ["Synthetic Parking", "Synthetic On-site Pharmacy"],
  },
];

// No passwordHash, googleId, avatarUrl, emailVerifiedAt, or other credential
// material is seeded. These synthetic users cannot authenticate.
export const SYNTHETIC_USERS: readonly SyntheticUserFixture[] = [
  {
    key: "operator-one",
    name: "Synthetic Operator One",
    email: `synthetic.operator.one@${SYNTHETIC_EMAIL_DOMAIN}`,
    role: "operator",
    status: "active",
    emailVerified: false,
  },
  {
    key: "operator-two",
    name: "Synthetic Operator Two",
    email: `synthetic.operator.two@${SYNTHETIC_EMAIL_DOMAIN}`,
    role: "operator",
    status: "active",
    emailVerified: false,
  },
  {
    key: "patient-one",
    name: "Synthetic Patient One",
    email: `synthetic.patient.one@${SYNTHETIC_EMAIL_DOMAIN}`,
    role: "patient",
    status: "active",
    emailVerified: false,
  },
];

export const SYNTHETIC_OPERATOR_PROFILES: readonly SyntheticOperatorProfileFixture[] =
  [
    {
      key: "operator-one-profile",
      userKey: "operator-one",
      licenseNumber: `${SYNTHETIC_LICENSE_PREFIX}0001`,
      bio: "Synthetic operator biography for authorized local development only.",
      qualifications: [
        "Synthetic MBBS",
        "Synthetic Cardiology Fellowship",
      ],
      experienceYears: 10,
      departmentKey: "cardiology",
      clinicKeys: ["dhanmondi"],
      verificationStatus: "pending",
    },
    {
      key: "operator-two-profile",
      userKey: "operator-two",
      licenseNumber: `${SYNTHETIC_LICENSE_PREFIX}0002`,
      bio: "Synthetic operator biography for authorized local development only.",
      qualifications: ["Synthetic MBBS"],
      experienceYears: 6,
      departmentKey: "general-medicine",
      clinicKeys: ["dhanmondi", "uttara"],
      verificationStatus: "pending",
    },
  ];

export const SYNTHETIC_AVAILABILITY_RULES: readonly SyntheticAvailabilityRuleFixture[] =
  [
    {
      key: "operator-one-monday-in-person",
      operatorKey: "operator-one",
      clinicKey: "dhanmondi",
      departmentKey: "cardiology",
      dayOfWeek: 1,
      startMinute: 540,
      endMinute: 720,
      timezone: "Asia/Dhaka",
      slotDurationMinutes: 30,
      mode: "in_person",
      active: true,
    },
    {
      key: "operator-one-wednesday-online",
      operatorKey: "operator-one",
      clinicKey: "dhanmondi",
      departmentKey: "cardiology",
      dayOfWeek: 3,
      startMinute: 600,
      endMinute: 780,
      timezone: "Asia/Dhaka",
      slotDurationMinutes: 30,
      mode: "online",
      active: true,
    },
    {
      key: "operator-two-tuesday-in-person",
      operatorKey: "operator-two",
      clinicKey: "uttara",
      departmentKey: "general-medicine",
      dayOfWeek: 2,
      startMinute: 900,
      endMinute: 1080,
      timezone: "Asia/Dhaka",
      slotDurationMinutes: 30,
      mode: "in_person",
      active: true,
    },
  ];

// Fixed future UTC intervals aligned with the availability rules above
// (Asia/Dhaka is UTC+6). All fees are integer poisha. No hold duration is set.
export const SYNTHETIC_SLOTS: readonly SyntheticSlotFixture[] = [
  {
    key: "operator-one-monday-0900",
    availabilityRuleKey: "operator-one-monday-in-person",
    operatorKey: "operator-one",
    clinicKey: "dhanmondi",
    departmentKey: "cardiology",
    startsAt: "2030-01-07T03:00:00.000Z",
    endsAt: "2030-01-07T03:30:00.000Z",
    mode: "in_person",
    feePoisha: 150000,
    status: "available",
  },
  {
    key: "operator-one-monday-0930",
    availabilityRuleKey: "operator-one-monday-in-person",
    operatorKey: "operator-one",
    clinicKey: "dhanmondi",
    departmentKey: "cardiology",
    startsAt: "2030-01-07T03:30:00.000Z",
    endsAt: "2030-01-07T04:00:00.000Z",
    mode: "in_person",
    feePoisha: 150000,
    status: "available",
  },
  {
    key: "operator-one-wednesday-1000-online",
    availabilityRuleKey: "operator-one-wednesday-online",
    operatorKey: "operator-one",
    clinicKey: "dhanmondi",
    departmentKey: "cardiology",
    startsAt: "2030-01-09T04:00:00.000Z",
    endsAt: "2030-01-09T04:30:00.000Z",
    mode: "online",
    feePoisha: 120000,
    status: "available",
  },
  {
    key: "operator-two-tuesday-1500",
    availabilityRuleKey: "operator-two-tuesday-in-person",
    operatorKey: "operator-two",
    clinicKey: "uttara",
    departmentKey: "general-medicine",
    startsAt: "2030-01-08T09:00:00.000Z",
    endsAt: "2030-01-08T09:30:00.000Z",
    mode: "in_person",
    feePoisha: 100000,
    status: "available",
  },
];
