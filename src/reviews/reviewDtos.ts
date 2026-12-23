import type { ReviewStatus } from "../models/shared/enums.js";
import type { ReviewRecord } from "./reviewRepository.js";

export interface ReviewDto {
  id: string;
  appointmentId: string;
  patientId: string;
  operatorId: string;
  clinicId: string;
  rating: number;
  comment?: string;
  status: ReviewStatus;
  moderatedBy?: string;
  moderatedAt?: string;
  moderationReason?: string;
  deletedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PublicReviewDto {
  id: string;
  operatorId: string;
  clinicId: string;
  rating: number;
  comment?: string;
  createdAt: string;
}

export interface RatingSummaryDto {
  targetType: "operator" | "clinic";
  targetId: string;
  averageRating: number | null;
  reviewCount: number;
}

export interface TopRatedOperatorDto {
  operatorId: string;
  rating: RatingSummaryDto;
  operator: {
    id: string;
    name: string;
    avatarUrl?: string;
    bio?: string;
    professionalTitle?: string;
    qualifications: string[];
    experienceYears?: number;
    directoryRecordType: "demo" | "real";
    department: {
      id: string;
      name: string;
      slug: string;
      icon?: string;
    } | null;
    specialties: Array<{
      id: string;
      name: string;
      slug: string;
      icon?: string;
    }>;
    clinics: Array<{
      id: string;
      name: string;
      slug: string;
      city: string;
      address: string;
    }>;
    availableFeeRange: { minPoisha: number; maxPoisha: number } | null;
  };
}

export function roundRating(value: number): number {
  return Math.round(value * 100) / 100;
}

export function toReviewDto(record: ReviewRecord): ReviewDto {
  return {
    id: record.id,
    appointmentId: record.appointmentId,
    patientId: record.patientId,
    operatorId: record.operatorId,
    clinicId: record.clinicId,
    rating: record.rating,
    ...(record.comment !== undefined ? { comment: record.comment } : {}),
    status: record.status,
    ...(record.moderatedBy !== undefined
      ? { moderatedBy: record.moderatedBy }
      : {}),
    ...(record.moderatedAt
      ? { moderatedAt: record.moderatedAt.toISOString() }
      : {}),
    ...(record.moderationReason !== undefined
      ? { moderationReason: record.moderationReason }
      : {}),
    ...(record.deletedAt ? { deletedAt: record.deletedAt.toISOString() } : {}),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

export function toPublicReviewDto(record: ReviewRecord): PublicReviewDto {
  return {
    id: record.id,
    operatorId: record.operatorId,
    clinicId: record.clinicId,
    rating: record.rating,
    ...(record.comment !== undefined ? { comment: record.comment } : {}),
    createdAt: record.createdAt.toISOString(),
  };
}
