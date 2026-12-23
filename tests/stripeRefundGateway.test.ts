import { describe, expect, it } from "vitest";

import {
  RefundGatewayError,
  type CreateRefundRequest,
} from "../src/refunds/refundGateway.js";
import {
  StripeRefundGateway,
  type StripeRefundClient,
} from "../src/refunds/stripeRefundGateway.js";

const CONFIG = { secretKey: "sk_test_unit_test_key" };
const REFUND_INPUT: CreateRefundRequest = {
  refundId: "660000000000000000000020",
  paymentTransactionId: "MN0123456789ABCDEF0123456789ABCDEF",
  paymentIntentId: "pi_test_1",
  amountPoisha: 50_050,
  currency: "BDT",
};

function refundGatewayWith(
  create: StripeRefundClient["refunds"]["create"],
  retrieve: StripeRefundClient["refunds"]["retrieve"] = async () => {
    throw new Error("Synthetic refund retrieval was not configured.");
  },
): StripeRefundGateway {
  return new StripeRefundGateway({
    config: CONFIG,
    client: { refunds: { create, retrieve } },
  });
}

describe("StripeRefundGateway", () => {
  it("creates a Stripe refund against the payment intent with an idempotency key and metadata", async () => {
    const calls: Array<{
      params: Parameters<StripeRefundClient["refunds"]["create"]>[0];
      options?: Parameters<StripeRefundClient["refunds"]["create"]>[1];
    }> = [];
    const gateway = refundGatewayWith(async (params, options) => {
      calls.push({ params, ...(options ? { options } : {}) });
      return {
        id: "re_test_1",
        status: "succeeded",
        created: 1_785_578_400,
      } as Awaited<ReturnType<StripeRefundClient["refunds"]["create"]>>;
    });

    const result = await gateway.createRefund(REFUND_INPUT);

    expect(result).toEqual({
      status: "completed",
      gatewayRefundId: "re_test_1",
      processedAt: new Date(1_785_578_400 * 1000),
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.params).toEqual({
      payment_intent: "pi_test_1",
      amount: 50_050,
      metadata: {
        refundId: REFUND_INPUT.refundId,
        paymentTransactionId: REFUND_INPUT.paymentTransactionId,
        currency: "BDT",
      },
    });
    expect(calls[0]?.options).toEqual({
      idempotencyKey: `caresync_refund_${REFUND_INPUT.refundId}`,
    });
  });

  it("maps pending, requires_action, failed, and canceled Stripe refund statuses", async () => {
    const cases = [
      {
        stripeStatus: "pending",
        expected: {
          status: "pending",
          gatewayRefundId: "re_test_2",
        },
      },
      {
        stripeStatus: "requires_action",
        expected: {
          status: "pending",
          gatewayRefundId: "re_test_2",
        },
      },
      {
        stripeStatus: "failed",
        failure_reason: "expired_or_canceled_card",
        expected: {
          status: "failed",
          gatewayRefundId: "re_test_2",
          failureCode: "expired_or_canceled_card",
        },
      },
      {
        stripeStatus: "canceled",
        expected: {
          status: "failed",
          gatewayRefundId: "re_test_2",
          failureCode: "refund_canceled",
        },
      },
    ] as const;

    for (const testCase of cases) {
      const gateway = refundGatewayWith(async () => {
        return {
          id: "re_test_2",
          status: testCase.stripeStatus,
          failure_reason:
            "failure_reason" in testCase ? testCase.failure_reason : null,
          created: 1_785_578_400,
        } as Awaited<ReturnType<StripeRefundClient["refunds"]["create"]>>;
      });
      await expect(gateway.createRefund(REFUND_INPUT)).resolves.toEqual(
        testCase.expected,
      );
    }
  });

  it("rejects missing payment intent identity before calling Stripe", async () => {
    let called = 0;
    const gateway = refundGatewayWith(async () => {
      called += 1;
      throw new Error("must not be called");
    });

    await expect(
      gateway.createRefund({ ...REFUND_INPUT, paymentIntentId: undefined }),
    ).rejects.toBeInstanceOf(RefundGatewayError);
    await expect(
      gateway.createRefund({ ...REFUND_INPUT, amountPoisha: 0 }),
    ).rejects.toBeInstanceOf(RefundGatewayError);
    expect(called).toBe(0);
  });

  it("wraps Stripe API failures without leaking provider details", async () => {
    const gateway = refundGatewayWith(async () => {
      throw new Error("SENSITIVE_STRIPE_FAILURE_DETAIL");
    });
    const caught = await gateway
      .createRefund(REFUND_INPUT)
      .catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(RefundGatewayError);
    expect((caught as Error).message).toBe("Stripe refund creation failed.");
    expect((caught as Error).message).not.toContain("SENSITIVE_STRIPE_FAILURE_DETAIL");
  });

  it("retrieves an authoritative provider refund snapshot with identity fields", async () => {
    let requestedId = "";
    const gateway = refundGatewayWith(
      async () => {
        throw new Error("not used");
      },
      async (refundId) => {
        requestedId = refundId;
        return {
          id: refundId,
          object: "refund",
          status: "succeeded",
          amount: 50_050,
          currency: "bdt",
          payment_intent: "pi_test_1",
          metadata: { refundId: REFUND_INPUT.refundId },
          created: 1_785_578_400,
        } as unknown as Awaited<
          ReturnType<StripeRefundClient["refunds"]["retrieve"]>
        >;
      },
    );

    const retrieved = await gateway.retrieveRefund({
      gatewayRefundId: "re_test_retrieve_1",
    });
    expect(requestedId).toBe("re_test_retrieve_1");
    expect(retrieved).toEqual({
      found: true,
      refund: {
        gatewayRefundId: "re_test_retrieve_1",
        status: "completed",
        amountPoisha: 50_050,
        currency: "BDT",
        paymentIntentId: "pi_test_1",
        refundId: REFUND_INPUT.refundId,
        processedAt: new Date(1_785_578_400 * 1000),
      },
    });
  });

  it("maps failed and canceled retrieval states", async () => {
    for (const [status, expected] of [
      ["failed", "failed"],
      ["canceled", "failed"],
      ["pending", "pending"],
      ["requires_action", "pending"],
    ] as const) {
      const gateway = refundGatewayWith(
        async () => {
          throw new Error("not used");
        },
        async (refundId) =>
          ({
            id: refundId,
            status,
            amount: 50_050,
            currency: "bdt",
            failure_reason: status === "failed" ? "expired" : null,
          }) as unknown as Awaited<
            ReturnType<StripeRefundClient["refunds"]["retrieve"]>
          >,
      );
      const retrieved = await gateway.retrieveRefund({
        gatewayRefundId: "re_test_status",
      });
      expect(retrieved.found).toBe(true);
      if (retrieved.found) {
        expect(retrieved.refund.status).toBe(expected);
      }
    }
  });

  it("reports a missing provider refund and wraps other retrieval failures", async () => {
    const missing = refundGatewayWith(
      async () => {
        throw new Error("not used");
      },
      async () => {
        throw Object.assign(new Error("missing"), {
          code: "resource_missing",
        });
      },
    );
    expect(
      await missing.retrieveRefund({ gatewayRefundId: "re_missing" }),
    ).toEqual({ found: false });

    const failing = refundGatewayWith(
      async () => {
        throw new Error("not used");
      },
      async () => {
        throw new Error("SENSITIVE_STRIPE_RETRIEVE_FAILURE");
      },
    );
    const caught = await failing
      .retrieveRefund({ gatewayRefundId: "re_failure" })
      .catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(RefundGatewayError);
    expect((caught as Error).message).toBe("Stripe refund retrieval failed.");
    expect((caught as Error).message).not.toContain(
      "SENSITIVE_STRIPE_RETRIEVE_FAILURE",
    );
  });
});
