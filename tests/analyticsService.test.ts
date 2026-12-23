import { describe, expect, it } from "vitest";

import { AnalyticsService } from "../src/analytics/analyticsService.js";
import type { AppointmentRecord } from "../src/appointments/appointmentRepository.js";
import type { PaymentRecord } from "../src/payments/paymentRepository.js";
import type { RefundRecord } from "../src/refunds/refundRepository.js";
import type { ReviewRecord } from "../src/reviews/reviewRepository.js";
import { InMemoryAnalyticsRepository } from "./helpers/inMemoryAnalyticsRepository.js";

const OPERATOR_ID = "660000000000000000000001";
const OTHER_OPERATOR_ID = "660000000000000000000009";
const PATIENT_ID = "660000000000000000000004";
const CLINIC_ID = "660000000000000000000010";
const DEPARTMENT_ID = "660000000000000000000011";
const NOW = new Date("2026-09-10T12:00:00.000Z");

function appointment(
  overrides: Partial<AppointmentRecord> & { id: string },
): AppointmentRecord {
  const createdAt = overrides.createdAt ?? NOW;
  return {
    patientId: PATIENT_ID,
    operatorId: OPERATOR_ID,
    clinicId: CLINIC_ID,
    departmentId: DEPARTMENT_ID,
    slotId: "670000000000000000000001",
    mode: "online",
    status: "completed",
    attendance: "not_marked",
    startsAt: NOW,
    endsAt: new Date(NOW.getTime() + 30 * 60_000),
    consultationFeePoisha: 50_000,
    ...overrides,
    createdAt,
    updatedAt: overrides.updatedAt ?? createdAt,
  };
}

