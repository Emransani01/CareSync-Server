import {
  PAID_PAYMENT_STATUSES,
  type AnalyticsRepository,
  type AppointmentStatusCountRow,
  type BookingMonthStatusRow,
  type CompletedMonthRow,
  type OperatorRatingRecord,
  type PaymentCollectionSummary,
  type TopDepartmentRow,
  type UserRoleCountRow,
} from "../../src/analytics/analyticsRepository.js";
import type { AppointmentRecord } from "../../src/appointments/appointmentRepository.js";
import {
  ACTIVE_APPOINTMENT_STATUSES,
  type AccountStatus,
  type AppointmentStatus,
  type UserRole,
} from "../../src/models/shared/enums.js";
import { CURRENCY_CODE } from "../../src/models/shared/money.js";
import type { PaymentRecord } from "../../src/payments/paymentRepository.js";
import type { RefundRecord } from "../../src/refunds/refundRepository.js";
import type { ReviewRecord } from "../../src/reviews/reviewRepository.js";
import { formatMonthKey } from "../../src/scheduling/time.js";

const ACTIVE_APPOINTMENT_STATUS_SET = new Set<string>(
  ACTIVE_APPOINTMENT_STATUSES,
);

export interface InMemoryAnalyticsUser {
  id: string;
  role: UserRole;
  status: AccountStatus;
}

export interface InMemoryAnalyticsDepartment {
  id: string;
  name: string;
  slug: string;
}

export class InMemoryAnalyticsRepository implements AnalyticsRepository {
  private readonly appointments: AppointmentRecord[];
  private readonly payments: PaymentRecord[];
  private readonly refunds: RefundRecord[];
  private readonly reviews: ReviewRecord[];
  private readonly users: InMemoryAnalyticsUser[];
  private readonly departments: InMemoryAnalyticsDepartment[];

  constructor(input: {
    appointments: AppointmentRecord[];
    payments: PaymentRecord[];
    refunds: RefundRecord[];
    reviews: ReviewRecord[];
    users?: InMemoryAnalyticsUser[];
    departments?: InMemoryAnalyticsDepartment[];
  }) {
    this.appointments = input.appointments;
    this.payments = input.payments;
    this.refunds = input.refunds;
    this.reviews = input.reviews;
    this.users = input.users ?? [];
    this.departments = input.departments ?? [];
  }

  async getPaymentCollectionSummary(
    operatorId: string,
  ): Promise<PaymentCollectionSummary> {
    let onlinePaidPoisha = 0;
    let payAtClinicCollectedPoisha = 0;
    for (const payment of this.payments) {
      if (
        payment.operatorId !== operatorId ||
        payment.currency !== CURRENCY_CODE ||
        !PAID_PAYMENT_STATUSES.includes(payment.status)
      ) {
        continue;
      }
      if (payment.method === "stripe" || payment.method === "sslcommerz") {
        onlinePaidPoisha += payment.amountPoisha;
      } else if (payment.method === "pay_at_clinic") {
        payAtClinicCollectedPoisha += payment.amountPoisha;
      }
    }
    return { onlinePaidPoisha, payAtClinicCollectedPoisha };
  }

  async getCompletedRefundTotal(operatorId: string): Promise<number> {
    return this.refunds
      .filter(
        (refund) =>
          refund.operatorId === operatorId &&
          refund.currency === CURRENCY_CODE &&
          refund.status === "completed",
      )
      .reduce((sum, refund) => sum + refund.amountPoisha, 0);
  }

