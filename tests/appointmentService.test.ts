import { Types } from "mongoose";
import { beforeEach, describe, expect, it } from "vitest";

import { AppointmentService } from "../src/appointments/appointmentService.js";
import { ScheduleLockService } from "../src/scheduling/scheduleLockService.js";
import { AppError } from "../src/utils/appError.js";
import { InMemoryAppointmentRepository } from "./helpers/inMemoryAppointmentRepository.js";
import { InMemorySchedulingRepository } from "./helpers/inMemorySchedulingRepository.js";

const NOW = new Date("2026-08-01T10:00:00.000Z");
const MONDAY_0900 = new Date("2026-08-03T03:00:00.000Z");
const MONDAY_0930 = new Date("2026-08-03T03:30:00.000Z");
const MONDAY_1000 = new Date("2026-08-03T04:00:00.000Z");
const TUESDAY_0900 = new Date("2026-08-04T03:00:00.000Z");
const TUESDAY_0930 = new Date("2026-08-04T03:30:00.000Z");

interface TestContext {
  scheduling: InMemorySchedulingRepository;
  repository: InMemoryAppointmentRepository;
  lockService: ScheduleLockService;
  service: AppointmentService;
  setNow: (date: Date) => void;
  operatorId: string;
  otherOperatorId: string;
  unverifiedOperatorId: string;
  patientId: string;
  otherPatientId: string;
  adminId: string;
  clinicId: string;
  departmentId: string;
  pendingClinicId: string;
  addSlot: (input: {
    operatorId?: string;
    clinicId?: string;
    startsAt: Date;
    endsAt: Date;
    feePoisha?: number;
    mode?: "online" | "in_person";
  }) => string;
}

function buildContext(): TestContext {
  let currentNow = NOW;
  const now = () => currentNow;
  const scheduling = new InMemorySchedulingRepository(now);
  const departmentId = scheduling.addDepartment({
    name: "Cardiology",
    slug: "cardiology",
  });
  const clinicId = scheduling.addClinic({
    name: "Synthetic Verified Clinic",
    city: "Dhaka",
    address: "1 Synthetic Road",
    verificationStatus: "verified",
  });
  const pendingClinicId = scheduling.addClinic({
    name: "Synthetic Pending Clinic",
    city: "Dhaka",
    address: "2 Synthetic Road",
    verificationStatus: "pending",
  });

  const operatorId = "660000000000000000000001";
  const otherOperatorId = "660000000000000000000002";
  const unverifiedOperatorId = "660000000000000000000003";
  const patientId = "660000000000000000000004";
  const otherPatientId = "660000000000000000000005";
  const adminId = "660000000000000000000006";

  for (const id of [operatorId, otherOperatorId]) {
    scheduling.addAccount({
      id,
      name: `Synthetic Operator ${id}`,
      role: "operator",
      status: "active",
    });
    scheduling.addProfile({
      userId: id,
      departmentId,
      clinicIds: [clinicId],
      verificationStatus: "verified",
    });
  }
  scheduling.addAccount({
    id: unverifiedOperatorId,
    name: "Synthetic Pending Operator",
    role: "operator",
    status: "active",
  });
  scheduling.addProfile({
    userId: unverifiedOperatorId,
    departmentId,
    clinicIds: [clinicId],
    verificationStatus: "pending",
  });
  scheduling.addAccount({
    id: patientId,
    name: "Synthetic Patient",
    role: "patient",
    status: "active",
  });
  scheduling.addAccount({
    id: otherPatientId,
    name: "Synthetic Other Patient",
    role: "patient",
    status: "active",
  });
  scheduling.addAccount({
    id: adminId,
    name: "Synthetic Admin",
    role: "admin",
    status: "active",
  });

  const repository = new InMemoryAppointmentRepository(scheduling, now);
  const lockService = new ScheduleLockService({ repository: scheduling, now });
  const service = new AppointmentService({ repository, lockService, now });

  let slotSequence = 0;
  const addSlot: TestContext["addSlot"] = (input) => {
    slotSequence += 1;
    const id = `67000000000000000000${String(slotSequence).padStart(4, "0")}`;
    scheduling.slots.push({
      id,
      operatorId: input.operatorId ?? operatorId,
      clinicId: input.clinicId ?? clinicId,
      departmentId,
      availabilityRuleId: "680000000000000000000001",
      startsAt: new Date(input.startsAt),
      endsAt: new Date(input.endsAt),
      mode: input.mode ?? "online",
      feePoisha: input.feePoisha ?? 150_000,
      status: "available",
      createdAt: NOW,
      updatedAt: NOW,
    });
    return id;
  };

  return {
    scheduling,
    repository,
    lockService,
    service,
    setNow: (date) => {
      currentNow = date;
    },
    operatorId,
    otherOperatorId,
    unverifiedOperatorId,
    patientId,
    otherPatientId,
    adminId,
    clinicId,
    departmentId,
    pendingClinicId,
    addSlot,
  };
}

