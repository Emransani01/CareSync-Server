import { Types } from "mongoose";

import { Appointment } from "../models/Appointment.model.js";
import { Payment } from "../models/Payment.model.js";
import { Refund } from "../models/Refund.model.js";
import { Review } from "../models/Review.model.js";
import { User } from "../models/User.model.js";
import { COLLECTION_NAMES } from "../models/shared/collectionNames.js";
import { CURRENCY_CODE } from "../models/shared/money.js";
import {
  ACTIVE_APPOINTMENT_STATUSES,
  type AppointmentStatus,
  type PaymentMethod,
  type UserRole,
} from "../models/shared/enums.js";
import { DEFAULT_SCHEDULING_TIMEZONE } from "../scheduling/time.js";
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
} from "./analyticsRepository.js";

const OBJECT_ID_HEX_PATTERN = /^[a-f0-9]{24}$/i;
const PAID_PAYMENT_METHODS: readonly PaymentMethod[] = [
  "stripe",
  "sslcommerz",
  "pay_at_clinic",
];
const TOP_DEPARTMENTS_MAX_LIMIT = 50;

function isObjectIdHex(value: string): boolean {
  return OBJECT_ID_HEX_PATTERN.test(value);
}

function toObjectId(value: string): Types.ObjectId {
  return new Types.ObjectId(value);
}

const EMPTY_SUMMARY: PaymentCollectionSummary = {
  onlinePaidPoisha: 0,
  payAtClinicCollectedPoisha: 0,
};

interface PaymentMethodTotalRow {
  method: PaymentMethod;
  totalPoisha: number;
}

function summarizePaymentRows(
  rows: readonly PaymentMethodTotalRow[],
): PaymentCollectionSummary {
  let onlinePaidPoisha = 0;
  let payAtClinicCollectedPoisha = 0;
  for (const row of rows) {
    if (row.method === "stripe" || row.method === "sslcommerz") {
      // Legacy `sslcommerz` paid records remain part of online revenue.
      onlinePaidPoisha += row.totalPoisha;
    } else if (row.method === "pay_at_clinic") {
      payAtClinicCollectedPoisha = row.totalPoisha;
    }
  }
  return { onlinePaidPoisha, payAtClinicCollectedPoisha };
}

