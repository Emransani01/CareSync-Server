import { isValidPoisha } from "../models/shared/money.js";
import {
  APPOINTMENT_STATUSES,
  USER_ROLES,
  type AppointmentStatus,
  type UserRole,
} from "../models/shared/enums.js";
import { roundRating } from "../reviews/reviewDtos.js";
import { toMoneyDto, type MoneyPresentationDto } from "../scheduling/schedulingDtos.js";
import { DEFAULT_SCHEDULING_TIMEZONE } from "../scheduling/time.js";
import type {
  AnalyticsRepository,
  BookingMonthStatusRow,
} from "./analyticsRepository.js";
import type {
  ActiveAppointmentStatus,
  AdminAnalyticsDto,
  MonthlyAppointmentVolumeDto,
  OperatorAnalyticsDto,
} from "./analyticsDtos.js";

export const TOP_DEPARTMENTS_LIMIT = 5;

export interface AnalyticsServiceDependencies {
  repository: AnalyticsRepository;
  now?: () => Date;
}

function emptyStatusCounts(): Record<AppointmentStatus, number> {
  return {
    pending: 0,
    confirmed: 0,
    in_progress: 0,
    completed: 0,
    cancelled: 0,
  };
}

function buildBookingMonths(
  rows: readonly BookingMonthStatusRow[],
): MonthlyAppointmentVolumeDto[] {
  const months = new Map<string, Record<AppointmentStatus, number>>();
  for (const row of rows) {
    if (!APPOINTMENT_STATUSES.includes(row.status)) {
      continue;
    }
    const counts = months.get(row.month) ?? emptyStatusCounts();
    counts[row.status] += row.count;
    months.set(row.month, counts);
  }
  return [...months.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([month, byStatus]) => ({
      month,
      total: Object.values(byStatus).reduce((sum, count) => sum + count, 0),
      byStatus,
    }));
}

function assertSafeTotal(value: number, label: string): number {
  if (!isValidPoisha(value)) {
    throw new Error(`Analytics ${label} is not a safe poisha amount.`);
  }
  return value;
}

function toNetMoneyDto(netPoisha: number): MoneyPresentationDto {
  return netPoisha >= 0
    ? toMoneyDto(netPoisha)
    : {
        poisha: netPoisha,
        currency: "BDT",
        amount: `-${toMoneyDto(-netPoisha).amount}`,
        display: `-BDT ${toMoneyDto(-netPoisha).amount}`,
      };
}

export class AnalyticsService {
  private readonly repository: AnalyticsRepository;
  private readonly now: () => Date;

  constructor(dependencies: AnalyticsServiceDependencies) {
    this.repository = dependencies.repository;
    this.now = dependencies.now ?? (() => new Date());
  }

  async getOperatorAnalytics(operatorId: string): Promise<OperatorAnalyticsDto> {
    const [
      paymentSummary,
      refundsPoisha,
      bookingRows,
      completedRows,
      rating,
    ] = await Promise.all([
      this.repository.getPaymentCollectionSummary(operatorId),
      this.repository.getCompletedRefundTotal(operatorId),
      this.repository.getBookingVolumeByMonth(operatorId),
      this.repository.getCompletedVolumeByMonth(operatorId),
      this.repository.getEligibleRating(operatorId),
    ]);

    const onlinePaidPoisha = assertSafeTotal(
      paymentSummary.onlinePaidPoisha,
      "online paid",
    );
    const payAtClinicCollectedPoisha = assertSafeTotal(
      paymentSummary.payAtClinicCollectedPoisha,
      "pay-at-clinic collected",
    );
    const refundsTotalPoisha = assertSafeTotal(refundsPoisha, "refunds");
    const grossPoisha = assertSafeTotal(
      onlinePaidPoisha + payAtClinicCollectedPoisha,
      "gross",
    );
    const netPoisha = grossPoisha - refundsTotalPoisha;

    const byCompletedMonth = completedRows
      .map((row) => ({ month: row.month, completed: row.count }))
      .sort((left, right) => left.month.localeCompare(right.month));

    return {
      operatorId,
      generatedAt: this.now().toISOString(),
      timezone: DEFAULT_SCHEDULING_TIMEZONE,
      currency: "BDT",
      collections: {
        grossPoisha,
        onlinePaidPoisha,
        payAtClinicCollectedPoisha,
        refundsPoisha: refundsTotalPoisha,
        netPoisha,
        gross: toMoneyDto(grossPoisha),
        onlinePaid: toMoneyDto(onlinePaidPoisha),
        payAtClinicCollected: toMoneyDto(payAtClinicCollectedPoisha),
        refunds: toMoneyDto(refundsTotalPoisha),
        net: toNetMoneyDto(netPoisha),
      },
      appointments: {
        byBookingMonth: buildBookingMonths(bookingRows),
        byCompletedMonth,
      },
      rating: {
        averageRating:
          rating.averageRating === null
            ? null
            : roundRating(rating.averageRating),
        reviewCount: rating.reviewCount,
        eligibility: "approved reviews for completed appointments only",
      },
    };
  }

