/**
 * Canonical Bangladesh administrative location reference data.
 *
 * Source: ISO Online Browsing Platform, ISO 3166-2:BD
 * (https://www.iso.org/obp/ui/#iso:code:3166:BD, which reflects
 * the Government of Bangladesh's post-2018 English spellings). Division codes
 * are `BD-A`..`BD-H`; district codes are `BD-01`..`BD-64`. The dataset has
 * exactly 8 divisions and 64 districts, and every district belongs to exactly
 * one division.
 *
 * Slugs are lowercase kebab-case project identifiers derived from the ISO
 * English names. Bengali names are intentionally not stored because the
 * CareSync application has no Bengali-language convention; adding them would
 * require a verified bilingual source and UI policy first.
 *
 * This module is pure data and validation helpers: it performs no database
 * writes and is safe to import from models, validation, and services.
 */

export interface BangladeshDivision {
  /** ISO 3166-2 code, for example `BD-C`. */
  readonly code: string;
  readonly slug: string;
  readonly name: string;
}

export interface BangladeshDistrict {
  /** ISO 3166-2 code, for example `BD-13`. */
  readonly code: string;
  readonly slug: string;
  readonly name: string;
  /** Slug of the division this district belongs to. */
  readonly divisionSlug: string;
}

export const BANGLADESH_DIVISIONS = [
  { code: "BD-A", slug: "barishal", name: "Barishal" },
  { code: "BD-B", slug: "chattogram", name: "Chattogram" },
  { code: "BD-C", slug: "dhaka", name: "Dhaka" },
  { code: "BD-D", slug: "khulna", name: "Khulna" },
  { code: "BD-E", slug: "rajshahi", name: "Rajshahi" },
  { code: "BD-F", slug: "rangpur", name: "Rangpur" },
  { code: "BD-G", slug: "sylhet", name: "Sylhet" },
  { code: "BD-H", slug: "mymensingh", name: "Mymensingh" },
] as const satisfies readonly BangladeshDivision[];

