import mongoose, { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import {
  Payment,
  PAYMENT_MODEL_NAME,
  type PaymentFields,
} from "../src/models/Payment.model.js";
import { COLLECTION_NAMES } from "../src/models/shared/collectionNames.js";

const APPOINTMENT_ID = new Types.ObjectId();
const PATIENT_ID = new Types.ObjectId();
const OPERATOR_ID = new Types.ObjectId();

type RawInput = Partial<Record<keyof PaymentFields, unknown>>;

function validInput(
  overrides: Partial<PaymentFields> = {},
): Partial<PaymentFields> {
  return {
    appointmentId: APPOINTMENT_ID,
    patientId: PATIENT_ID,
    operatorId: OPERATOR_ID,
    amountPoisha: 150000,
    method: "sslcommerz",
    ...overrides,
  };
}

async function validationErrorFor(
  input: RawInput,
): Promise<mongoose.Error.ValidationError> {
  const error = await new Payment(input as Partial<PaymentFields>)
    .validate()
    .catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(mongoose.Error.ValidationError);
  return error as mongoose.Error.ValidationError;
}

describe("Payment model registration and conventions", () => {
  it("registers with the explicit payments collection", () => {
    expect(Payment.modelName).toBe("Payment");
    expect(PAYMENT_MODEL_NAME).toBe("Payment");
    expect(Payment.collection.collectionName).toBe("payments");
    expect(COLLECTION_NAMES.payments).toBe("payments");
    expect(mongoose.models.Payment).toBe(Payment);
  });

  it("uses shared schema options and UTC timestamps", () => {
    expect(Payment.schema.options.timestamps).toBe(true);
    expect(Payment.schema.options.versionKey).toBe(false);
    expect(Payment.schema.options.strict).toBe(true);
    expect(Payment.schema.options.autoIndex).toBe(false);
    expect(Payment.schema.path("createdAt")?.instance).toBe("Date");
    expect(Payment.schema.path("updatedAt")?.instance).toBe("Date");
  });

  it("defines only allowlisted paths", () => {
    expect(Object.keys(Payment.schema.paths).sort()).toEqual(
      [
        "appointmentId",
        "patientId",
        "operatorId",
        "amountPoisha",
        "currency",
        "method",
        "status",
        "tranId",
        "stripeCheckoutSessionId",
        "stripePaymentIntentId",
        "paidAt",
        "failedAt",
        "refundedAmountPoisha",
        "refundedAt",
        "_id",
        "createdAt",
        "updatedAt",
      ].sort(),
    );
  });

  it("defines sparse unique tranId and Stripe identity indexes plus query indexes without TTL", () => {
    const indexes = Payment.schema.indexes();
    const tranIdIndex = indexes.find(([fields]) => "tranId" in fields);
    expect(tranIdIndex?.[0]).toEqual({ tranId: 1 });
    expect(tranIdIndex?.[1]).toMatchObject({
      unique: true,
      sparse: true,
      name: "uniq_payments_tran_id",
    });

    const checkoutSessionIndex = indexes.find(
      ([fields]) => "stripeCheckoutSessionId" in fields,
    );
    expect(checkoutSessionIndex?.[0]).toEqual({ stripeCheckoutSessionId: 1 });
    expect(checkoutSessionIndex?.[1]).toMatchObject({
      unique: true,
      sparse: true,
      name: "uniq_payments_stripe_checkout_session_id",
    });

    const paymentIntentIndex = indexes.find(
      ([fields]) => "stripePaymentIntentId" in fields,
    );
    expect(paymentIntentIndex?.[0]).toEqual({ stripePaymentIntentId: 1 });
    expect(paymentIntentIndex?.[1]).toMatchObject({
      unique: true,
      sparse: true,
      name: "uniq_payments_stripe_payment_intent_id",
    });

    expect(
      indexes.find(([fields]) => "appointmentId" in fields)?.[1],
    ).toMatchObject({
      name: "uniq_payments_one_pending_per_appointment",
      unique: true,
      partialFilterExpression: { status: "pending" },
    });
    expect(
      indexes.find(
        ([fields]) =>
          "operatorId" in fields && "status" in fields && "paidAt" in fields,
      )?.[1],
    ).toMatchObject({ name: "idx_payments_operator_status_paid_at" });
    expect(
      indexes.some(([, options]) => options.expireAfterSeconds !== undefined),
    ).toBe(false);
  });

  it("defines admin transaction audit listing indexes for createdAt and status+createdAt", () => {
    const indexes = Payment.schema.indexes();
    expect(
      indexes.find(
        ([fields]) =>
          Object.keys(fields).length === 1 && "createdAt" in fields,
      )?.[1],
    ).toMatchObject({ name: "idx_payments_created_at" });
    expect(
      indexes.find(
        ([fields]) =>
          "status" in fields &&
          "createdAt" in fields &&
          !("paidAt" in fields),
      )?.[1],
    ).toMatchObject({ name: "idx_payments_status_created_at" });
  });
});

describe("Payment fields and validation", () => {
  it("accepts a valid payment with defaults", async () => {
    const payment = new Payment(validInput());
    await expect(payment.validate()).resolves.toBeUndefined();
    expect(payment.currency).toBe("BDT");
    expect(payment.status).toBe("pending");
    expect(payment.refundedAmountPoisha).toBe(0);
    expect(payment.tranId).toBeUndefined();
  });

  it("requires relationships, amount, and method", async () => {
    const error = await validationErrorFor({});
    for (const field of [
      "appointmentId",
      "patientId",
      "operatorId",
      "amountPoisha",
      "method",
    ]) {
      expect(error.errors[field]?.kind).toBe("required");
    }
  });

  it("references Appointment and User with correct refs", () => {
    expect(Payment.schema.path("appointmentId")?.options.ref).toBe(
      "Appointment",
    );
    expect(Payment.schema.path("patientId")?.options.ref).toBe("User");
    expect(Payment.schema.path("operatorId")?.options.ref).toBe("User");
  });

  it("validates amount and refunded amount as integer poisha", async () => {
    for (const value of [-1, 10.5, Number.NaN]) {
      const amountError = await validationErrorFor(
        validInput({ amountPoisha: value }),
      );
      expect(amountError.errors.amountPoisha).toBeDefined();

      const refundError = await validationErrorFor(
        validInput({ refundedAmountPoisha: value }),
      );
      expect(refundError.errors.refundedAmountPoisha).toBeDefined();
    }
  });

  it("prevents refundedAmountPoisha exceeding amountPoisha", async () => {
    const error = await validationErrorFor(
      validInput({ amountPoisha: 1000, refundedAmountPoisha: 1001 }),
    );
    expect(error.errors.refundedAmountPoisha?.kind).toBe("user defined");

    await expect(
      new Payment(
        validInput({ amountPoisha: 1000, refundedAmountPoisha: 1000 }),
      ).validate(),
    ).resolves.toBeUndefined();
  });

  it("validates payment method and status enums", async () => {
    const method = await validationErrorFor(
      validInput({ method: "cash" as never }),
    );
    expect(method.errors.method?.kind).toBe("enum");

    for (const approved of ["stripe", "sslcommerz", "pay_at_clinic"] as const) {
      await expect(
        new Payment(validInput({ method: approved })).validate(),
      ).resolves.toBeUndefined();
    }

    const status = await validationErrorFor(
      validInput({ status: "captured" as never }),
    );
    expect(status.errors.status?.kind).toBe("enum");
  });

  it("trims Stripe checkout session and payment intent identifiers", async () => {
    const payment = new Payment(
      validInput({
        method: "stripe",
        tranId: "  MN-TRAN-1  ",
        stripeCheckoutSessionId: "  cs_test_123  ",
        stripePaymentIntentId: "  pi_test_123  ",
      }),
    );
    await expect(payment.validate()).resolves.toBeUndefined();
    expect(payment.tranId).toBe("MN-TRAN-1");
    expect(payment.stripeCheckoutSessionId).toBe("cs_test_123");
    expect(payment.stripePaymentIntentId).toBe("pi_test_123");
  });

  it("accepts all approved payment statuses and trims tranId", async () => {
    for (const status of [
      "pending",
      "paid",
      "failed",
      "cancelled",
      "partially_refunded",
      "refunded",
    ] as const) {
      await expect(
        new Payment(
          validInput({ status, tranId: "  SYNTHETIC-TRAN-1  " }),
        ).validate(),
      ).resolves.toBeUndefined();
    }
    const payment = new Payment(validInput({ tranId: "  SYNTHETIC-TRAN-1  " }));
    expect(payment.tranId).toBe("SYNTHETIC-TRAN-1");
  });

  it("supports pay-at-clinic without a transaction ID", async () => {
    const payment = new Payment(validInput({ method: "pay_at_clinic" }));
    await expect(payment.validate()).resolves.toBeUndefined();
    expect(payment.tranId).toBeUndefined();
  });
});