async function expectAppError(
  promise: Promise<unknown>,
  statusCode: number,
  code: string,
): Promise<AppError> {
  const caught = await promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(caught).toBeInstanceOf(AppError);
  const appError = caught as AppError;
  expect(appError.statusCode).toBe(statusCode);
  expect(appError.code).toBe(code);
  return appError;
}

describe("AppointmentService booking", () => {
  let context: TestContext;
  let slotId: string;

  beforeEach(() => {
    context = buildContext();
    slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
      feePoisha: 150_050,
    });
  });

  it("creates an online booking with an exact 10-minute hold and immutable snapshot", async () => {
    const appointment = await context.service.createAppointment(
      context.patientId,
      { slotId, paymentMethod: "sslcommerz" },
    );
    const expectedHold = new Date(NOW.getTime() + 10 * 60 * 1000);

    expect(appointment).toMatchObject({
      patientId: context.patientId,
      operatorId: context.operatorId,
      clinicId: context.clinicId,
      departmentId: context.departmentId,
      slotId,
      mode: "online",
      status: "pending",
      bookingType: "online",
      startsAt: MONDAY_0900.toISOString(),
      endsAt: MONDAY_0930.toISOString(),
      startsAtDhaka: "2026-08-03T09:00:00+06:00",
      endsAtDhaka: "2026-08-03T09:30:00+06:00",
      dateDhaka: "2026-08-03",
      consultationFeePoisha: 150_050,
      consultationFee: {
        poisha: 150_050,
        currency: "BDT",
        amount: "1,500.50",
        display: "BDT 1,500.50",
      },
      holdExpiresAt: expectedHold.toISOString(),
      holdExpiresAtDhaka: "2026-08-01T16:10:00+06:00",
    });
    const slot = context.scheduling.slots.find((entry) => entry.id === slotId);
    expect(slot?.status).toBe("held");
    expect(slot?.heldUntil?.toISOString()).toBe(expectedHold.toISOString());
    expect(context.scheduling.audits.map((audit) => audit.action)).toContain(
      "appointment.created",
    );

    // Repricing the slot afterwards does not mutate the booking snapshot.
    if (slot) {
      slot.feePoisha = 999_999;
      slot.startsAt = new Date("2026-08-03T05:00:00.000Z");
    }
    const reloaded = await context.service.getAppointmentForActor(
      context.patientId,
      "patient",
      appointment.id,
    );
    expect(reloaded.consultationFeePoisha).toBe(150_050);
    expect(reloaded.startsAt).toBe(MONDAY_0900.toISOString());
  });

  it("creates a Pay-at-Clinic booking without an online hold, already occupying the slot", async () => {
    const appointment = await context.service.createAppointment(
      context.patientId,
      { slotId, paymentMethod: "pay_at_clinic" },
    );
    expect(appointment.status).toBe("pending");
    expect(appointment.bookingType).toBe("pay_at_clinic");
    expect(appointment.holdExpiresAt).toBeUndefined();
    const slot = context.scheduling.slots.find((entry) => entry.id === slotId);
    expect(slot?.status).toBe("booked");
    expect(slot?.heldUntil).toBeUndefined();
  });

  it("rejects missing, past, unverified, unassociated, and occupied slots", async () => {
    await expectAppError(
      context.service.createAppointment(context.patientId, {
        slotId: "670000000000000000000999",
        paymentMethod: "pay_at_clinic",
      }),
      404,
      "RESOURCE_NOT_FOUND",
    );
    await expectAppError(
      context.service.createAppointment(context.patientId, {
        slotId,
        paymentMethod: "card",
      }),
      400,
      "VALIDATION_ERROR",
    );

    const pastSlot = context.addSlot({
      startsAt: new Date("2026-07-31T03:00:00.000Z"),
      endsAt: new Date("2026-07-31T03:30:00.000Z"),
    });
    await expectAppError(
      context.service.createAppointment(context.patientId, {
        slotId: pastSlot,
        paymentMethod: "pay_at_clinic",
      }),
      409,
      "SLOT_NOT_AVAILABLE",
    );

    const pendingOperatorSlot = context.addSlot({
      operatorId: context.unverifiedOperatorId,
      startsAt: MONDAY_1000,
      endsAt: new Date("2026-08-03T04:30:00.000Z"),
    });
    await expectAppError(
      context.service.createAppointment(context.patientId, {
        slotId: pendingOperatorSlot,
        paymentMethod: "pay_at_clinic",
      }),
      409,
      "SLOT_NOT_AVAILABLE",
    );

    const pendingClinicSlot = context.addSlot({
      operatorId: context.otherOperatorId,
      clinicId: context.pendingClinicId,
      startsAt: MONDAY_1000,
      endsAt: new Date("2026-08-03T04:30:00.000Z"),
    });
    await expectAppError(
      context.service.createAppointment(context.patientId, {
        slotId: pendingClinicSlot,
        paymentMethod: "pay_at_clinic",
      }),
      409,
      "SLOT_NOT_AVAILABLE",
    );

    await context.service.createAppointment(context.patientId, {
      slotId,
      paymentMethod: "sslcommerz",
    });
    await expectAppError(
      context.service.createAppointment(context.otherPatientId, {
        slotId,
        paymentMethod: "pay_at_clinic",
      }),
      409,
      "SLOT_NOT_AVAILABLE",
    );
  });

  it("deduplicates retries by patient-scoped idempotency key and rejects key reuse with different input", async () => {
    const first = await context.service.createAppointment(context.patientId, {
      slotId,
      paymentMethod: "sslcommerz",
      idempotencyKey: "book-001",
    });
    const replay = await context.service.createAppointment(context.patientId, {
      slotId,
      paymentMethod: "sslcommerz",
      idempotencyKey: "book-001",
    });
    expect(replay.id).toBe(first.id);
    expect(context.repository.appointments).toHaveLength(1);

    await expectAppError(
      context.service.createAppointment(context.patientId, {
        slotId,
        paymentMethod: "pay_at_clinic",
        idempotencyKey: "book-001",
      }),
      409,
      "IDEMPOTENCY_CONFLICT",
    );
    expect(context.repository.appointments).toHaveLength(1);
  });

  it("serializes concurrent bookings for the same slot so only one succeeds", async () => {
    const results = await Promise.allSettled([
      context.service.createAppointment(context.patientId, {
        slotId,
        paymentMethod: "sslcommerz",
      }),
      context.service.createAppointment(context.otherPatientId, {
        slotId,
        paymentMethod: "pay_at_clinic",
      }),
    ]);
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    if (rejected[0]?.status === "rejected") {
      expect(rejected[0].reason).toBeInstanceOf(AppError);
      expect((rejected[0].reason as AppError).statusCode).toBe(409);
    }
    expect(context.repository.appointments).toHaveLength(1);
    expect(context.repository.appointments[0]?.status).toBe("pending");
  });
});