function payment(
  overrides: Partial<PaymentRecord> & { id: string },
): PaymentRecord {
  return {
    appointmentId: "680000000000000000000001",
    patientId: PATIENT_ID,
    operatorId: OPERATOR_ID,
    amountPoisha: 100_000,
    currency: "BDT",
    method: "sslcommerz",
    status: "paid",
    refundedAmountPoisha: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function refund(
  overrides: Partial<RefundRecord> & { id: string },
): RefundRecord {
  return {
    paymentId: "680000000000000000000001",
    appointmentId: "690000000000000000000001",
    patientId: PATIENT_ID,
    operatorId: OPERATOR_ID,
    amountPoisha: 10_000,
    currency: "BDT",
    idempotencyKey: `refund-${overrides.id}`,
    status: "completed",
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function review(overrides: Partial<ReviewRecord> & { id: string }): ReviewRecord {
  return {
    appointmentId: "690000000000000000000001",
    patientId: PATIENT_ID,
    operatorId: OPERATOR_ID,
    clinicId: CLINIC_ID,
    rating: 5,
    status: "approved",
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe("AnalyticsService", () => {
  it("computes gross collections, separate refunds, net, monthly volumes, and eligible rating", async () => {
    const appointments: AppointmentRecord[] = [
      // Created 2026-07-31 18:30 UTC = 2026-08-01 00:30 Asia/Dhaka.
      appointment({
        id: "a1",
        createdAt: new Date("2026-07-31T18:30:00.000Z"),
        status: "completed",
        // Completed 2026-08-31 17:59:59 UTC = 2026-08-31 23:59:59 Asia/Dhaka.
        completedAt: new Date("2026-08-31T17:59:59.000Z"),
      }),
      // Created 2026-08-31 18:10 UTC = 2026-09-01 00:10 Asia/Dhaka.
      appointment({
        id: "a2",
        createdAt: new Date("2026-08-31T18:10:00.000Z"),
        status: "completed",
        // Completed 2026-08-31 18:00 UTC = 2026-09-01 00:00 Asia/Dhaka.
        completedAt: new Date("2026-08-31T18:00:00.000Z"),
      }),
      // Created 2026-06-30 18:00 UTC = 2026-07-01 00:00 Asia/Dhaka.
      appointment({
        id: "a3",
        createdAt: new Date("2026-06-30T18:00:00.000Z"),
        status: "cancelled",
        completedAt: undefined,
      }),
      appointment({
        id: "a4",
        status: "pending",
        createdAt: new Date("2026-08-10T00:00:00.000Z"),
      }),
      appointment({
        id: "a-other",
        operatorId: OTHER_OPERATOR_ID,
        status: "completed",
        createdAt: new Date("2026-08-10T00:00:00.000Z"),
        completedAt: new Date("2026-08-11T00:00:00.000Z"),
      }),
    ];

    const payments: PaymentRecord[] = [
      payment({ id: "p1", amountPoisha: 100_000 }),
      payment({
        id: "p2",
        amountPoisha: 50_000,
        status: "partially_refunded",
        refundedAmountPoisha: 10_000,
      }),
      // Gross still includes the full verified amount; refunds are separate.
      payment({
        id: "p3",
        amountPoisha: 30_000,
        status: "refunded",
        refundedAmountPoisha: 30_000,
      }),
      payment({ id: "p4", amountPoisha: 9_999, status: "pending" }),
      payment({ id: "p5", amountPoisha: 8_888, status: "failed" }),
      payment({ id: "p6", amountPoisha: 7_777, status: "cancelled" }),
      // Recorded Pay-at-Clinic collection is included regardless of booking status.
      payment({
        id: "p7",
        amountPoisha: 20_000,
        method: "pay_at_clinic",
        appointmentId: "a-cancelled",
      }),
      payment({
        id: "p8",
        amountPoisha: 5_000,
        method: "pay_at_clinic",
        status: "pending",
      }),
      payment({ id: "p-other", operatorId: OTHER_OPERATOR_ID, amountPoisha: 400_000 }),
    ];

    const refunds: RefundRecord[] = [
      refund({ id: "r1", amountPoisha: 15_000 }),
      refund({ id: "r2", amountPoisha: 5_000, status: "completed" }),
      refund({ id: "r3", amountPoisha: 7_000, status: "pending" }),
      refund({ id: "r4", amountPoisha: 3_000, status: "failed" }),
      refund({ id: "r-other", operatorId: OTHER_OPERATOR_ID, amountPoisha: 9_000 }),
    ];

    const reviews: ReviewRecord[] = [
      review({ id: "rv1", appointmentId: "a1", rating: 5 }),
      review({ id: "rv2", appointmentId: "a2", rating: 4 }),
      // Pending, rejected, and non-completed appointment reviews are excluded.
      review({ id: "rv3", appointmentId: "a3", rating: 1, status: "approved" }),
      review({ id: "rv4", appointmentId: "a4", rating: 1, status: "pending" }),
      review({ id: "rv5", appointmentId: "a4", rating: 1, status: "rejected" }),
      review({
        id: "rv-other",
        appointmentId: "a-other",
        operatorId: OTHER_OPERATOR_ID,
        rating: 1,
      }),
      // Duplicate records for one appointment must still count only once.
      review({ id: "rv2-duplicate", appointmentId: "a2", rating: 2 }),
    ];

    const service = new AnalyticsService({
      repository: new InMemoryAnalyticsRepository({
        appointments,
        payments,
        refunds,
        reviews,
      }),
      now: () => NOW,
    });
    const analytics = await service.getOperatorAnalytics(OPERATOR_ID);

    expect(analytics).toMatchObject({
      operatorId: OPERATOR_ID,
      generatedAt: NOW.toISOString(),
      timezone: "Asia/Dhaka",
      currency: "BDT",
    });
    expect(analytics.collections).toMatchObject({
      grossPoisha: 200_000,
      onlinePaidPoisha: 180_000,
      payAtClinicCollectedPoisha: 20_000,
      refundsPoisha: 20_000,
      netPoisha: 180_000,
    });
    expect(analytics.collections.gross).toEqual({
      poisha: 200_000,
      currency: "BDT",
      amount: "2,000.00",
      display: "BDT 2,000.00",
    });
    expect(analytics.collections.net.display).toBe("BDT 1,800.00");

    expect(analytics.appointments.byBookingMonth).toEqual([
      {
        month: "2026-07",
        total: 1,
        byStatus: {
          pending: 0,
          confirmed: 0,
          in_progress: 0,
          completed: 0,
          cancelled: 1,
        },
      },
      {
        month: "2026-08",
        total: 2,
        byStatus: {
          pending: 1,
          confirmed: 0,
          in_progress: 0,
          completed: 1,
          cancelled: 0,
        },
      },
      {
        month: "2026-09",
        total: 1,
        byStatus: {
          pending: 0,
          confirmed: 0,
          in_progress: 0,
          completed: 1,
          cancelled: 0,
        },
      },
    ]);
    expect(analytics.appointments.byCompletedMonth).toEqual([
      { month: "2026-08", completed: 1 },
      { month: "2026-09", completed: 1 },
    ]);
    expect(analytics.rating).toEqual({
      averageRating: 4.5,
      reviewCount: 2,
      eligibility: "approved reviews for completed appointments only",
    });
  });

  it("returns zero totals and null rating for an operator without activity", async () => {
    const service = new AnalyticsService({
      repository: new InMemoryAnalyticsRepository({
        appointments: [],
        payments: [],
        refunds: [],
        reviews: [],
      }),
      now: () => NOW,
    });
    const analytics = await service.getOperatorAnalytics(OPERATOR_ID);
    expect(analytics.collections).toMatchObject({
      grossPoisha: 0,
      onlinePaidPoisha: 0,
      payAtClinicCollectedPoisha: 0,
      refundsPoisha: 0,
      netPoisha: 0,
    });
    expect(analytics.collections.gross.display).toBe("BDT 0.00");
    expect(analytics.appointments).toEqual({
      byBookingMonth: [],
      byCompletedMonth: [],
    });
    expect(analytics.rating).toEqual({
      averageRating: null,
      reviewCount: 0,
      eligibility: "approved reviews for completed appointments only",
    });
  });

  it("computes platform-wide admin analytics from payments, refunds, users, appointments, and departments", async () => {
    const appointments: AppointmentRecord[] = [
      // Cardiology: 3 total (1 completed, 1 pending, 1 cancelled)
      appointment({ id: "ad-1", departmentId: "d-cardio", status: "completed" }),
      appointment({ id: "ad-2", departmentId: "d-cardio", status: "pending" }),
      appointment({ id: "ad-3", departmentId: "d-cardio", status: "cancelled" }),
      // Neurology: 2 total (1 completed, 1 confirmed)
      appointment({ id: "ad-4", departmentId: "d-neuro", status: "completed" }),
      appointment({ id: "ad-5", departmentId: "d-neuro", status: "confirmed" }),
      // Pediatrics: 1 in_progress (0 completed)
      appointment({ id: "ad-6", departmentId: "d-peds", status: "in_progress" }),
      // Orthopedics: 1 completed (tie-break above Pediatrics)
      appointment({ id: "ad-7", departmentId: "d-ortho", status: "completed" }),
      appointment({
        id: "ad-other",
        operatorId: OTHER_OPERATOR_ID,
        departmentId: "d-cardio",
        status: "confirmed",
      }),
    ];
    const payments: PaymentRecord[] = [
      payment({ id: "ap-1", operatorId: OPERATOR_ID, amountPoisha: 100_000 }),
      payment({
        id: "ap-2",
        operatorId: OTHER_OPERATOR_ID,
        amountPoisha: 50_000,
        method: "sslcommerz",
        status: "paid",
      }),
      payment({
        id: "ap-3",
        operatorId: OPERATOR_ID,
        amountPoisha: 40_000,
        method: "stripe",
        status: "partially_refunded",
        refundedAmountPoisha: 10_000,
      }),
      payment({
        id: "ap-4",
        operatorId: OTHER_OPERATOR_ID,
        amountPoisha: 30_000,
        method: "pay_at_clinic",
        status: "refunded",
        refundedAmountPoisha: 30_000,
      }),
      payment({ id: "ap-5", amountPoisha: 9_999, status: "pending" }),
      payment({
        id: "ap-6",
        amountPoisha: 8_888,
        method: "pay_at_clinic",
        status: "failed",
      }),
      payment({ id: "ap-7", amountPoisha: 7_777, status: "cancelled" }),
    ];
    const refunds: RefundRecord[] = [
      refund({ id: "ar-1", amountPoisha: 15_000, status: "completed" }),
      refund({
        id: "ar-2",
        operatorId: OTHER_OPERATOR_ID,
        amountPoisha: 5_000,
        status: "completed",
      }),
      refund({ id: "ar-3", amountPoisha: 7_000, status: "pending" }),
      refund({ id: "ar-4", amountPoisha: 3_000, status: "failed" }),
    ];

    const service = new AnalyticsService({
      repository: new InMemoryAnalyticsRepository({
        appointments,
        payments,
        refunds,
        reviews: [],
        users: [
          { id: "u-1", role: "admin", status: "active" },
          { id: "u-2", role: "admin", status: "suspended" },
          { id: "u-3", role: "operator", status: "active" },
          { id: "u-4", role: "operator", status: "active" },
          { id: "u-5", role: "operator", status: "suspended" },
          { id: "u-6", role: "patient", status: "active" },
          { id: "u-7", role: "patient", status: "active" },
          { id: "u-8", role: "patient", status: "active" },
        ],
        departments: [
          { id: "d-cardio", name: "Cardiology", slug: "cardiology" },
          { id: "d-neuro", name: "Neurology", slug: "neurology" },
          { id: "d-peds", name: "Pediatrics", slug: "pediatrics" },
          { id: "d-ortho", name: "Orthopedics", slug: "orthopedics" },
        ],
      }),
      now: () => NOW,
    });

    const analytics = await service.getAdminAnalytics();

    expect(analytics).toMatchObject({
      generatedAt: NOW.toISOString(),
      timezone: "Asia/Dhaka",
      currency: "BDT",
    });
    expect(analytics.revenue).toMatchObject({
      grossPoisha: 220_000,
      onlinePaidPoisha: 190_000,
      payAtClinicCollectedPoisha: 30_000,
      refundsPoisha: 20_000,
      netPoisha: 200_000,
    });
    expect(analytics.revenue.gross.display).toBe("BDT 2,200.00");
    expect(analytics.revenue.net.display).toBe("BDT 2,000.00");
    expect(analytics.users).toEqual({
      total: 8,
      active: 6,
      suspended: 2,
      byRole: { admin: 2, operator: 3, patient: 3 },
    });
    expect(analytics.appointments).toEqual({
      active: {
        total: 4,
        byStatus: { pending: 1, confirmed: 2, in_progress: 1 },
      },
    });
    expect(analytics.topDepartments).toEqual([
      {
        departmentId: "d-cardio",
        name: "Cardiology",
        slug: "cardiology",
        totalAppointments: 4,
        completedAppointments: 1,
        activeAppointments: 2,
        cancelledAppointments: 1,
      },
      {
        departmentId: "d-neuro",
        name: "Neurology",
        slug: "neurology",
        totalAppointments: 2,
        completedAppointments: 1,
        activeAppointments: 1,
        cancelledAppointments: 0,
      },
      {
        departmentId: "d-ortho",
        name: "Orthopedics",
        slug: "orthopedics",
        totalAppointments: 1,
        completedAppointments: 1,
        activeAppointments: 0,
        cancelledAppointments: 0,
      },
      {
        departmentId: "d-peds",
        name: "Pediatrics",
        slug: "pediatrics",
        totalAppointments: 1,
        completedAppointments: 0,
        activeAppointments: 1,
        cancelledAppointments: 0,
      },
    ]);
  });

  it("returns zero admin analytics when the platform has no records", async () => {
    const service = new AnalyticsService({
      repository: new InMemoryAnalyticsRepository({
        appointments: [],
        payments: [],
        refunds: [],
        reviews: [],
      }),
      now: () => NOW,
    });

    const analytics = await service.getAdminAnalytics();
    expect(analytics.revenue).toMatchObject({
      grossPoisha: 0,
      onlinePaidPoisha: 0,
      payAtClinicCollectedPoisha: 0,
      refundsPoisha: 0,
      netPoisha: 0,
    });
    expect(analytics.revenue.gross.display).toBe("BDT 0.00");
    expect(analytics.users).toEqual({
      total: 0,
      active: 0,
      suspended: 0,
      byRole: { admin: 0, operator: 0, patient: 0 },
    });
    expect(analytics.appointments).toEqual({
      active: {
        total: 0,
        byStatus: { pending: 0, confirmed: 0, in_progress: 0 },
      },
    });
    expect(analytics.topDepartments).toEqual([]);
  });
});
