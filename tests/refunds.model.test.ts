import mongoose, { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import {
  Refund,
  REFUND_MODEL_NAME,
  isRefundWithinRemainingAmount,
  type RefundFields,
} from "../src/models/Refund.model.js";
import { COLLECTION_NAMES } from "../src/models/shared/collectionNames.js";

const PAYMENT_ID = new Types.ObjectId();
const APPOINTMENT_ID = new Types.ObjectId();
const PATIENT_ID = new Types.ObjectId();
const OPERATOR_ID = new Types.ObjectId();

type RawInput = Partial<Record<keyof RefundFields, unknown>>;

function validInput(
  overrides: Partial<RefundFields> = {},
): Partial<RefundFields> {
  return {
    paymentId: PAYMENT_ID,
    appointmentId: APPOINTMENT_ID,
    patientId: PATIENT_ID,
    operatorId: OPERATOR_ID,
    amountPoisha: 50000,
    idempotencyKey: "synthetic-refund-key-1",
    ...overrides,
  };
}

async function validationErrorFor(
  input: RawInput,
): Promise<mongoose.Error.ValidationError> {
  const error = await new Refund(input as Partial<RefundFields>)
    .validate()
    .catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(mongoose.Error.ValidationError);
  return error as mongoose.Error.ValidationError;
}

describe("Refund model registration and conventions", () => {
  it("registers with the explicit refunds collection", () => {
    expect(Refund.modelName).toBe("Refund");
    expect(REFUND_MODEL_NAME).toBe("Refund");
    expect(Refund.collection.collectionName).toBe("refunds");
    expect(COLLECTION_NAMES.refunds).toBe("refunds");
    expect(mongoose.models.Refund).toBe(Refund);
  });

  it("uses shared schema options and UTC timestamps", () => {
    expect(Refund.schema.options.timestamps).toBe(true);
    expect(Refund.schema.options.versionKey).toBe(false);
    expect(Refund.schema.options.strict).toBe(true);
    expect(Refund.schema.options.autoIndex).toBe(false);
    expect(Refund.schema.path("createdAt")?.instance).toBe("Date");
    expect(Refund.schema.path("updatedAt")?.instance).toBe("Date");
  });

  it("defines only allowlisted paths", () => {
    expect(Object.keys(Refund.schema.paths).sort()).toEqual(
      [
        "paymentId",
        "appointmentId",
        "patientId",
        "operatorId",
        "amountPoisha",
        "currency",
        "reason",
        "idempotencyKey",
        "status",
        "gatewayRefundId",
        "requestedBy",
        "processedBy",
        "processedAt",
        "completedAt",
        "failedAt",
        "lastReconciledAt",
        "providerFailureCode",
        "notes",
        "_id",
        "createdAt",
        "updatedAt",
      ].sort(),
    );
  });

  it("defines unique idempotency key, sparse unique gateway refund ID, and query indexes", () => {
    const indexes = Refund.schema.indexes();
    const idempotency = indexes.find(([fields]) => "idempotencyKey" in fields);
    const gateway = indexes.find(([fields]) => "gatewayRefundId" in fields);

    expect(idempotency?.[0]).toEqual({ idempotencyKey: 1 });
    expect(idempotency?.[1]).toMatchObject({
      unique: true,
      name: "uniq_refunds_idempotency_key",
    });
    expect(gateway?.[0]).toEqual({ gatewayRefundId: 1 });
    expect(gateway?.[1]).toMatchObject({
      unique: true,
      sparse: true,
      name: "uniq_refunds_gateway_refund_id",
    });
    expect(
      indexes.find(
        ([fields]) => "paymentId" in fields && "status" in fields,
      )?.[1],
    ).toMatchObject({ name: "idx_refunds_payment_status" });
    expect(
      indexes.some(([, options]) => options.expireAfterSeconds !== undefined),
    ).toBe(false);
  });
});

describe("Refund fields, ledger validation, and statuses", () => {
  it("accepts a valid refund with defaults", async () => {
    const refund = new Refund(validInput());
    await expect(refund.validate()).resolves.toBeUndefined();
    expect(refund.currency).toBe("BDT");
    expect(refund.status).toBe("pending");
    expect(refund.gatewayRefundId).toBeUndefined();
  });

  it("requires relationships, amount, and idempotency key", async () => {
    const error = await validationErrorFor({});
    for (const field of [
      "paymentId",
      "appointmentId",
      "patientId",
      "operatorId",
      "amountPoisha",
      "idempotencyKey",
    ]) {
      expect(error.errors[field]?.kind).toBe("required");
    }
  });

  it("references Payment, Appointment, and User", () => {
    expect(Refund.schema.path("paymentId")?.options.ref).toBe("Payment");
    expect(Refund.schema.path("appointmentId")?.options.ref).toBe(
      "Appointment",
    );
    expect(Refund.schema.path("patientId")?.options.ref).toBe("User");
    expect(Refund.schema.path("operatorId")?.options.ref).toBe("User");
  });

  it("validates amountPoisha as non-negative safe integer and trims idempotencyKey", async () => {
    for (const amountPoisha of [-1, 10.5, Number.NaN]) {
      const error = await validationErrorFor(validInput({ amountPoisha }));
      expect(error.errors.amountPoisha).toBeDefined();
    }

    const refund = new Refund(
      validInput({ idempotencyKey: "  synthetic-key-2  " }),
    );
    expect(refund.idempotencyKey).toBe("synthetic-key-2");
  });

  it("checks remaining refundable amount with integer poisha only", () => {
    expect(isRefundWithinRemainingAmount(300, 200, 1000)).toBe(true);
    expect(isRefundWithinRemainingAmount(300, 700, 1000)).toBe(true);
    expect(isRefundWithinRemainingAmount(301, 700, 1000)).toBe(false);
    expect(isRefundWithinRemainingAmount(1, -1, 1000)).toBe(false);
    expect(isRefundWithinRemainingAmount(1.5, 0, 1000)).toBe(false);
  });

  it("validates refund statuses and enum rejection", async () => {
    for (const status of [
      "pending",
      "processing",
      "completed",
      "failed",
      "cancelled",
    ] as const) {
      await expect(
        new Refund(validInput({ status })).validate(),
      ).resolves.toBeUndefined();
    }
    const error = await validationErrorFor(
      validInput({ status: "refunded" as never }),
    );
    expect(error.errors.status?.kind).toBe("enum");
  });
});