describe("AppointmentService lifecycle, ownership, and queue", () => {
  let context: TestContext;
  let slotId: string;

  beforeEach(() => {
    context = buildContext();
    slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
      feePoisha: 150_000,
    });
  });

  it("confirms an online booking on verified payment, then starts and completes it", async () => {
    const appointment = await context.service.createAppointment(
      context.patientId,
      { slotId, paymentMethod: "sslcommerz" },
    );
    // Unpaid online appointment cannot be started.
    await expectAppError(
      context.service.startAppointment(context.operatorId, appointment.id),
      409,
      "APPOINTMENT_INVALID_STATE",
    );
    // Complete before start is rejected.
    await expectAppError(
      context.service.completeAppointment(context.operatorId, appointment.id),
      409,
      "APPOINTMENT_INVALID_STATE",
    );

    context.setNow(new Date(NOW.getTime() + 5 * 60 * 1000));
    const confirmed = await context.service.confirmAfterPayment(appointment.id);
    expect(confirmed.status).toBe("confirmed");
    expect(confirmed.confirmedAt).toBe(
      new Date(NOW.getTime() + 5 * 60 * 1000).toISOString(),
    );
    const slot = context.scheduling.slots.find((entry) => entry.id === slotId);
    expect(slot?.status).toBe("booked");
    expect(slot?.heldUntil).toBeUndefined();

    // Idempotent confirmation is safe.
    const again = await context.service.confirmAfterPayment(appointment.id);
    expect(again.status).toBe("confirmed");

    const started = await context.service.startAppointment(
      context.operatorId,
      appointment.id,
    );
    expect(started.status).toBe("in_progress");
    expect(started.startedAt).toBeDefined();

    // Cannot start twice or cancel after starting.
    await expectAppError(
      context.service.startAppointment(context.operatorId, appointment.id),
      409,
      "APPOINTMENT_INVALID_STATE",
    );
    await expectAppError(
      context.service.cancelAppointment(
        context.patientId,
        "patient",
        appointment.id,
        {},
      ),
      409,
      "APPOINTMENT_NOT_CANCELLABLE",
    );

    const completed = await context.service.completeAppointment(
      context.operatorId,
      appointment.id,
    );
    expect(completed.status).toBe("completed");
    expect(completed.completedAt).toBeDefined();
    await expectAppError(
      context.service.completeAppointment(context.operatorId, appointment.id),
      409,
      "APPOINTMENT_INVALID_STATE",
    );
    await expectAppError(
      context.service.cancelAppointment(
        context.operatorId,
        "operator",
        appointment.id,
        {},
      ),
      409,
      "APPOINTMENT_NOT_CANCELLABLE",
    );
  });

  it("persists attendance explicitly and rejects unauthorized or invalid marks", async () => {
    const appointment = await context.service.createAppointment(
      context.patientId,
      { slotId, paymentMethod: "pay_at_clinic" },
    );
    expect(appointment.attendance).toBe("not_marked");
    expect(appointment.attendanceMarkedAt).toBeUndefined();
    expect(appointment.attendanceMarkedBy).toBeUndefined();

    // A different operator cannot see or mark this appointment.
    await expectAppError(
      context.service.markAttendance(context.otherOperatorId, appointment.id, {
        attendance: "present",
      }),
      404,
      "RESOURCE_NOT_FOUND",
    );
    // Only the explicit allowed values are accepted.
    for (const body of [
      {},
      { attendance: "waiting" },
      { attendance: "not_marked" },
      { attendance: "present", status: "completed" },
      { attendance: "present", operatorId: context.otherOperatorId },
    ]) {
      await expectAppError(
        context.service.markAttendance(
          context.operatorId,
          appointment.id,
          body,
        ),
        400,
        "VALIDATION_ERROR",
      );
    }

    const marked = await context.service.markAttendance(
      context.operatorId,
      appointment.id,
      { attendance: "present" },
    );
    expect(marked).toMatchObject({
      attendance: "present",
      attendanceMarkedBy: context.operatorId,
      status: "pending",
    });
    expect(marked.attendanceMarkedAt).toBeDefined();

    // Progress status changes never overwrite persisted attendance.
    const started = await context.service.startAppointment(
      context.operatorId,
      appointment.id,
    );
    expect(started.status).toBe("in_progress");
    expect(started.attendance).toBe("present");

    const corrected = await context.service.markAttendance(
      context.operatorId,
      appointment.id,
      { attendance: "absent" },
    );
    expect(corrected.attendance).toBe("absent");
    expect(corrected.status).toBe("in_progress");

    const completed = await context.service.completeAppointment(
      context.operatorId,
      appointment.id,
    );
    expect(completed.status).toBe("completed");
    expect(completed.attendance).toBe("absent");
  });

  it("rejects attendance marking for a cancelled appointment", async () => {
    const appointment = await context.service.createAppointment(
      context.patientId,
      { slotId, paymentMethod: "pay_at_clinic" },
    );
    await context.service.cancelAppointment(
      context.patientId,
      "patient",
      appointment.id,
      {},
    );
    await expectAppError(
      context.service.markAttendance(context.operatorId, appointment.id, {
        attendance: "present",
      }),
      409,
      "APPOINTMENT_INVALID_STATE",
    );
  });

  it("lets the operator start a Pay-at-Clinic pending appointment directly and exposes the queue", async () => {
    const payAtClinic = await context.service.createAppointment(
      context.patientId,
      { slotId, paymentMethod: "pay_at_clinic" },
    );
    const secondSlot = context.addSlot({
      startsAt: MONDAY_1000,
      endsAt: new Date("2026-08-03T04:30:00.000Z"),
    });
    const online = await context.service.createAppointment(
      context.otherPatientId,
      { slotId: secondSlot, paymentMethod: "sslcommerz" },
    );
    await context.service.confirmAfterPayment(online.id);

    await expectAppError(
      context.service.confirmAfterPayment(payAtClinic.id),
      409,
      "APPOINTMENT_NOT_CONFIRMABLE",
    );

    const queueBefore = await context.service.getOperatorQueue(
      context.operatorId,
      {},
    );
    expect(queueBefore.date).toBe("2026-08-01");
    expect(queueBefore.timezone).toBe("Asia/Dhaka");
    expect(queueBefore.items).toHaveLength(0);

    const mondayQueue = await context.service.getOperatorQueue(
      context.operatorId,
      { date: "2026-08-03" },
    );
    expect(mondayQueue.items.map((item) => item.id)).toEqual([
      payAtClinic.id,
      online.id,
    ]);
    expect(mondayQueue.items.map((item) => item.queuePosition)).toEqual([1, 2]);
    expect(
      mondayQueue.items.map((item) => ({
        bookingType: item.bookingType,
        attendance: item.attendance,
      })),
    ).toEqual([
      { bookingType: "pay_at_clinic", attendance: "not_marked" },
      { bookingType: "online", attendance: "not_marked" },
    ]);

    const started = await context.service.startAppointment(
      context.operatorId,
      payAtClinic.id,
    );
    expect(started.status).toBe("in_progress");
    const queueAfter = await context.service.getOperatorQueue(
      context.operatorId,
      { date: "2026-08-03" },
    );
    // Attendance is persisted independently of progress status.
    expect(
      queueAfter.items.find((item) => item.id === payAtClinic.id),
    ).toMatchObject({ attendance: "not_marked", queuePosition: 1 });

    const marked = await context.service.markAttendance(
      context.operatorId,
      payAtClinic.id,
      { attendance: "present" },
    );
    expect(marked.attendance).toBe("present");
    expect(marked.attendanceMarkedAt).toBeDefined();
    expect(marked.attendanceMarkedBy).toBe(context.operatorId);
    const queueMarked = await context.service.getOperatorQueue(
      context.operatorId,
      { date: "2026-08-03" },
    );
    expect(
      queueMarked.items.find((item) => item.id === payAtClinic.id),
    ).toMatchObject({ attendance: "present" });

    const corrected = await context.service.markAttendance(
      context.operatorId,
      payAtClinic.id,
      { attendance: "absent" },
    );
    expect(corrected.attendance).toBe("absent");

    await context.service.completeAppointment(context.operatorId, payAtClinic.id);
    const completedQueue = await context.service.getOperatorQueue(
      context.operatorId,
      { date: "2026-08-03" },
    );
    expect(completedQueue.items.map((item) => item.id)).toEqual([online.id]);

    // A different Dhaka date excludes these appointments.
    const nextDay = await context.service.getOperatorQueue(context.operatorId, {
      date: "2026-08-04",
    });
    expect(nextDay.items).toHaveLength(0);
  });

  it("hides appointments from non-owning patients and operators and enforces list scoping", async () => {
    const appointment = await context.service.createAppointment(
      context.patientId,
      { slotId, paymentMethod: "pay_at_clinic" },
    );
    await expectAppError(
      context.service.getAppointmentForActor(
        context.otherPatientId,
        "patient",
        appointment.id,
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );
    await expectAppError(
      context.service.getAppointmentForActor(
        context.otherOperatorId,
        "operator",
        appointment.id,
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );
    await expectAppError(
      context.service.startAppointment(context.otherOperatorId, appointment.id),
      404,
      "RESOURCE_NOT_FOUND",
    );
    await expectAppError(
      context.service.cancelAppointment(
        context.otherPatientId,
        "patient",
        appointment.id,
        {},
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );
    await expectAppError(
      context.service.getAppointmentForActor(
        context.patientId,
        "patient",
        "not-an-object-id",
      ),
      400,
      "VALIDATION_ERROR",
    );

    const otherPatientList = await context.service.listPatientAppointments(
      context.otherPatientId,
      {},
    );
    expect(otherPatientList.items).toHaveLength(0);
    const ownList = await context.service.listPatientAppointments(
      context.patientId,
      { status: "pending" },
    );
    expect(ownList.items.map((item) => item.id)).toEqual([appointment.id]);
    expect(ownList.pagination).toMatchObject({
      page: 1,
      limit: 20,
      totalItems: 1,
      totalPages: 1,
    });

    const operatorList = await context.service.listOperatorAppointments(
      context.operatorId,
      { date: "2026-08-03" },
    );
    expect(operatorList.items.map((item) => item.id)).toEqual([appointment.id]);
    const otherOperatorList = await context.service.listOperatorAppointments(
      context.otherOperatorId,
      {},
    );
    expect(otherOperatorList.items).toHaveLength(0);

    await expectAppError(
      context.service.listPatientAppointments(context.patientId, {
        date: "2026-08-03",
        from: "2026-08-03T00:00:00.000Z",
      }),
      400,
      "VALIDATION_ERROR",
    );
    await expectAppError(
      context.service.listPatientAppointments(context.patientId, {
        page: "0",
      }),
      400,
      "VALIDATION_ERROR",
    );
  });

  it("cancels with ownership and releases the slot for both online and Pay-at-Clinic bookings", async () => {
    const online = await context.service.createAppointment(context.patientId, {
      slotId,
      paymentMethod: "sslcommerz",
    });
    const cancelledByPatient = await context.service.cancelAppointment(
      context.patientId,
      "patient",
      online.id,
      { reason: "Synthetic patient cancellation" },
    );
    expect(cancelledByPatient).toMatchObject({
      status: "cancelled",
      cancelledBy: context.patientId,
      cancellationReason: "Synthetic patient cancellation",
    });
    expect(
      context.scheduling.slots.find((entry) => entry.id === slotId)?.status,
    ).toBe("available");

    // Slot can be rebooked after cancellation.
    const second = await context.service.createAppointment(
      context.otherPatientId,
      { slotId, paymentMethod: "pay_at_clinic" },
    );
    const cancelledByOperator = await context.service.cancelAppointment(
      context.operatorId,
      "operator",
      second.id,
      {},
    );
    expect(cancelledByOperator).toMatchObject({
      status: "cancelled",
      cancelledBy: context.operatorId,
    });

    // Cancelling again is rejected.
    await expectAppError(
      context.service.cancelAppointment(
        context.patientId,
        "patient",
        online.id,
        {},
      ),
      409,
      "APPOINTMENT_NOT_CANCELLABLE",
    );
    // Overlong reasons are rejected by validation.
    await expectAppError(
      context.service.cancelAppointment(
        context.patientId,
        "patient",
        second.id,
        { reason: "x".repeat(1001) },
      ),
      400,
      "VALIDATION_ERROR",
    );
  });

  it("reschedules pending appointments atomically, keeps snapshots, and rejects non-pending bookings", async () => {
    const targetSlotId = context.addSlot({
      startsAt: TUESDAY_0900,
      endsAt: TUESDAY_0930,
      feePoisha: 180_000,
    });
    const original = await context.service.createAppointment(
      context.patientId,
      { slotId, paymentMethod: "pay_at_clinic" },
    );
    const rescheduled = await context.service.rescheduleAppointment(
      context.patientId,
      original.id,
      { targetSlotId, idempotencyKey: "resched-001" },
    );
    expect(rescheduled).toMatchObject({
      status: "pending",
      bookingType: "pay_at_clinic",
      slotId: targetSlotId,
      startsAt: TUESDAY_0900.toISOString(),
      endsAt: TUESDAY_0930.toISOString(),
      startsAtDhaka: "2026-08-04T09:00:00+06:00",
      consultationFeePoisha: 180_000,
      rescheduledFromAppointmentId: original.id,
    });
    expect(
      context.scheduling.slots.find((entry) => entry.id === slotId)?.status,
    ).toBe("available");
    expect(
      context.scheduling.slots.find((entry) => entry.id === targetSlotId)
        ?.status,
    ).toBe("booked");

    const old = await context.service.getAppointmentForActor(
      context.patientId,
      "patient",
      original.id,
    );
    expect(old.status).toBe("cancelled");
    expect(old.cancellationReason).toContain("Rescheduled");

    // Idempotent replay returns the same new appointment.
    const replay = await context.service.rescheduleAppointment(
      context.patientId,
      original.id,
      { targetSlotId, idempotencyKey: "resched-001" },
    );
    expect(replay.id).toBe(rescheduled.id);

    // Same key with a different target is rejected.
    const thirdSlot = context.addSlot({
      startsAt: TUESDAY_0900,
      endsAt: TUESDAY_0930,
    });
    const thirdSlot2 = context.addSlot({
      startsAt: new Date("2026-08-04T04:00:00.000Z"),
      endsAt: new Date("2026-08-04T04:30:00.000Z"),
    });
    void thirdSlot;
    await expectAppError(
      context.service.rescheduleAppointment(context.patientId, original.id, {
        targetSlotId: thirdSlot2,
        idempotencyKey: "resched-001",
      }),
      409,
      "IDEMPOTENCY_CONFLICT",
    );

    // Non-pending (confirmed) appointments are not reschedulable.
    const online = await context.service.createAppointment(
      context.otherPatientId,
      { slotId: thirdSlot2, paymentMethod: "sslcommerz" },
    );
    await context.service.confirmAfterPayment(online.id);
    await expectAppError(
      context.service.rescheduleAppointment(
        context.otherPatientId,
        online.id,
        { targetSlotId: thirdSlot },
      ),
      409,
      "APPOINTMENT_NOT_RESCHEDULABLE",
    );

    // Cannot reschedule into the same slot, occupied slot, or another patient's booking.
    await expectAppError(
      context.service.rescheduleAppointment(
        context.patientId,
        rescheduled.id,
        { targetSlotId },
      ),
      400,
      "VALIDATION_ERROR",
    );
    const occupied = context.addSlot({
      startsAt: new Date("2026-08-04T05:00:00.000Z"),
      endsAt: new Date("2026-08-04T05:30:00.000Z"),
    });
    await context.service.createAppointment(context.otherPatientId, {
      slotId: occupied,
      paymentMethod: "pay_at_clinic",
    });
    await expectAppError(
      context.service.rescheduleAppointment(
        context.patientId,
        rescheduled.id,
        { targetSlotId: occupied },
      ),
      409,
      "SLOT_NOT_AVAILABLE",
    );
    await expectAppError(
      context.service.rescheduleAppointment(
        context.otherPatientId,
        rescheduled.id,
        { targetSlotId: thirdSlot },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );
  });
});

describe("AppointmentService hold expiry and late payment guards", () => {
  let context: TestContext;
  let slotId: string;

  beforeEach(() => {
    context = buildContext();
    slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
    });
  });

  it("releases expired online holds, cancels the booking, and never lets a late payment revive it", async () => {
    const appointment = await context.service.createAppointment(
      context.patientId,
      { slotId, paymentMethod: "sslcommerz" },
    );
    const holdExpiry = new Date(NOW.getTime() + 10 * 60 * 1000);

    // One millisecond before expiry the hold is still active.
    context.setNow(new Date(holdExpiry.getTime() - 1));
    const stillPending = await context.service.getAppointmentForActor(
      context.patientId,
      "patient",
      appointment.id,
    );
    expect(stillPending.status).toBe("pending");

    // Just before the deadline a verified payment still confirms the booking.
    const confirmed = await context.service.confirmAfterPayment(appointment.id);
    expect(confirmed.status).toBe("confirmed");

    // Exactly at the hold deadline an unpaid hold is expired (half-open).
    const secondSlot = context.addSlot({
      startsAt: MONDAY_1000,
      endsAt: new Date("2026-08-03T04:30:00.000Z"),
    });
    const second = await context.service.createAppointment(
      context.otherPatientId,
      { slotId: secondSlot, paymentMethod: "sslcommerz" },
    );
    context.setNow(new Date(holdExpiry.getTime() + 10 * 60 * 1000));
    await expectAppError(
      context.service.confirmAfterPayment(second.id),
      409,
      "APPOINTMENT_HOLD_EXPIRED",
    );
  });

  it("expires stale holds via sweep and lazily on the next booking", async () => {
    const appointment = await context.service.createAppointment(
      context.patientId,
      { slotId, paymentMethod: "sslcommerz" },
    );
    const holdExpiry = new Date(NOW.getTime() + 10 * 60 * 1000);
    context.setNow(holdExpiry);

    await expectAppError(
      context.service.confirmAfterPayment(appointment.id),
      409,
      "APPOINTMENT_HOLD_EXPIRED",
    );
    const afterLatePayment = await context.service.getAppointmentForActor(
      context.patientId,
      "patient",
      appointment.id,
    );
    expect(afterLatePayment.status).toBe("cancelled");
    expect(afterLatePayment.cancellationReason).toBe(
      "Online booking hold expired",
    );
    expect(afterLatePayment.cancelledBy).toBeUndefined();
    const slot = context.scheduling.slots.find((entry) => entry.id === slotId);
    expect(slot?.status).toBe("available");
    expect(slot?.heldUntil).toBeUndefined();
    expect(
      context.scheduling.audits.some(
        (audit) =>
          audit.action === "appointment.hold_expired" &&
          audit.actorType === "system" &&
          audit.entityId === appointment.id,
      ),
    ).toBe(true);

    // A late start/cancel/confirm can never revive the cancelled appointment.
    await expectAppError(
      context.service.startAppointment(context.operatorId, appointment.id),
      409,
      "APPOINTMENT_INVALID_STATE",
    );
    await expectAppError(
      context.service.cancelAppointment(
        context.patientId,
        "patient",
        appointment.id,
        {},
      ),
      409,
      "APPOINTMENT_NOT_CANCELLABLE",
    );
    await expectAppError(
      context.service.confirmAfterPayment(appointment.id),
      409,
      "APPOINTMENT_HOLD_EXPIRED",
    );

    // The freed slot can be booked by another patient.
    const rebooked = await context.service.createAppointment(
      context.otherPatientId,
      { slotId, paymentMethod: "pay_at_clinic" },
    );
    expect(rebooked.status).toBe("pending");
  });

  it("sweeps expired holds for the operator, releases slots, and skips locked operators", async () => {
    const secondSlot = context.addSlot({
      startsAt: MONDAY_1000,
      endsAt: new Date("2026-08-03T04:30:00.000Z"),
    });
    const first = await context.service.createAppointment(context.patientId, {
      slotId,
      paymentMethod: "sslcommerz",
    });
    const second = await context.service.createAppointment(
      context.otherPatientId,
      { slotId: secondSlot, paymentMethod: "sslcommerz" },
    );
    context.setNow(new Date(NOW.getTime() + 10 * 60 * 1000));

    // While the operator lock is held, the sweep skips safely.
    const lease = await context.lockService.acquireLease(context.operatorId);
    const skipped = await context.service.expireStaleHolds();
    expect(skipped).toEqual({ checked: 2, expired: 0, skipped: 2 });
    await context.lockService.releaseLease(context.operatorId, lease.ownerToken);

    const swept = await context.service.expireStaleHolds();
    expect(swept).toEqual({ checked: 2, expired: 2, skipped: 0 });
    for (const id of [first.id, second.id]) {
      const record = await context.repository.findAppointmentById(id);
      expect(record?.status).toBe("cancelled");
    }
    for (const id of [slotId, secondSlot]) {
      expect(
        context.scheduling.slots.find((entry) => entry.id === id)?.status,
      ).toBe("available");
    }
    // Idempotent once already expired.
    const again = await context.service.expireStaleHolds();
    expect(again).toEqual({ checked: 0, expired: 0, skipped: 0 });
  });

  it("reports the true queue total beyond the 200-item page cap", async () => {
    const startsAt = MONDAY_0900;
    const endsAt = MONDAY_0930;
    for (let index = 0; index < 201; index += 1) {
      context.repository.appointments.push({
        id: new Types.ObjectId().toHexString(),
        patientId: context.patientId,
        operatorId: context.operatorId,
        clinicId: context.clinicId,
        departmentId: context.departmentId,
        slotId: new Types.ObjectId().toHexString(),
        mode: "online",
        status: "confirmed",
        attendance: "not_marked",
        startsAt,
        endsAt,
        consultationFeePoisha: 150_000,
        createdAt: NOW,
        updatedAt: NOW,
      });
    }

    const queue = await context.service.getOperatorQueue(
      context.operatorId,
      { date: "2026-08-03" },
    );
    expect(queue.items).toHaveLength(200);
    expect(queue.items.at(-1)?.queuePosition).toBe(200);
    expect(queue.totalItems).toBe(201);
  });

  it("keeps overlapping stale-hold sweeps idempotent", async () => {
    const slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
    });
    const appointment = await context.service.createAppointment(
      context.patientId,
      { slotId, paymentMethod: "sslcommerz" },
    );
    context.setNow(new Date(NOW.getTime() + 10 * 60 * 1000));

    const [first, second] = await Promise.all([
      context.service.expireStaleHolds(),
      context.service.expireStaleHolds(),
    ]);
    expect(first.expired + second.expired).toBe(1);
    expect(
      context.scheduling.audits.filter(
        (audit) => audit.action === "appointment.hold_expired",
      ),
    ).toHaveLength(1);
    const stored = await context.repository.findAppointmentById(appointment.id);
    expect(stored?.status).toBe("cancelled");
    expect(
      context.scheduling.slots.find((slot) => slot.id === slotId)?.status,
    ).toBe("available");
  });

  it("lazily releases an expired hold when another patient books the slot before any sweep", async () => {
    const appointment = await context.service.createAppointment(
      context.patientId,
      { slotId, paymentMethod: "sslcommerz" },
    );
    context.setNow(new Date(NOW.getTime() + 10 * 60 * 1000 + 1));
    const rebooked = await context.service.createAppointment(
      context.otherPatientId,
      { slotId, paymentMethod: "sslcommerz" },
    );
    expect(rebooked.id).not.toBe(appointment.id);
    const old = await context.repository.findAppointmentById(appointment.id);
    expect(old?.status).toBe("cancelled");
    expect(old?.cancellationReason).toBe("Online booking hold expired");
    const slot = context.scheduling.slots.find((entry) => entry.id === slotId);
    expect(slot?.status).toBe("held");
    expect(slot?.heldUntil?.toISOString()).toBe(
      new Date(NOW.getTime() + 20 * 60 * 1000 + 1).toISOString(),
    );
  });
});