export function createMongooseAnalyticsRepository(): AnalyticsRepository {
  return {
    async getPaymentCollectionSummary(operatorId) {
      if (!isObjectIdHex(operatorId)) {
        return { ...EMPTY_SUMMARY };
      }
      const rows = await Payment.aggregate<PaymentMethodTotalRow>([
        {
          $match: {
            operatorId: toObjectId(operatorId),
            currency: CURRENCY_CODE,
            method: { $in: [...PAID_PAYMENT_METHODS] },
            status: { $in: [...PAID_PAYMENT_STATUSES] },
          },
        },
        {
          $group: {
            _id: "$method",
            totalPoisha: { $sum: "$amountPoisha" },
          },
        },
        {
          $project: {
            _id: 0,
            method: "$_id",
            totalPoisha: 1,
          },
        },
      ]).exec();
      return summarizePaymentRows(rows);
    },

    async getCompletedRefundTotal(operatorId) {
      if (!isObjectIdHex(operatorId)) {
        return 0;
      }
      const rows = await Refund.aggregate<{ totalPoisha: number }>([
        {
          $match: {
            operatorId: toObjectId(operatorId),
            currency: CURRENCY_CODE,
            status: "completed",
          },
        },
        {
          $group: {
            _id: null,
            totalPoisha: { $sum: "$amountPoisha" },
          },
        },
        {
          $project: {
            _id: 0,
            totalPoisha: 1,
          },
        },
      ]).exec();
      return rows[0]?.totalPoisha ?? 0;
    },

    async getBookingVolumeByMonth(operatorId) {
      if (!isObjectIdHex(operatorId)) {
        return [];
      }
      const rows = await Appointment.aggregate<{
        month: string;
        status: AppointmentStatus;
        count: number;
      }>([
        { $match: { operatorId: toObjectId(operatorId) } },
        {
          $group: {
            _id: {
              month: {
                $dateToString: {
                  format: "%Y-%m",
                  date: "$createdAt",
                  timezone: DEFAULT_SCHEDULING_TIMEZONE,
                },
              },
              status: "$status",
            },
            count: { $sum: 1 },
          },
        },
        {
          $project: {
            _id: 0,
            month: "$_id.month",
            status: "$_id.status",
            count: 1,
          },
        },
      ]).exec();
      return rows.map<BookingMonthStatusRow>((row) => ({
        month: row.month,
        status: row.status,
        count: row.count,
      }));
    },

    async getCompletedVolumeByMonth(operatorId) {
      if (!isObjectIdHex(operatorId)) {
        return [];
      }
      const rows = await Appointment.aggregate<{
        month: string;
        count: number;
      }>([
        {
          $match: {
            operatorId: toObjectId(operatorId),
            status: "completed",
            completedAt: { $type: "date" },
          },
        },
        {
          $group: {
            _id: {
              $dateToString: {
                format: "%Y-%m",
                date: "$completedAt",
                timezone: DEFAULT_SCHEDULING_TIMEZONE,
              },
            },
            count: { $sum: 1 },
          },
        },
        {
          $project: {
            _id: 0,
            month: "$_id",
            count: 1,
          },
        },
      ]).exec();
      return rows.map<CompletedMonthRow>((row) => ({
        month: row.month,
        count: row.count,
      }));
    },

    async getEligibleRating(operatorId): Promise<OperatorRatingRecord> {
      if (!isObjectIdHex(operatorId)) {
        return { averageRating: null, reviewCount: 0 };
      }
      const operatorObjectId = toObjectId(operatorId);
      const rows = await Review.aggregate<{
        averageRating: number;
        reviewCount: number;
      }>([
        { $match: { operatorId: operatorObjectId, status: "approved" } },
        {
          $lookup: {
            from: COLLECTION_NAMES.appointments,
            localField: "appointmentId",
            foreignField: "_id",
            as: "appointment",
          },
        },
        { $unwind: "$appointment" },
        {
          $match: {
            "appointment.status": "completed",
            "appointment.operatorId": operatorObjectId,
          },
        },
        // One review per appointment is a schema invariant; grouping by
        // appointmentId makes the aggregation robust even if stale data exists.
        {
          $group: {
            _id: "$appointmentId",
            rating: { $first: "$rating" },
          },
        },
        {
          $group: {
            _id: null,
            averageRating: { $avg: "$rating" },
            reviewCount: { $sum: 1 },
          },
        },
        {
          $project: {
            _id: 0,
            averageRating: 1,
            reviewCount: 1,
          },
        },
      ]).exec();
      const row = rows[0];
      if (!row) {
        return { averageRating: null, reviewCount: 0 };
      }
      return { averageRating: row.averageRating, reviewCount: row.reviewCount };
    },

    async getPlatformPaymentSummary() {
      const rows = await Payment.aggregate<PaymentMethodTotalRow>([
        {
          $match: {
            currency: CURRENCY_CODE,
            method: { $in: [...PAID_PAYMENT_METHODS] },
            status: { $in: [...PAID_PAYMENT_STATUSES] },
          },
        },
        {
          $group: {
            _id: "$method",
            totalPoisha: { $sum: "$amountPoisha" },
          },
        },
        {
          $project: {
            _id: 0,
            method: "$_id",
            totalPoisha: 1,
          },
        },
      ]).exec();
      return summarizePaymentRows(rows);
    },

    async getPlatformCompletedRefundTotal() {
      const rows = await Refund.aggregate<{ totalPoisha: number }>([
        {
          $match: {
            currency: CURRENCY_CODE,
            status: "completed",
          },
        },
        {
          $group: {
            _id: null,
            totalPoisha: { $sum: "$amountPoisha" },
          },
        },
        {
          $project: {
            _id: 0,
            totalPoisha: 1,
          },
        },
      ]).exec();
      return rows[0]?.totalPoisha ?? 0;
    },

    async getUserCountsByRole() {
      const rows = await User.aggregate<{
        role: UserRole;
        count: number;
        activeCount: number;
        suspendedCount: number;
      }>([
        {
          $group: {
            _id: "$role",
            count: { $sum: 1 },
            activeCount: {
              $sum: { $cond: [{ $eq: ["$status", "active"] }, 1, 0] },
            },
            suspendedCount: {
              $sum: { $cond: [{ $eq: ["$status", "suspended"] }, 1, 0] },
            },
          },
        },
        {
          $project: {
            _id: 0,
            role: "$_id",
            count: 1,
            activeCount: 1,
            suspendedCount: 1,
          },
        },
      ]).exec();
      return rows.map<UserRoleCountRow>((row) => ({
        role: row.role,
        count: row.count,
        activeCount: row.activeCount,
        suspendedCount: row.suspendedCount,
      }));
    },

    async getActiveAppointmentCountsByStatus() {
      const rows = await Appointment.aggregate<{
        status: AppointmentStatus;
        count: number;
      }>([
        {
          $match: {
            status: { $in: [...ACTIVE_APPOINTMENT_STATUSES] },
          },
        },
        {
          $group: {
            _id: "$status",
            count: { $sum: 1 },
          },
        },
        {
          $project: {
            _id: 0,
            status: "$_id",
            count: 1,
          },
        },
      ]).exec();
      return rows.map<AppointmentStatusCountRow>((row) => ({
        status: row.status,
        count: row.count,
      }));
    },

    async getTopDepartments(limit) {
      const safeLimit =
        Number.isInteger(limit) && limit > 0
          ? Math.min(limit, TOP_DEPARTMENTS_MAX_LIMIT)
          : 5;
      const rows = await Appointment.aggregate<{
        departmentId: Types.ObjectId;
        name: string | null;
        slug: string | null;
        totalAppointments: number;
        completedAppointments: number;
        activeAppointments: number;
        cancelledAppointments: number;
      }>([
        {
          $group: {
            _id: "$departmentId",
            totalAppointments: { $sum: 1 },
            completedAppointments: {
              $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] },
            },
            activeAppointments: {
              $sum: {
                $cond: [
                  { $in: ["$status", [...ACTIVE_APPOINTMENT_STATUSES]] },
                  1,
                  0,
                ],
              },
            },
            cancelledAppointments: {
              $sum: { $cond: [{ $eq: ["$status", "cancelled"] }, 1, 0] },
            },
          },
        },
        {
          $lookup: {
            from: COLLECTION_NAMES.departments,
            localField: "_id",
            foreignField: "_id",
            as: "department",
          },
        },
        {
          $unwind: {
            path: "$department",
            preserveNullAndEmptyArrays: true,
          },
        },
        {
          $project: {
            _id: 0,
            departmentId: "$_id",
            name: { $ifNull: ["$department.name", null] },
            slug: { $ifNull: ["$department.slug", null] },
            totalAppointments: 1,
            completedAppointments: 1,
            activeAppointments: 1,
            cancelledAppointments: 1,
          },
        },
        {
          $sort: {
            totalAppointments: -1,
            completedAppointments: -1,
            name: 1,
            departmentId: 1,
          },
        },
        { $limit: safeLimit },
      ]).exec();
      return rows.map<TopDepartmentRow>((row) => ({
        departmentId: row.departmentId.toString(),
        name: row.name ?? null,
        slug: row.slug ?? null,
        totalAppointments: row.totalAppointments,
        completedAppointments: row.completedAppointments,
        activeAppointments: row.activeAppointments,
        cancelledAppointments: row.cancelledAppointments,
      }));
    },
  };
}