  async getBookingVolumeByMonth(
    operatorId: string,
  ): Promise<BookingMonthStatusRow[]> {
    const grouped = new Map<string, BookingMonthStatusRow>();
    for (const appointment of this.appointments) {
      if (appointment.operatorId !== operatorId) continue;
      const month = formatMonthKey(appointment.createdAt);
      const key = `${month}:${appointment.status}`;
      const existing = grouped.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        grouped.set(key, {
          month,
          status: appointment.status,
          count: 1,
        });
      }
    }
    return [...grouped.values()];
  }

  async getCompletedVolumeByMonth(
    operatorId: string,
  ): Promise<CompletedMonthRow[]> {
    const grouped = new Map<string, number>();
    for (const appointment of this.appointments) {
      if (
        appointment.operatorId !== operatorId ||
        appointment.status !== "completed" ||
        !appointment.completedAt
      ) {
        continue;
      }
      const month = formatMonthKey(appointment.completedAt);
      grouped.set(month, (grouped.get(month) ?? 0) + 1);
    }
    return [...grouped.entries()].map(([month, count]) => ({ month, count }));
  }

  async getEligibleRating(
    operatorId: string,
  ): Promise<OperatorRatingRecord> {
    const eligibleByAppointment = new Map<string, number>();
    for (const review of this.reviews) {
      if (
        review.status !== "approved" ||
        review.operatorId !== operatorId ||
        eligibleByAppointment.has(review.appointmentId)
      ) {
        continue;
      }
      const appointment = this.appointments.find(
        (entry) => entry.id === review.appointmentId,
      );
      if (
        !appointment ||
        appointment.status !== "completed" ||
        appointment.operatorId !== operatorId
      ) {
        continue;
      }
      eligibleByAppointment.set(review.appointmentId, review.rating);
    }
    const ratings = [...eligibleByAppointment.values()];
    if (ratings.length === 0) {
      return { averageRating: null, reviewCount: 0 };
    }
    return {
      averageRating: ratings.reduce((sum, rating) => sum + rating, 0) / ratings.length,
      reviewCount: ratings.length,
    };
  }

  async getPlatformPaymentSummary(): Promise<PaymentCollectionSummary> {
    let onlinePaidPoisha = 0;
    let payAtClinicCollectedPoisha = 0;
    for (const payment of this.payments) {
      if (
        payment.currency !== CURRENCY_CODE ||
        !PAID_PAYMENT_STATUSES.includes(payment.status)
      ) {
        continue;
      }
      if (payment.method === "stripe" || payment.method === "sslcommerz") {
        onlinePaidPoisha += payment.amountPoisha;
      } else if (payment.method === "pay_at_clinic") {
        payAtClinicCollectedPoisha += payment.amountPoisha;
      }
    }
    return { onlinePaidPoisha, payAtClinicCollectedPoisha };
  }

  async getPlatformCompletedRefundTotal(): Promise<number> {
    return this.refunds
      .filter(
        (refund) =>
          refund.currency === CURRENCY_CODE && refund.status === "completed",
      )
      .reduce((sum, refund) => sum + refund.amountPoisha, 0);
  }

  async getUserCountsByRole(): Promise<UserRoleCountRow[]> {
    const grouped = new Map<UserRole, UserRoleCountRow>();
    for (const user of this.users) {
      const row = grouped.get(user.role) ?? {
        role: user.role,
        count: 0,
        activeCount: 0,
        suspendedCount: 0,
      };
      row.count += 1;
      if (user.status === "active") {
        row.activeCount += 1;
      } else if (user.status === "suspended") {
        row.suspendedCount += 1;
      }
      grouped.set(user.role, row);
    }
    return [...grouped.values()];
  }

  async getActiveAppointmentCountsByStatus(): Promise<
    AppointmentStatusCountRow[]
  > {
    const grouped = new Map<AppointmentStatus, number>();
    for (const appointment of this.appointments) {
      if (!ACTIVE_APPOINTMENT_STATUS_SET.has(appointment.status)) {
        continue;
      }
      grouped.set(
        appointment.status,
        (grouped.get(appointment.status) ?? 0) + 1,
      );
    }
    return [...grouped.entries()].map(([status, count]) => ({
      status,
      count,
    }));
  }

  async getTopDepartments(limit: number): Promise<TopDepartmentRow[]> {
    const grouped = new Map<string, TopDepartmentRow>();
    for (const appointment of this.appointments) {
      const row = grouped.get(appointment.departmentId) ?? {
        departmentId: appointment.departmentId,
        name: null,
        slug: null,
        totalAppointments: 0,
        completedAppointments: 0,
        activeAppointments: 0,
        cancelledAppointments: 0,
      };
      row.totalAppointments += 1;
      if (appointment.status === "completed") {
        row.completedAppointments += 1;
      } else if (appointment.status === "cancelled") {
        row.cancelledAppointments += 1;
      } else if (ACTIVE_APPOINTMENT_STATUS_SET.has(appointment.status)) {
        row.activeAppointments += 1;
      }
      grouped.set(appointment.departmentId, row);
    }
    const departments = new Map(
      this.departments.map((department) => [department.id, department]),
    );
    const rows = [...grouped.values()].map((row) => {
      const department = departments.get(row.departmentId);
      return {
        ...row,
        name: department?.name ?? null,
        slug: department?.slug ?? null,
      };
    });
    rows.sort(
      (left, right) =>
        right.totalAppointments - left.totalAppointments ||
        right.completedAppointments - left.completedAppointments ||
        (left.name ?? "").localeCompare(right.name ?? "") ||
        left.departmentId.localeCompare(right.departmentId),
    );
    return rows.slice(0, Math.max(0, limit));
  }
}