export const BANGLADESH_DISTRICTS = [
  // Barishal Division (BD-A)
  { code: "BD-02", slug: "barguna", name: "Barguna", divisionSlug: "barishal" },
  { code: "BD-06", slug: "barishal", name: "Barishal", divisionSlug: "barishal" },
  { code: "BD-07", slug: "bhola", name: "Bhola", divisionSlug: "barishal" },
  { code: "BD-25", slug: "jhalakathi", name: "Jhalakathi", divisionSlug: "barishal" },
  { code: "BD-51", slug: "patuakhali", name: "Patuakhali", divisionSlug: "barishal" },
  { code: "BD-50", slug: "pirojpur", name: "Pirojpur", divisionSlug: "barishal" },

  // Chattogram Division (BD-B)
  { code: "BD-01", slug: "bandarban", name: "Bandarban", divisionSlug: "chattogram" },
  { code: "BD-04", slug: "brahmanbaria", name: "Brahmanbaria", divisionSlug: "chattogram" },
  { code: "BD-09", slug: "chandpur", name: "Chandpur", divisionSlug: "chattogram" },
  { code: "BD-10", slug: "chattogram", name: "Chattogram", divisionSlug: "chattogram" },
  { code: "BD-11", slug: "coxs-bazar", name: "Cox's Bazar", divisionSlug: "chattogram" },
  { code: "BD-08", slug: "cumilla", name: "Cumilla", divisionSlug: "chattogram" },
  { code: "BD-16", slug: "feni", name: "Feni", divisionSlug: "chattogram" },
  { code: "BD-29", slug: "khagrachhari", name: "Khagrachhari", divisionSlug: "chattogram" },
  { code: "BD-31", slug: "lakshmipur", name: "Lakshmipur", divisionSlug: "chattogram" },
  { code: "BD-47", slug: "noakhali", name: "Noakhali", divisionSlug: "chattogram" },
  { code: "BD-56", slug: "rangamati", name: "Rangamati", divisionSlug: "chattogram" },

  // Dhaka Division (BD-C)
  { code: "BD-13", slug: "dhaka", name: "Dhaka", divisionSlug: "dhaka" },
  { code: "BD-15", slug: "faridpur", name: "Faridpur", divisionSlug: "dhaka" },
  { code: "BD-18", slug: "gazipur", name: "Gazipur", divisionSlug: "dhaka" },
  { code: "BD-17", slug: "gopalganj", name: "Gopalganj", divisionSlug: "dhaka" },
  { code: "BD-26", slug: "kishoreganj", name: "Kishoreganj", divisionSlug: "dhaka" },
  { code: "BD-36", slug: "madaripur", name: "Madaripur", divisionSlug: "dhaka" },
  { code: "BD-33", slug: "manikganj", name: "Manikganj", divisionSlug: "dhaka" },
  { code: "BD-35", slug: "munshiganj", name: "Munshiganj", divisionSlug: "dhaka" },
  { code: "BD-40", slug: "narayanganj", name: "Narayanganj", divisionSlug: "dhaka" },
  { code: "BD-42", slug: "narsingdi", name: "Narsingdi", divisionSlug: "dhaka" },
  { code: "BD-53", slug: "rajbari", name: "Rajbari", divisionSlug: "dhaka" },
  { code: "BD-62", slug: "shariatpur", name: "Shariatpur", divisionSlug: "dhaka" },
  { code: "BD-63", slug: "tangail", name: "Tangail", divisionSlug: "dhaka" },

  // Khulna Division (BD-D)
  { code: "BD-05", slug: "bagerhat", name: "Bagerhat", divisionSlug: "khulna" },
  { code: "BD-12", slug: "chuadanga", name: "Chuadanga", divisionSlug: "khulna" },
  { code: "BD-22", slug: "jashore", name: "Jashore", divisionSlug: "khulna" },
  { code: "BD-23", slug: "jhenaidah", name: "Jhenaidah", divisionSlug: "khulna" },
  { code: "BD-27", slug: "khulna", name: "Khulna", divisionSlug: "khulna" },
  { code: "BD-30", slug: "kushtia", name: "Kushtia", divisionSlug: "khulna" },
  { code: "BD-37", slug: "magura", name: "Magura", divisionSlug: "khulna" },
  { code: "BD-39", slug: "meherpur", name: "Meherpur", divisionSlug: "khulna" },
  { code: "BD-43", slug: "narail", name: "Narail", divisionSlug: "khulna" },
  { code: "BD-58", slug: "satkhira", name: "Satkhira", divisionSlug: "khulna" },

  // Rajshahi Division (BD-E)
  { code: "BD-03", slug: "bogura", name: "Bogura", divisionSlug: "rajshahi" },
  { code: "BD-24", slug: "joypurhat", name: "Joypurhat", divisionSlug: "rajshahi" },
  { code: "BD-48", slug: "naogaon", name: "Naogaon", divisionSlug: "rajshahi" },
  { code: "BD-44", slug: "natore", name: "Natore", divisionSlug: "rajshahi" },
  { code: "BD-45", slug: "chapai-nawabganj", name: "Chapai Nawabganj", divisionSlug: "rajshahi" },
  { code: "BD-49", slug: "pabna", name: "Pabna", divisionSlug: "rajshahi" },
  { code: "BD-54", slug: "rajshahi", name: "Rajshahi", divisionSlug: "rajshahi" },
  { code: "BD-59", slug: "sirajganj", name: "Sirajganj", divisionSlug: "rajshahi" },

  // Rangpur Division (BD-F)
  { code: "BD-14", slug: "dinajpur", name: "Dinajpur", divisionSlug: "rangpur" },
  { code: "BD-19", slug: "gaibandha", name: "Gaibandha", divisionSlug: "rangpur" },
  { code: "BD-28", slug: "kurigram", name: "Kurigram", divisionSlug: "rangpur" },
  { code: "BD-32", slug: "lalmonirhat", name: "Lalmonirhat", divisionSlug: "rangpur" },
  { code: "BD-46", slug: "nilphamari", name: "Nilphamari", divisionSlug: "rangpur" },
  { code: "BD-52", slug: "panchagarh", name: "Panchagarh", divisionSlug: "rangpur" },
  { code: "BD-55", slug: "rangpur", name: "Rangpur", divisionSlug: "rangpur" },
  { code: "BD-64", slug: "thakurgaon", name: "Thakurgaon", divisionSlug: "rangpur" },

  // Sylhet Division (BD-G)
  { code: "BD-20", slug: "habiganj", name: "Habiganj", divisionSlug: "sylhet" },
  { code: "BD-38", slug: "moulvibazar", name: "Moulvibazar", divisionSlug: "sylhet" },
  { code: "BD-61", slug: "sunamganj", name: "Sunamganj", divisionSlug: "sylhet" },
  { code: "BD-60", slug: "sylhet", name: "Sylhet", divisionSlug: "sylhet" },

  // Mymensingh Division (BD-H)
  { code: "BD-21", slug: "jamalpur", name: "Jamalpur", divisionSlug: "mymensingh" },
  { code: "BD-34", slug: "mymensingh", name: "Mymensingh", divisionSlug: "mymensingh" },
  { code: "BD-41", slug: "netrakona", name: "Netrakona", divisionSlug: "mymensingh" },
  { code: "BD-57", slug: "sherpur", name: "Sherpur", divisionSlug: "mymensingh" },
] as const satisfies readonly BangladeshDistrict[];

