import type { AppointmentStatus, UserRole } from "../models/shared/enums.js";
import type { MoneyPresentationDto } from "../scheduling/schedulingDtos.js";

export interface MonthlyAppointmentVolumeDto {
  month: string;
  total: number;
  byStatus: Record<AppointmentStatus, number>;
}

export interface MonthlyCompletedVolumeDto {
  month: string;
  completed: number;
}

export interface OperatorRatingAnalyticsDto {
  averageRating: number | null;
  reviewCount: number;
}

export interface OperatorAnalyticsDto {
  operatorId: string;
  generatedAt: string;
  timezone: "Asia/Dhaka";
  currency: "BDT";
  collections: {
    grossPoisha: number;
    onlinePaidPoisha: number;
    payAtClinicCollectedPoisha: number;
    refundsPoisha: number;
    netPoisha: number;
    gross: MoneyPresentationDto;
    onlinePaid: MoneyPresentationDto;
    payAtClinicCollected: MoneyPresentationDto;
    refunds: MoneyPresentationDto;
    net: MoneyPresentationDto;
  };
  appointments: {
    byBookingMonth: MonthlyAppointmentVolumeDto[];
    byCompletedMonth: MonthlyCompletedVolumeDto[];
  };
  rating: OperatorRatingAnalyticsDto & {
    eligibility: "approved reviews for completed appointments only";
  };
}

export type ActiveAppointmentStatus = "pending" | "confirmed" | "in_progress";

export interface TopDepartmentAnalyticsDto {
  departmentId: string;
  name: string | null;
  slug: string | null;
  totalAppointments: number;
  completedAppointments: number;
  activeAppointments: number;
  cancelledAppointments: number;
}

export interface AdminAnalyticsDto {
  generatedAt: string;
  timezone: "Asia/Dhaka";
  currency: "BDT";
  revenue: {
    grossPoisha: number;
    onlinePaidPoisha: number;
    payAtClinicCollectedPoisha: number;
    refundsPoisha: number;
    netPoisha: number;
    gross: MoneyPresentationDto;
    onlinePaid: MoneyPresentationDto;
    payAtClinicCollected: MoneyPresentationDto;
    refunds: MoneyPresentationDto;
    net: MoneyPresentationDto;
  };
  users: {
    total: number;
    active: number;
    suspended: number;
    byRole: Record<UserRole, number>;
  };
  appointments: {
    active: {
      total: number;
      byStatus: Record<ActiveAppointmentStatus, number>;
    };
  };
  topDepartments: TopDepartmentAnalyticsDto[];
}
