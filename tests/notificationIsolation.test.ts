import { describe, expect, it } from "vitest";

import { AppointmentService } from "../src/appointments/appointmentService.js";
import type { NotificationSink } from "../src/notifications/notificationSink.js";
import { PaymentService } from "../src/payments/paymentService.js";
import { ScheduleLockService } from "../src/scheduling/scheduleLockService.js";
import { FakeStripeGateway } from "./helpers/fakeStripeGateway.js";
import { InMemoryAppointmentRepository } from "./helpers/inMemoryAppointmentRepository.js";
import { InMemoryPaymentRecoveryRepository } from "./helpers/inMemoryPaymentRecoveryRepository.js";
import { InMemoryPaymentRepository } from "./helpers/inMemoryPaymentRepository.js";
import { InMemorySchedulingRepository } from "./helpers/inMemorySchedulingRepository.js";

const NOW = new Date("2026-08-01T10:00:00.000Z");
const MONDAY_0900 = new Date("2026-08-03T03:00:00.000Z");
const MONDAY_0930 = new Date("2026-08-03T03:30:00.000Z");

const throwingNotifier: NotificationSink = {
  async notify() {
    throw new Error("Synthetic notification outage.");
  },
};

describe("notification failure isolation", () => {
  it("does not break booking or verified payment confirmation when notifications fail", async () => {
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
    const slotId = "670000000000000000000001";
    scheduling.slots.push({
      id: slotId,
      operatorId,
      clinicId,
      departmentId,
      availabilityRuleId: "680000000000000000000001",
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
      mode: "online",
      feePoisha: 150_050,
      status: "available",
      createdAt: NOW,
      updatedAt: NOW,
    });

    const appointmentRepository = new InMemoryAppointmentRepository(
      scheduling,
      now,
    );
    const lockService = new ScheduleLockService({ repository: scheduling, now });
    const appointmentService = new AppointmentService({
      repository: appointmentRepository,
      lockService,
      notifier: throwingNotifier,
      now,
    });
    const paymentRepository = new InMemoryPaymentRepository(scheduling, now);
    const gateway = new FakeStripeGateway();
    const paymentService = new PaymentService({
      repository: paymentRepository,
      appointmentRepository,
      appointmentService,
      gateway,
      recoveries: new InMemoryPaymentRecoveryRepository(now),
      notifier: throwingNotifier,
      now,
    });

    const appointment = await appointmentService.createAppointment(patientId, {
      slotId,
      paymentMethod: "stripe",
    });
    expect(appointment.status).toBe("pending");
    expect(scheduling.slots[0]?.status).toBe("held");

    const initiated = await paymentService.initiatePayment(patientId, {
      appointmentId: appointment.id,
    });
    const tranId = initiated.payment.tranId!;
    gateway.setOutcome(tranId, {
      status: "paid",
      paidAt: new Date(NOW.getTime() + 60_000),
    });
    currentNow = new Date(NOW.getTime() + 60_000);
    const callback = await gateway.deliverWebhook(paymentService, tranId);
    expect(callback.outcome).toBe("confirmed");
    expect(callback.payment.status).toBe("paid");
    expect(callback.appointment).toMatchObject({
      id: appointment.id,
      status: "confirmed",
    });
    expect(scheduling.slots[0]?.status).toBe("booked");
  });
});
