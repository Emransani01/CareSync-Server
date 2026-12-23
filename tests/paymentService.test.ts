import { beforeEach, describe, expect, it } from "vitest";

import { AppointmentService } from "../src/appointments/appointmentService.js";
import { PaymentService } from "../src/payments/paymentService.js";
import { ScheduleLockService } from "../src/scheduling/scheduleLockService.js";
import { AppError } from "../src/utils/appError.js";
import { FakeStripeGateway } from "./helpers/fakeStripeGateway.js";
import { InMemoryAppointmentRepository } from "./helpers/inMemoryAppointmentRepository.js";
import { InMemoryPaymentRecoveryRepository } from "./helpers/inMemoryPaymentRecoveryRepository.js";
import { InMemoryPaymentRepository } from "./helpers/inMemoryPaymentRepository.js";
import { InMemorySchedulingRepository } from "./helpers/inMemorySchedulingRepository.js";

const NOW = new Date("2026-08-01T10:00:00.000Z");
const ADMIN_ID = "660000000000000000000099";
const MONDAY_0900 = new Date("2026-08-03T03:00:00.000Z");
const MONDAY_0930 = new Date("2026-08-03T03:30:00.000Z");
const MONDAY_1000 = new Date("2026-08-03T04:00:00.000Z");
const MONDAY_1030 = new Date("2026-08-03T04:30:00.000Z");

