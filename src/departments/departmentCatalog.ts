export interface PlatformDepartmentDefinition {
  name: string;
  slug: string;
  description: string;
  icon: string;
}

/**
 * The six real platform departments required by the assignment. These are
 * legitimate platform configuration, not demo or synthetic clinical data.
 *
 * Slugs are stable identifiers: the bootstrap uses them as natural keys and
 * never renames or overwrites an existing record.
 */
export const PLATFORM_DEPARTMENTS: readonly PlatformDepartmentDefinition[] = [
  {
    name: "Cardiology",
    slug: "cardiology",
    description:
      "Heart and cardiovascular care, including blood pressure, cholesterol, and ongoing cardiac support.",
    icon: "heart-pulse",
  },
  {
    name: "Neurology",
    slug: "neurology",
    description:
      "Care for the brain, spine, and nerves, including headaches, migraine, dizziness, and nerve pain.",
    icon: "brain",
  },
  {
    name: "Pediatrics",
    slug: "pediatrics",
    description:
      "Family-centered care for infants, children, and teens, from routine checkups to growth and development.",
    icon: "baby",
  },
  {
    name: "Dermatology",
    slug: "dermatology",
    description:
      "Care for skin, hair, and nail concerns such as acne, eczema, rashes, and long-term skin health.",
    icon: "scan-face",
  },
  {
    name: "Orthopedics",
    slug: "orthopedics",
    description:
      "Care for bones, joints, and muscles, including sports injuries, back pain, and mobility concerns.",
    icon: "bone",
  },
  {
    name: "General Medicine",
    slug: "general-medicine",
    description:
      "General adult care, preventive checkups, common illnesses, and coordination to the right specialist.",
    icon: "stethoscope",
  },
] as const;
