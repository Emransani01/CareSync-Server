import type {
  AppointmentStatus,
  PaymentStatus,
  UserRole,
} from "../models/shared/enums.js";

export const PAID_PAYMENT_STATUSES: readonly PaymentStatus[] = [
  "paid",
  "partially_refunded",
  "refunded",
];

export interface PaymentCollectionSummary {
  onlinePaidPoisha: number;
  payAtClinicCollectedPoisha: number;
}

export interface BookingMonthStatusRow {
  month: string;
  status: AppointmentStatus;
  count: number;
}

export interface CompletedMonthRow {
  month: string;
  count: number;
}

export interface OperatorRatingRecord {
  averageRating: number | null;
  reviewCount: number;
}

export interface UserRoleCountRow {
  role: UserRole;
  count: number;
  activeCount: number;
  suspendedCount: number;
}

export interface AppointmentStatusCountRow {
  status: AppointmentStatus;
  count: number;
}

export interface TopDepartmentRow {
  departmentId: string;
  name: string | null;
  slug: string | null;
  totalAppointments: number;
  completedAppointments: number;
  activeAppointments: number;
  cancelledAppointments: number;
}

export interface AnalyticsRepository {
  getPaymentCollectionSummary(
    operatorId: string,
  ): Promise<PaymentCollectionSummary>;
  getCompletedRefundTotal(operatorId: string): Promise<number>;
  getBookingVolumeByMonth(
    operatorId: string,
  ): Promise<BookingMonthStatusRow[]>;
  getCompletedVolumeByMonth(operatorId: string): Promise<CompletedMonthRow[]>;
  getEligibleRating(operatorId: string): Promise<OperatorRatingRecord>;
  getPlatformPaymentSummary(): Promise<PaymentCollectionSummary>;
  getPlatformCompletedRefundTotal(): Promise<number>;
  getUserCountsByRole(): Promise<UserRoleCountRow[]>;
  getActiveAppointmentCountsByStatus(): Promise<AppointmentStatusCountRow[]>;
  getTopDepartments(limit: number): Promise<TopDepartmentRow[]>;
}