export type DivisionSlug = (typeof BANGLADESH_DIVISIONS)[number]["slug"];
export type DistrictSlug = (typeof BANGLADESH_DISTRICTS)[number]["slug"];

/** Non-empty slug tuples for Zod/`enum` consumers. */
export const DIVISION_SLUGS: readonly [DivisionSlug, ...DivisionSlug[]] =
  BANGLADESH_DIVISIONS.map((division) => division.slug) as [
    DivisionSlug,
    ...DivisionSlug[],
  ];
export const DISTRICT_SLUGS: readonly [DistrictSlug, ...DistrictSlug[]] =
  BANGLADESH_DISTRICTS.map((district) => district.slug) as [
    DistrictSlug,
    ...DistrictSlug[],
  ];

const DIVISIONS_BY_SLUG = new Map<string, BangladeshDivision>(
  BANGLADESH_DIVISIONS.map((division) => [division.slug, division]),
);
const DISTRICTS_BY_SLUG = new Map<string, BangladeshDistrict>(
  BANGLADESH_DISTRICTS.map((district) => [district.slug, district]),
);

export function isDivisionSlug(value: unknown): value is DivisionSlug {
  return typeof value === "string" && DIVISIONS_BY_SLUG.has(value);
}

export function isDistrictSlug(value: unknown): value is DistrictSlug {
  return typeof value === "string" && DISTRICTS_BY_SLUG.has(value);
}

export function findDivisionBySlug(
  slug: string,
): BangladeshDivision | undefined {
  return DIVISIONS_BY_SLUG.get(slug);
}

export function findDistrictBySlug(
  slug: string,
): BangladeshDistrict | undefined {
  return DISTRICTS_BY_SLUG.get(slug);
}

export function listDistrictsByDivision(
  divisionSlug: string,
): BangladeshDistrict[] {
  return BANGLADESH_DISTRICTS.filter(
    (district) => district.divisionSlug === divisionSlug,
  );
}

export interface BangladeshDivisionWithDistricts extends BangladeshDivision {
  readonly districts: BangladeshDistrict[];
}

/**
 * Structured division → district tree for API/UI consumers. The nested
 * districts keep their canonical `divisionSlug`, so clients can validate
 * dependent selections without duplicating the dataset.
 */
export function listBangladeshLocationTree(): BangladeshDivisionWithDistricts[] {
  return BANGLADESH_DIVISIONS.map((division) => ({
    ...division,
    districts: listDistrictsByDivision(division.slug),
  }));
}

/**
 * True only when both values are known and the district belongs to that
 * division. Unknown values always return false.
 */
export function districtBelongsToDivision(
  districtSlug: string,
  divisionSlug: string,
): boolean {
  return DISTRICTS_BY_SLUG.get(districtSlug)?.divisionSlug === divisionSlug;
}