interface TestContext {
  scheduling: InMemorySchedulingRepository;
  appointmentRepository: InMemoryAppointmentRepository;
  paymentRepository: InMemoryPaymentRepository;
  paymentRecoveries: InMemoryPaymentRecoveryRepository;
  appointmentService: AppointmentService;
  paymentService: PaymentService;
  gateway: FakeStripeGateway;
  setNow: (date: Date) => void;
  operatorId: string;
  patientId: string;
  otherPatientId: string;
  clinicId: string;
  addSlot: (input: {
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

  const operatorId = "660000000000000000000001";
  const patientId = "660000000000000000000004";
  const otherPatientId = "660000000000000000000005";

  scheduling.addAccount({
    id: operatorId,
    name: "Synthetic Operator",
    role: "operator",
    status: "active",
  });
  scheduling.addProfile({
    userId: operatorId,
    departmentId,
    clinicIds: [clinicId],
    verificationStatus: "verified",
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

  const appointmentRepository = new InMemoryAppointmentRepository(
    scheduling,
    now,
  );
  const lockService = new ScheduleLockService({ repository: scheduling, now });
  const appointmentService = new AppointmentService({
    repository: appointmentRepository,
    lockService,
    now,
  });
  const paymentRepository = new InMemoryPaymentRepository(scheduling, now);
  const paymentRecoveries = new InMemoryPaymentRecoveryRepository(now);
  const gateway = new FakeStripeGateway();
  const paymentService = new PaymentService({
    repository: paymentRepository,
    appointmentRepository,
    appointmentService,
    gateway,
    recoveries: paymentRecoveries,
    now,
  });

  let slotSequence = 0;
  const addSlot: TestContext["addSlot"] = (input) => {
    slotSequence += 1;
    const id = `67000000000000000000${String(slotSequence).padStart(4, "0")}`;
    scheduling.slots.push({
      id,
      operatorId,
      clinicId,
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
    appointmentRepository,
    paymentRepository,
    paymentRecoveries,
    appointmentService,
    paymentService,
    gateway,
    setNow: (date) => {
      currentNow = date;
    },
    operatorId,
    patientId,
    otherPatientId,
    clinicId,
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

describe("PaymentService", () => {
  let context: TestContext;

  beforeEach(() => {
    context = buildContext();
  });

  async function createOnlineAppointment(slotId: string) {
    return context.appointmentService.createAppointment(context.patientId, {
      slotId,
      paymentMethod: "stripe",
    });
  }

  it("initiates a server-side payment with the slot fee snapshot and reuses an idempotent request", async () => {
    const slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
      feePoisha: 150_050,
    });
    const appointment = await createOnlineAppointment(slotId);

    const first = await context.paymentService.initiatePayment(
      context.patientId,
      { appointmentId: appointment.id, idempotencyKey: "pay-init-1" },
    );
    expect(first.payment).toMatchObject({
      appointmentId: appointment.id,
      patientId: context.patientId,
      operatorId: context.operatorId,
      amountPoisha: 150_050,
      currency: "BDT",
      method: "stripe",
      status: "pending",
      settlementStatus: "unpaid",
      transactionId: expect.stringMatching(/^MN[A-F0-9]{32}$/),
      bookingReference: appointment.id,
      amount: {
        poisha: 150_050,
        currency: "BDT",
        amount: "1,500.50",
        display: "BDT 1,500.50",
      },
    });
    expect(first.payment.tranId).toMatch(/^MN[A-F0-9]{32}$/);
    expect(first.checkout?.provider).toBe("stripe");
    expect(first.checkout?.redirectUrl).toBe(
      `https://checkout.stripe.test/pay/cs_test_${first.payment.tranId}`,
    );
    expect(first.payment.stripeCheckoutSessionId).toBe(
      `cs_test_${first.payment.tranId}`,
    );

    const replay = await context.paymentService.initiatePayment(
      context.patientId,
      { appointmentId: appointment.id, idempotencyKey: "pay-init-1" },
    );
    expect(replay.payment.id).toBe(first.payment.id);
    expect(replay.payment.tranId).toBe(first.payment.tranId);
    expect(replay.reused).toBe(true);
    expect(context.paymentRepository.payments).toHaveLength(1);
    expect(
      context.scheduling.audits.filter(
        (audit) => audit.action === "payment.initiated",
      ),
    ).toHaveLength(1);
  });

  it("hides other patients' appointments and rejects pay-at-clinic or non-pending appointments", async () => {
    const slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
    });
    const appointment = await createOnlineAppointment(slotId);

    await expectAppError(
      context.paymentService.initiatePayment(context.otherPatientId, {
        appointmentId: appointment.id,
      }),
      404,
      "RESOURCE_NOT_FOUND",
    );

    const pacSlot = context.addSlot({
      startsAt: MONDAY_1000,
      endsAt: MONDAY_1030,
    });
    const pacAppointment = await context.appointmentService.createAppointment(
      context.patientId,
      { slotId: pacSlot, paymentMethod: "pay_at_clinic" },
    );
    await expectAppError(
      context.paymentService.initiatePayment(context.patientId, {
        appointmentId: pacAppointment.id,
      }),
      409,
      "PAYMENT_NOT_ELIGIBLE",
    );

    await context.paymentService.initiatePayment(context.patientId, {
      appointmentId: appointment.id,
    });
    context.gateway.setOutcome(
      context.paymentRepository.payments[0]!.tranId!,
      { status: "paid", paidAt: NOW },
    );
    await context.gateway.deliverWebhook(
      context.paymentService,
      context.paymentRepository.payments[0]!.tranId!,
    );
    await expectAppError(
      context.paymentService.initiatePayment(context.patientId, {
        appointmentId: appointment.id,
      }),
      409,
      "PAYMENT_NOT_ELIGIBLE",
    );
  });

  it("confirms an online appointment only after a server-verified paid callback and is idempotent", async () => {
    const slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
    });
    const appointment = await createOnlineAppointment(slotId);
    const initiated = await context.paymentService.initiatePayment(
      context.patientId,
      { appointmentId: appointment.id },
    );
    const tranId = initiated.payment.tranId!;
    context.gateway.setOutcome(tranId, {
      status: "paid",
      paidAt: new Date(NOW.getTime() + 60_000),
    });
    context.setNow(new Date(NOW.getTime() + 60_000));

    const result = await context.gateway.deliverWebhook(
      context.paymentService,
      tranId,
    );
    expect(result.outcome).toBe("confirmed");
    expect(result.payment).toMatchObject({
      status: "paid",
      settlementStatus: "paid",
      transactionId: tranId,
      bookingReference: appointment.id,
    });
    expect(result.appointment).toMatchObject({
      id: appointment.id,
      status: "confirmed",
    });
    expect(
      context.scheduling.slots.find((slot) => slot.id === slotId)?.status,
    ).toBe("booked");
    expect(
      context.scheduling.audits.filter((audit) => audit.action === "payment.paid"),
    ).toHaveLength(1);
    expect(
      context.scheduling.audits.filter(
        (audit) => audit.action === "appointment.confirmed",
      ),
    ).toHaveLength(1);

    const duplicate = await context.gateway.deliverWebhook(
      context.paymentService,
      tranId,
    );
    expect(duplicate.outcome).toBe("confirmed");
    expect(duplicate.payment.id).toBe(result.payment.id);
    expect(
      context.scheduling.audits.filter((audit) => audit.action === "payment.paid"),
    ).toHaveLength(1);
    expect(context.paymentRepository.payments).toHaveLength(1);
  });

  it("keeps an async payment pending until a paid event arrives and persists Stripe identifiers", async () => {
    const slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
    });
    const appointment = await createOnlineAppointment(slotId);
    const initiated = await context.paymentService.initiatePayment(
      context.patientId,
      { appointmentId: appointment.id },
    );
    const tranId = initiated.payment.tranId!;
    const sessionId = initiated.payment.stripeCheckoutSessionId!;
    expect(sessionId).toBe(`cs_test_${tranId}`);

    const pending = await context.gateway.deliverWebhook(
      context.paymentService,
      tranId,
      { eventType: "payment_intent.processing" },
    );
    expect(pending.outcome).toBe("pending");
    expect(pending.payment).toMatchObject({
      status: "pending",
      stripeCheckoutSessionId: sessionId,
      stripePaymentIntentId: `pi_test_${tranId}`,
    });
    expect(pending.appointment).toBeNull();
    expect(
      context.appointmentRepository.appointments[0]?.status,
    ).toBe("pending");

    const paidAt = new Date(NOW.getTime() + 60_000);
    context.setNow(paidAt);
    context.gateway.setOutcome(tranId, { status: "paid", paidAt });
    const paid = await context.gateway.deliverWebhook(
      context.paymentService,
      tranId,
      { eventType: "payment_intent.succeeded" },
    );
    expect(paid.outcome).toBe("confirmed");
    expect(paid.payment).toMatchObject({
      status: "paid",
      stripeCheckoutSessionId: sessionId,
      stripePaymentIntentId: `pi_test_${tranId}`,
    });
    expect(paid.appointment?.status).toBe("confirmed");
    expect(
      context.scheduling.audits.filter((audit) => audit.action === "payment.paid"),
    ).toHaveLength(1);
  });

  it("records an expired checkout as cancelled without confirming, is idempotent, and allows a fresh attempt", async () => {
    const slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
    });
    const appointment = await createOnlineAppointment(slotId);
    const first = await context.paymentService.initiatePayment(
      context.patientId,
      { appointmentId: appointment.id },
    );
    const cancelled = await context.gateway.deliverWebhook(
      context.paymentService,
      first.payment.tranId!,
      {
        eventType: "checkout.session.expired",
        outcome: {
          status: "cancelled",
          failureCode: "checkout_session_expired",
        },
      },
    );
    expect(cancelled.outcome).toBe("cancelled");
    expect(cancelled.payment.status).toBe("cancelled");
    expect(cancelled.payment.settlementStatus).toBe("unpaid");
    expect(cancelled.appointment).toBeNull();
    expect(
      context.appointmentRepository.appointments[0]?.status,
    ).toBe("pending");

    // Re-delivering the same terminal event is a no-op.
    const duplicate = await context.gateway.deliverWebhook(
      context.paymentService,
      first.payment.tranId!,
      {
        eventType: "checkout.session.expired",
        outcome: { status: "cancelled" },
      },
    );
    expect(duplicate.outcome).toBe("already-cancelled");
    expect(duplicate.payment.status).toBe("cancelled");

    // A late paid event never revives a cancelled transaction.
    context.gateway.setOutcome(first.payment.tranId!, {
      status: "paid",
      paidAt: NOW,
    });
    const latePaid = await context.gateway.deliverWebhook(
      context.paymentService,
      first.payment.tranId!,
    );
    expect(latePaid.outcome).toBe("ignored_terminal_state");
    expect(latePaid.payment.status).toBe("cancelled");
    expect(latePaid.appointment).toBeNull();
    expect(
      context.appointmentRepository.appointments[0]?.status,
    ).toBe("pending");

    const second = await context.paymentService.initiatePayment(
      context.patientId,
      { appointmentId: appointment.id },
    );
    expect(second.payment.id).not.toBe(first.payment.id);
    expect(second.payment.tranId).not.toBe(first.payment.tranId);
  });

  it("rejects missing or invalid webhook signatures and leaves payment state unchanged", async () => {
    const slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
    });
    const appointment = await createOnlineAppointment(slotId);
    const initiated = await context.paymentService.initiatePayment(
      context.patientId,
      { appointmentId: appointment.id },
    );
    const signed = context.gateway.buildWebhook(initiated.payment.tranId!);

    await expectAppError(
      context.paymentService.handleStripeWebhook(signed.payload, ""),
      400,
      "PAYMENT_WEBHOOK_SIGNATURE_INVALID",
    );
    await expectAppError(
      context.paymentService.handleStripeWebhook(
        signed.payload,
        "t=1,v1=not-a-valid-signature",
      ),
      400,
      "PAYMENT_WEBHOOK_SIGNATURE_INVALID",
    );
    await expectAppError(
      context.paymentService.handleStripeWebhook(
        `${signed.payload} `,
        signed.signature,
      ),
      400,
      "PAYMENT_WEBHOOK_SIGNATURE_INVALID",
    );
    expect(context.paymentRepository.payments[0]?.status).toBe("pending");
    expect(
      context.appointmentRepository.appointments[0]?.status,
    ).toBe("pending");
  });

  it("acknowledges unsupported Stripe events without touching payment or appointment state", async () => {
    const slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
    });
    const appointment = await createOnlineAppointment(slotId);
    const initiated = await context.paymentService.initiatePayment(
      context.patientId,
      { appointmentId: appointment.id },
    );
    const signed = context.gateway.buildWebhook(initiated.payment.tranId!, {
      eventType: "customer.created",
    });
    const result = await context.paymentService.handleStripeWebhook(
      signed.payload,
      signed.signature,
    );
    expect(result).toMatchObject({
      received: true,
      eventId: signed.eventId,
      eventType: "customer.created",
      outcome: "ignored_event",
      payment: null,
      appointment: null,
    });
    expect(context.paymentRepository.payments[0]?.status).toBe("pending");
    expect(
      context.appointmentRepository.appointments[0]?.status,
    ).toBe("pending");
  });

  it("rejects tampered provider identity, booking reference, amount, or currency without marking paid", async () => {
    const slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
      feePoisha: 150_050,
    });
    const appointment = await createOnlineAppointment(slotId);
    const initiated = await context.paymentService.initiatePayment(
      context.patientId,
      { appointmentId: appointment.id },
    );
    const tranId = initiated.payment.tranId!;
    context.gateway.setOutcome(tranId, {
      status: "paid",
      paidAt: NOW,
    });
    context.gateway.tamperVerification(tranId, {
      amountPoisha: 1,
      currency: "USD",
      bookingReference: "not-the-appointment",
      transactionId: "not-the-transaction",
    });

    await expectAppError(
      context.gateway.deliverWebhook(context.paymentService, tranId),
      400,
      "PAYMENT_VERIFICATION_FAILED",
    );
    expect(context.paymentRepository.payments[0]?.status).toBe("pending");
    expect(
      context.appointmentRepository.appointments[0]?.status,
    ).toBe("pending");
    expect(
      context.scheduling.audits.filter(
        (audit) => audit.action === "payment.verification_rejected",
      ),
    ).toHaveLength(1);
  });

  it("records an async payment failure, ignores duplicates and a later paid callback, then allows a new attempt", async () => {
    const slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
    });
    const appointment = await createOnlineAppointment(slotId);
    const first = await context.paymentService.initiatePayment(
      context.patientId,
      { appointmentId: appointment.id },
    );
    const firstTranId = first.payment.tranId!;
    context.gateway.setOutcome(firstTranId, {
      status: "failed",
      failureCode: "synthetic_declined",
    });

    const failed = await context.gateway.deliverWebhook(
      context.paymentService,
      firstTranId,
      {
        eventType: "checkout.session.async_payment_failed",
        outcome: { status: "failed", failureCode: "async_payment_failed" },
      },
    );
    expect(failed.outcome).toBe("failed");
    expect(failed.payment.status).toBe("failed");
    expect(failed.payment.settlementStatus).toBe("unpaid");
    expect(failed.appointment).toBeNull();
    expect(
      context.appointmentRepository.appointments[0]?.status,
    ).toBe("pending");

    const duplicateFailure = await context.gateway.deliverWebhook(
      context.paymentService,
      firstTranId,
      {
        eventType: "checkout.session.async_payment_failed",
        outcome: { status: "failed" },
      },
    );
    expect(duplicateFailure.outcome).toBe("already-failed");
    expect(duplicateFailure.payment.status).toBe("failed");

    context.gateway.setOutcome(firstTranId, {
      status: "paid",
      paidAt: NOW,
    });
    const late = await context.gateway.deliverWebhook(
      context.paymentService,
      firstTranId,
    );
    expect(late.outcome).toBe("ignored_terminal_state");
    expect(late.payment.status).toBe("failed");
    expect(late.recoveryId).toBeDefined();
    expect(
      context.paymentRecoveries.records.find(
        (record) => record.reason === "paid_after_terminal_state",
      ),
    ).toMatchObject({ status: "open", paymentId: first.payment.id });
    expect(
      context.appointmentRepository.appointments[0]?.status,
    ).toBe("pending");

    const second = await context.paymentService.initiatePayment(
      context.patientId,
      { appointmentId: appointment.id },
    );
    expect(second.payment.id).not.toBe(first.payment.id);
    expect(second.payment.tranId).not.toBe(firstTranId);
    context.gateway.setOutcome(second.payment.tranId!, {
      status: "paid",
      paidAt: NOW,
    });
    const confirmed = await context.gateway.deliverWebhook(
      context.paymentService,
      second.payment.tranId!,
    );
    expect(confirmed.outcome).toBe("confirmed");
    expect(confirmed.payment.status).toBe("paid");
    expect(
      context.appointmentRepository.appointments[0]?.status,
    ).toBe("confirmed");
  });

  it("records a late payment but never revives an expired hold", async () => {
    const slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
    });
    const appointment = await createOnlineAppointment(slotId);
    const initiated = await context.paymentService.initiatePayment(
      context.patientId,
      { appointmentId: appointment.id },
    );
    const tranId = initiated.payment.tranId!;
    const holdExpiry = new Date(NOW.getTime() + 10 * 60 * 1000);
    context.setNow(holdExpiry);
    context.gateway.setOutcome(tranId, {
      status: "paid",
      paidAt: holdExpiry,
    });

    const result = await context.gateway.deliverWebhook(
      context.paymentService,
      tranId,
    );
    expect(result.outcome).toBe("paid_booking_not_confirmed");
    expect(result.confirmationReason).toBe("APPOINTMENT_HOLD_EXPIRED");
    expect(result.payment.status).toBe("paid");
    expect(result.appointment).toBeNull();
    expect(result.recoveryId).toBeDefined();
    expect(context.paymentRecoveries.records).toHaveLength(1);
    expect(context.paymentRecoveries.records[0]).toMatchObject({
      reason: "late_paid_booking_not_confirmed",
      status: "open",
      paymentId: result.payment.id,
      appointmentId: appointment.id,
      amountPoisha: initiated.payment.amountPoisha,
    });
    expect(
      context.appointmentRepository.appointments[0]?.status,
    ).toBe("cancelled");
    expect(
      context.scheduling.slots.find((slot) => slot.id === slotId)?.status,
    ).toBe("available");
    expect(
      context.scheduling.audits.some(
        (audit) => audit.action === "payment.booking_confirmation_failed",
      ),
    ).toBe(true);

    const duplicate = await context.gateway.deliverWebhook(
      context.paymentService,
      tranId,
    );
    expect(duplicate.outcome).toBe("paid_booking_not_confirmed");
    expect(
      context.appointmentRepository.appointments[0]?.status,
    ).toBe("cancelled");
    // The same unresolved discrepancy is recorded once.
    expect(context.paymentRecoveries.records).toHaveLength(1);
  });

  it("fails initiation safely when the gateway is unavailable and reuses the pending record on retry", async () => {
    const slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
    });
    const appointment = await createOnlineAppointment(slotId);
    context.gateway.failNextCreateSession = true;

    await expectAppError(
      context.paymentService.initiatePayment(context.patientId, {
        appointmentId: appointment.id,
      }),
      502,
      "PAYMENT_GATEWAY_UNAVAILABLE",
    );
    expect(context.paymentRepository.payments).toHaveLength(1);
    expect(context.paymentRepository.payments[0]?.status).toBe("pending");
    expect(
      context.scheduling.audits.some(
        (audit) => audit.action === "payment.initiation_failed",
      ),
    ).toBe(true);

    const retry = await context.paymentService.initiatePayment(
      context.patientId,
      { appointmentId: appointment.id },
    );
    expect(retry.payment.id).toBe(context.paymentRepository.payments[0]?.id);
    expect(retry.checkout).toBeDefined();
    expect(context.paymentRepository.payments).toHaveLength(1);
  });

  it("records a paid webhook for an unknown transaction durably and enforces payment ownership on reads", async () => {
    const signedUnknown = context.gateway.buildWebhook("MNUNKNOWNTRANSACTION");
    const unknown = await context.paymentService.handleStripeWebhook(
      signedUnknown.payload,
      signedUnknown.signature,
    );
    expect(unknown.outcome).toBe("ignored_unknown_payment");
    expect(unknown.payment).toBeNull();
    expect(unknown.received).toBe(true);
    expect(unknown.recoveryId).toBeDefined();
    expect(context.paymentRecoveries.records).toHaveLength(1);
    expect(context.paymentRecoveries.records[0]).toMatchObject({
      reason: "unknown_paid_event",
      status: "open",
      providerEventId: signedUnknown.eventId,
    });

    // Stripe retries the same event; the recovery record is not duplicated.
    const duplicateUnknown = await context.paymentService.handleStripeWebhook(
      signedUnknown.payload,
      signedUnknown.signature,
    );
    expect(duplicateUnknown.recoveryId).toBe(unknown.recoveryId);
    expect(context.paymentRecoveries.records).toHaveLength(1);

    const slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
    });
    const appointment = await createOnlineAppointment(slotId);
    const initiated = await context.paymentService.initiatePayment(
      context.patientId,
      { appointmentId: appointment.id },
    );
    await expectAppError(
      context.paymentService.getPaymentForActor(
        context.otherPatientId,
        "patient",
        initiated.payment.id,
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );
    const own = await context.paymentService.getPaymentForActor(
      context.patientId,
      "patient",
      initiated.payment.id,
    );
    expect(own.id).toBe(initiated.payment.id);
  });

  it("records a Pay-at-Clinic collection idempotently for the owning operator only", async () => {
    const slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
      feePoisha: 150_050,
      mode: "in_person",
    });
    const appointment = await context.appointmentService.createAppointment(
      context.patientId,
      { slotId, paymentMethod: "pay_at_clinic" },
    );
    expect(appointment).toMatchObject({
      status: "pending",
      bookingType: "pay_at_clinic",
      consultationFeePoisha: 150_050,
    });
    expect(appointment.holdExpiresAt).toBeUndefined();

    await expectAppError(
      context.paymentService.collectPayAtClinicPayment(
        "660000000000000000000099",
        appointment.id,
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );
    await expectAppError(
      context.paymentService.collectPayAtClinicPayment(
        context.operatorId,
        "not-an-object-id",
      ),
      400,
      "VALIDATION_ERROR",
    );

    const first = await context.paymentService.collectPayAtClinicPayment(
      context.operatorId,
      appointment.id,
    );
    expect(first.collected).toBe(true);
    expect(first.payment).toMatchObject({
      appointmentId: appointment.id,
      patientId: context.patientId,
      operatorId: context.operatorId,
      amountPoisha: 150_050,
      currency: "BDT",
      method: "pay_at_clinic",
      status: "paid",
      paidAt: NOW.toISOString(),
    });
    expect(first.payment.tranId).toBeUndefined();
    expect(first.payment.amount).toEqual({
      poisha: 150_050,
      currency: "BDT",
      amount: "1,500.50",
      display: "BDT 1,500.50",
    });
    expect(context.paymentRepository.payments).toHaveLength(1);

    const replay = await context.paymentService.collectPayAtClinicPayment(
      context.operatorId,
      appointment.id,
    );
    expect(replay.collected).toBe(false);
    expect(replay.payment.id).toBe(first.payment.id);
    expect(context.paymentRepository.payments).toHaveLength(1);
    expect(
      context.scheduling.audits.filter(
        (audit) => audit.action === "payment.pay_at_clinic_collected",
      ),
    ).toHaveLength(1);

    // The appointment lifecycle is unchanged by payment collection.
    const stored = context.appointmentRepository.appointments.find(
      (entry) => entry.id === appointment.id,
    );
    expect(stored?.status).toBe("pending");
  });

  it("rejects Pay-at-Clinic collection for online and cancelled appointments", async () => {
    const onlineSlotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
      feePoisha: 150_000,
    });
    const onlineAppointment = await createOnlineAppointment(onlineSlotId);
    await expectAppError(
      context.paymentService.collectPayAtClinicPayment(
        context.operatorId,
        onlineAppointment.id,
      ),
      409,
      "PAYMENT_NOT_ELIGIBLE",
    );

    const clinicSlotId = context.addSlot({
      startsAt: MONDAY_1000,
      endsAt: MONDAY_1030,
      feePoisha: 150_000,
      mode: "in_person",
    });
    const clinicAppointment = await context.appointmentService.createAppointment(
      context.patientId,
      { slotId: clinicSlotId, paymentMethod: "pay_at_clinic" },
    );
    await context.appointmentService.cancelAppointment(
      context.patientId,
      "patient",
      clinicAppointment.id,
      {},
    );
    await expectAppError(
      context.paymentService.collectPayAtClinicPayment(
        context.operatorId,
        clinicAppointment.id,
      ),
      409,
      "PAYMENT_NOT_ELIGIBLE",
    );
    expect(context.paymentRepository.payments).toHaveLength(0);
  });

  it("reconciles a pending payment from the provider after a missed webhook", async () => {
    const slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
    });
    const appointment = await createOnlineAppointment(slotId);
    const initiated = await context.paymentService.initiatePayment(
      context.patientId,
      { appointmentId: appointment.id },
    );
    const tranId = initiated.payment.tranId!;
    context.setNow(new Date(NOW.getTime() + 60_000));
    context.gateway.setOutcome(tranId, {
      status: "paid",
      paidAt: new Date(NOW.getTime() + 60_000),
    });

    const result = await context.paymentService.reconcilePayment(ADMIN_ID,
      initiated.payment.id,
    );
    expect(result.outcome).toBe("reconciled_paid");
    expect(result.payment.status).toBe("paid");
    expect(result.appointment?.status).toBe("confirmed");
    expect(
      context.scheduling.slots.find((slot) => slot.id === slotId)?.status,
    ).toBe("booked");
    expect(context.paymentRecoveries.records).toHaveLength(0);

    // The same payment is no longer reconcilable once settled.
    await expectAppError(
      context.paymentService.reconcilePayment(ADMIN_ID, initiated.payment.id),
      409,
      "PAYMENT_NOT_RECONCILABLE",
    );
  });

  it("reconciles an expired provider session as cancelled", async () => {
    const slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
    });
    const appointment = await createOnlineAppointment(slotId);
    const initiated = await context.paymentService.initiatePayment(
      context.patientId,
      { appointmentId: appointment.id },
    );
    context.gateway.setOutcome(initiated.payment.tranId!, {
      status: "cancelled",
    });

    const result = await context.paymentService.reconcilePayment(ADMIN_ID,
      initiated.payment.id,
    );
    expect(result.outcome).toBe("reconciled_cancelled");
    expect(result.payment.status).toBe("cancelled");
    expect(result.appointment).toBeNull();
  });

  it("keeps the payment unchanged when provider retrieval times out", async () => {
    const slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
    });
    const appointment = await createOnlineAppointment(slotId);
    const initiated = await context.paymentService.initiatePayment(
      context.patientId,
      { appointmentId: appointment.id },
    );
    context.gateway.failNextRetrieve = true;

    await expectAppError(
      context.paymentService.reconcilePayment(ADMIN_ID, initiated.payment.id),
      502,
      "PAYMENT_GATEWAY_UNAVAILABLE",
    );
    expect(
      context.paymentRepository.payments.find(
        (payment) => payment.id === initiated.payment.id,
      )?.status,
    ).toBe("pending");
    expect(context.paymentRecoveries.records).toHaveLength(0);
    expect(
      context.scheduling.audits.some(
        (audit) =>
          audit.action === "payment.reconciled" &&
          audit.redactedSummary.includes("provider_error"),
      ),
    ).toBe(true);
  });

  it("reconciles a still-pending provider session without changing state", async () => {
    const slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
    });
    const appointment = await createOnlineAppointment(slotId);
    const initiated = await context.paymentService.initiatePayment(
      context.patientId,
      { appointmentId: appointment.id },
    );

    const result = await context.paymentService.reconcilePayment(ADMIN_ID,
      initiated.payment.id,
    );
    expect(result.outcome).toBe("reconciled_pending");
    expect(result.payment.status).toBe("pending");
    expect(context.paymentRecoveries.records).toHaveLength(0);
  });

  it("opens a manual-review recovery on provider identity mismatch", async () => {
    const slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
    });
    const appointment = await createOnlineAppointment(slotId);
    const initiated = await context.paymentService.initiatePayment(
      context.patientId,
      { appointmentId: appointment.id },
    );
    context.gateway.tamperVerification(initiated.payment.tranId!, {
      amountPoisha: 1,
    });

    const result = await context.paymentService.reconcilePayment(ADMIN_ID,
      initiated.payment.id,
    );
    expect(result.outcome).toBe("manual_review");
    expect(result.recoveryId).toBeDefined();
    expect(result.payment.status).toBe("pending");
    expect(context.paymentRecoveries.records).toHaveLength(1);
    expect(context.paymentRecoveries.records[0]).toMatchObject({
      reason: "provider_identity_mismatch",
      status: "open",
      paymentId: initiated.payment.id,
      appointmentId: appointment.id,
    });

    // Repeated reconciliation reuses the same recovery record.
    context.gateway.tamperVerification(initiated.payment.tranId!, {
      amountPoisha: 1,
    });
    await context.paymentService.reconcilePayment(ADMIN_ID, initiated.payment.id);
    expect(context.paymentRecoveries.records).toHaveLength(1);
    expect(
      context.scheduling.audits.some(
        (audit) =>
          audit.action === "payment.reconciled" &&
          audit.redactedSummary.includes("manual_review"),
      ),
    ).toBe(true);
  });

  it("durably records a missing provider record without changing payment state", async () => {
    const slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
    });
    const appointment = await createOnlineAppointment(slotId);
    const initiated = await context.paymentService.initiatePayment(
      context.patientId,
      { appointmentId: appointment.id },
    );
    const stored = context.paymentRepository.payments.find(
      (payment) => payment.id === initiated.payment.id,
    );
    if (!stored) {
      throw new Error("Expected a stored payment.");
    }
    stored.stripeCheckoutSessionId = "cs_test_missing_session";

    const result = await context.paymentService.reconcilePayment(
      ADMIN_ID,
      initiated.payment.id,
    );
    expect(result.outcome).toBe("provider_not_found");
    expect(result.payment.status).toBe("pending");
    expect(result.recoveryId).toBeDefined();
    expect(context.paymentRecoveries.records).toHaveLength(1);
    expect(context.paymentRecoveries.records[0]).toMatchObject({
      reason: "provider_record_missing",
      status: "open",
      paymentId: initiated.payment.id,
      appointmentId: appointment.id,
      stripeCheckoutSessionId: "cs_test_missing_session",
    });

    // Repeated reconciliation reuses the durable record.
    await context.paymentService.reconcilePayment(
      ADMIN_ID,
      initiated.payment.id,
    );
    expect(context.paymentRecoveries.records).toHaveLength(1);
    expect(
      context.scheduling.audits.some(
        (audit) =>
          audit.action === "payment.reconciled" &&
          audit.redactedSummary.includes("provider_not_found"),
      ),
    ).toBe(true);
  });

  it("rejects reconciliation for invalid or non-pending payments", async () => {
    await expectAppError(
      context.paymentService.reconcilePayment(ADMIN_ID, "not-an-object-id"),
      400,
      "VALIDATION_ERROR",
    );

    const slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
    });
    const appointment = await createOnlineAppointment(slotId);
    const initiated = await context.paymentService.initiatePayment(
      context.patientId,
      { appointmentId: appointment.id },
    );
    context.gateway.setOutcome(initiated.payment.tranId!, { status: "paid" });
    await context.gateway.deliverWebhook(
      context.paymentService,
      initiated.payment.tranId!,
    );
    await expectAppError(
      context.paymentService.reconcilePayment(ADMIN_ID, initiated.payment.id),
      409,
      "PAYMENT_NOT_RECONCILABLE",
    );
  });

  it("opens one durable recovery record for a duplicate capture", async () => {
    const slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
    });
    const appointment = await createOnlineAppointment(slotId);
    const first = await context.paymentService.initiatePayment(
      context.patientId,
      { appointmentId: appointment.id },
    );
    context.gateway.setOutcome(first.payment.tranId!, {
      status: "paid",
      paidAt: NOW,
    });
    const confirmed = await context.gateway.deliverWebhook(
      context.paymentService,
      first.payment.tranId!,
    );
    expect(confirmed.outcome).toBe("confirmed");

    const secondTranId = `MN${"B".repeat(32)}`;
    const secondPayment = {
      id: "690000000000000000000099",
      appointmentId: appointment.id,
      patientId: context.patientId,
      operatorId: context.operatorId,
      amountPoisha: first.payment.amountPoisha,
      currency: "BDT" as const,
      method: "stripe" as const,
      status: "pending" as const,
      tranId: secondTranId,
      refundedAmountPoisha: 0,
      createdAt: NOW,
      updatedAt: NOW,
    };
    context.paymentRepository.payments.push(secondPayment);
    await context.gateway.createSession({
      paymentId: secondPayment.id,
      transactionId: secondTranId,
      bookingReference: appointment.id,
      appointmentId: appointment.id,
      amountPoisha: secondPayment.amountPoisha,
      currency: "BDT",
      method: "stripe",
    });
    context.gateway.setOutcome(secondTranId, { status: "paid", paidAt: NOW });

    const duplicate = await context.gateway.deliverWebhook(
      context.paymentService,
      secondTranId,
    );
    expect(duplicate.outcome).toBe("duplicate_paid_attempt");
    expect(duplicate.recoveryId).toBeDefined();
    expect(context.paymentRecoveries.records).toHaveLength(1);
    expect(context.paymentRecoveries.records[0]).toMatchObject({
      reason: "duplicate_capture",
      paymentId: secondPayment.id,
      appointmentId: appointment.id,
      amountPoisha: secondPayment.amountPoisha,
    });

    // Repeated delivery of the same capture does not duplicate the record.
    await context.gateway.deliverWebhook(context.paymentService, secondTranId);
    expect(context.paymentRecoveries.records).toHaveLength(1);
  });

  it("fails the webhook when a payment recovery cannot be persisted, then retries safely", async () => {
    const slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
    });
    const appointment = await createOnlineAppointment(slotId);
    const initiated = await context.paymentService.initiatePayment(
      context.patientId,
      { appointmentId: appointment.id },
    );
    const holdExpiry = new Date(NOW.getTime() + 10 * 60 * 1000);
    context.setNow(holdExpiry);
    context.gateway.setOutcome(initiated.payment.tranId!, {
      status: "paid",
      paidAt: holdExpiry,
    });
    const signed = context.gateway.buildWebhook(initiated.payment.tranId!);

    context.paymentRecoveries.failNextCreate = true;
    await expect(
      context.paymentService.handleStripeWebhook(
        signed.payload,
        signed.signature,
      ),
    ).rejects.toThrow("Synthetic recovery persistence failure");
    expect(context.paymentRepository.payments[0]?.status).toBe("paid");
    expect(context.paymentRecoveries.records).toHaveLength(0);

    const retried = await context.paymentService.handleStripeWebhook(
      signed.payload,
      signed.signature,
    );
    expect(retried.outcome).toBe("paid_booking_not_confirmed");
    expect(context.paymentRecoveries.records).toHaveLength(1);

    const unknownSigned = context.gateway.buildWebhook(
      "MNUNKNOWNTRANSACTION",
    );
    context.paymentRecoveries.failNextCreate = true;
    await expect(
      context.paymentService.handleStripeWebhook(
        unknownSigned.payload,
        unknownSigned.signature,
      ),
    ).rejects.toThrow("Synthetic recovery persistence failure");
    expect(context.paymentRecoveries.records).toHaveLength(1);

    const retriedUnknown = await context.paymentService.handleStripeWebhook(
      unknownSigned.payload,
      unknownSigned.signature,
    );
    expect(retriedUnknown.recoveryId).toBeDefined();
    expect(context.paymentRecoveries.records).toHaveLength(2);
  });

  it("handles concurrent duplicate delivery of one verified paid event", async () => {
    const slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
    });
    const appointment = await createOnlineAppointment(slotId);
    const initiated = await context.paymentService.initiatePayment(
      context.patientId,
      { appointmentId: appointment.id },
    );
    context.gateway.setOutcome(initiated.payment.tranId!, {
      status: "paid",
      paidAt: NOW,
    });
    const signed = context.gateway.buildWebhook(initiated.payment.tranId!);

    const [first, second] = await Promise.all([
      context.paymentService.handleStripeWebhook(
        signed.payload,
        signed.signature,
      ),
      context.paymentService.handleStripeWebhook(
        signed.payload,
        signed.signature,
      ),
    ]);
    expect(first.outcome).toBe("confirmed");
    expect(second.outcome).toBe("confirmed");
    expect(
      context.paymentRepository.payments.filter(
        (payment) => payment.status === "paid",
      ),
    ).toHaveLength(1);
    expect(
      context.appointmentRepository.appointments[0]?.status,
    ).toBe("confirmed");
    expect(
      context.scheduling.audits.filter(
        (audit) => audit.action === "payment.paid",
      ),
    ).toHaveLength(1);
  });

  it("handles concurrent admin reconciliation safely", async () => {
    const slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
    });
    const appointment = await createOnlineAppointment(slotId);
    const initiated = await context.paymentService.initiatePayment(
      context.patientId,
      { appointmentId: appointment.id },
    );
    context.gateway.setOutcome(initiated.payment.tranId!, {
      status: "paid",
      paidAt: NOW,
    });

    const results = await Promise.allSettled([
      context.paymentService.reconcilePayment(
        ADMIN_ID,
        initiated.payment.id,
      ),
      context.paymentService.reconcilePayment(
        ADMIN_ID,
        initiated.payment.id,
      ),
    ]);
    expect(results.some((result) => result.status === "fulfilled")).toBe(
      true,
    );
    for (const result of results) {
      if (result.status === "rejected") {
        expect(result.reason).toMatchObject({
          code: "PAYMENT_NOT_RECONCILABLE",
        });
      }
    }
    expect(context.paymentRepository.payments[0]?.status).toBe("paid");
    expect(context.paymentRecoveries.records).toHaveLength(0);
  });

  it("audits each reconciliation outcome with the admin actor", async () => {
    const slotId = context.addSlot({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
    });
    const appointment = await createOnlineAppointment(slotId);
    const initiated = await context.paymentService.initiatePayment(
      context.patientId,
      { appointmentId: appointment.id },
    );

    await context.paymentService.reconcilePayment(
      ADMIN_ID,
      initiated.payment.id,
    );
    expect(
      context.scheduling.audits.find(
        (audit) =>
          audit.action === "payment.reconciled" &&
          audit.redactedSummary.includes("reconciled_pending"),
      ),
    ).toMatchObject({ actorId: ADMIN_ID, actorRole: "admin" });

    context.gateway.setOutcome(initiated.payment.tranId!, {
      status: "paid",
      paidAt: NOW,
    });
    const paid = await context.paymentService.reconcilePayment(
      ADMIN_ID,
      initiated.payment.id,
    );
    expect(paid.outcome).toBe("reconciled_paid");
    expect(
      context.scheduling.audits.some(
        (audit) =>
          audit.action === "payment.reconciled" &&
          audit.redactedSummary.includes("reconciled_paid"),
      ),
    ).toBe(true);
  });
});