  async getAdminAnalytics(): Promise<AdminAnalyticsDto> {
    const [
      paymentSummary,
      refundsPoisha,
      userRows,
      activeAppointmentRows,
      topDepartments,
    ] = await Promise.all([
      this.repository.getPlatformPaymentSummary(),
      this.repository.getPlatformCompletedRefundTotal(),
      this.repository.getUserCountsByRole(),
      this.repository.getActiveAppointmentCountsByStatus(),
      this.repository.getTopDepartments(TOP_DEPARTMENTS_LIMIT),
    ]);

    const onlinePaidPoisha = assertSafeTotal(
      paymentSummary.onlinePaidPoisha,
      "platform online paid",
    );
    const payAtClinicCollectedPoisha = assertSafeTotal(
      paymentSummary.payAtClinicCollectedPoisha,
      "platform pay-at-clinic collected",
    );
    const refundsTotalPoisha = assertSafeTotal(
      refundsPoisha,
      "platform refunds",
    );
    const grossPoisha = assertSafeTotal(
      onlinePaidPoisha + payAtClinicCollectedPoisha,
      "platform gross",
    );
    const netPoisha = grossPoisha - refundsTotalPoisha;

    const usersByRole: Record<UserRole, number> = {
      admin: 0,
      operator: 0,
      patient: 0,
    };
    let totalUsers = 0;
    let activeUsers = 0;
    let suspendedUsers = 0;
    for (const row of userRows) {
      if (!USER_ROLES.includes(row.role)) {
        continue;
      }
      usersByRole[row.role] += row.count;
      totalUsers += row.count;
      activeUsers += row.activeCount;
      suspendedUsers += row.suspendedCount;
    }

    const activeByStatus: Record<ActiveAppointmentStatus, number> = {
      pending: 0,
      confirmed: 0,
      in_progress: 0,
    };
    for (const row of activeAppointmentRows) {
      if (
        row.status === "pending" ||
        row.status === "confirmed" ||
        row.status === "in_progress"
      ) {
        activeByStatus[row.status] += row.count;
      }
    }
    const activeAppointmentsTotal = Object.values(activeByStatus).reduce(
      (sum, count) => sum + count,
      0,
    );

    return {
      generatedAt: this.now().toISOString(),
      timezone: DEFAULT_SCHEDULING_TIMEZONE,
      currency: "BDT",
      revenue: {
        grossPoisha,
        onlinePaidPoisha,
        payAtClinicCollectedPoisha,
        refundsPoisha: refundsTotalPoisha,
        netPoisha,
        gross: toMoneyDto(grossPoisha),
        onlinePaid: toMoneyDto(onlinePaidPoisha),
        payAtClinicCollected: toMoneyDto(payAtClinicCollectedPoisha),
        refunds: toMoneyDto(refundsTotalPoisha),
        net: toNetMoneyDto(netPoisha),
      },
      users: {
        total: totalUsers,
        active: activeUsers,
        suspended: suspendedUsers,
        byRole: usersByRole,
      },
      appointments: {
        active: {
          total: activeAppointmentsTotal,
          byStatus: activeByStatus,
        },
      },
      topDepartments: topDepartments.map((row) => ({
        departmentId: row.departmentId,
        name: row.name,
        slug: row.slug,
        totalAppointments: row.totalAppointments,
        completedAppointments: row.completedAppointments,
        activeAppointments: row.activeAppointments,
        cancelledAppointments: row.cancelledAppointments,
      })),
    };
  }
}
