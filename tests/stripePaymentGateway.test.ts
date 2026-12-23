import Stripe from "stripe";
import { describe, expect, it } from "vitest";

import type { StripeConfig } from "../src/config/stripe.js";
import {
  PaymentGatewayError,
  type CreatePaymentSessionInput,
} from "../src/payments/paymentGateway.js";
import {
  StripePaymentGateway,
  type StripeGatewayClient,
} from "../src/payments/stripePaymentGateway.js";

const WEBHOOK_SECRET = "whsec_unit_test_secret";
const stripeCrypto = new Stripe("sk_test_unit_test_key");

const CONFIG: StripeConfig = Object.freeze({
  secretKey: "sk_test_unit_test_key",
  webhookSecret: WEBHOOK_SECRET,
  checkoutSuccessUrl:
    "https://app.caresync.test/payments/success?session_id={CHECKOUT_SESSION_ID}",
  checkoutCancelUrl: "https://app.caresync.test/payments/cancel",
});

const VALID_INPUT: CreatePaymentSessionInput = {
  paymentId: "660000000000000000000010",
  transactionId: "MN0123456789ABCDEF0123456789ABCDEF",
  bookingReference: "660000000000000000000011",
  appointmentId: "660000000000000000000011",
  amountPoisha: 150_050,
  currency: "BDT",
  method: "stripe",
};

function eventEnvelope(
  type: string,
  object: Record<string, unknown>,
  overrides: { id?: string; created?: number } = {},
): Record<string, unknown> {
  return {
    id: overrides.id ?? "evt_test_1",
    object: "event",
    api_version: "2025-06-30.basil",
    created: overrides.created ?? 1_785_578_400,
    data: { object },
    livemode: false,
    pending_webhooks: 0,
    request: { id: null, idempotency_key: null },
    type,
  };
}

function sign(event: Record<string, unknown>, secret = WEBHOOK_SECRET) {
  const payload = JSON.stringify(event);
  const signature = stripeCrypto.webhooks.generateTestHeaderString({
    payload,
    secret,
  });
  return { payload, signature };
}

function gatewayWithCreate(
  create: StripeGatewayClient["checkout"]["sessions"]["create"],
  options: {
    retrieveSession?: StripeGatewayClient["checkout"]["sessions"]["retrieve"];
    retrievePaymentIntent?: StripeGatewayClient["paymentIntents"]["retrieve"];
  } = {},
): StripePaymentGateway {
  const client: StripeGatewayClient = {
    checkout: {
      sessions: {
        create,
        retrieve:
          options.retrieveSession ??
          (async () => {
            throw new Error("Checkout session retrieval was not configured.");
          }),
      },
    },
    paymentIntents: {
      retrieve:
        options.retrievePaymentIntent ??
        (async () => {
          throw new Error("PaymentIntent retrieval was not configured.");
        }),
    },
    webhooks: {
      constructEvent: (payload, header, secret) =>
        stripeCrypto.webhooks.constructEvent(payload, header, secret),
    },
  };
  return new StripePaymentGateway({ config: CONFIG, client });
}

function gatewayForWebhooks(): StripePaymentGateway {
  return gatewayWithCreate(async () => {
    throw new Error("Checkout session creation must not be called in webhook tests.");
  });
}

describe("StripePaymentGateway Checkout session creation", () => {
  it("creates a Stripe Checkout session with idempotency, metadata, and configured return URLs", async () => {
    const calls: Array<{
      params: Stripe.Checkout.SessionCreateParams;
      options?: Stripe.RequestOptions;
    }> = [];
    const gateway = gatewayWithCreate(async (params, options) => {
      calls.push({ params, ...(options ? { options } : {}) });
      return {
        id: "cs_test_created_1",
        url: "https://checkout.stripe.com/c/pay/cs_test_created_1",
      } as Stripe.Checkout.Session;
    });

    const session = await gateway.createSession(VALID_INPUT);

    expect(session).toEqual({
      transactionId: VALID_INPUT.transactionId,
      providerSessionId: "cs_test_created_1",
      redirectUrl: "https://checkout.stripe.com/c/pay/cs_test_created_1",
    });
    expect(calls).toHaveLength(1);
    const { params, options } = calls[0]!;
    expect(options).toEqual({
      idempotencyKey: `caresync_checkout_${VALID_INPUT.transactionId}`,
    });
    expect(params).toMatchObject({
      mode: "payment",
      client_reference_id: VALID_INPUT.transactionId,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: "bdt",
            unit_amount: 150_050,
            product_data: {
              name: "CareSync consultation",
              description: `Appointment ${VALID_INPUT.appointmentId}`,
            },
          },
        },
      ],
      metadata: {
        paymentId: VALID_INPUT.paymentId,
        tranId: VALID_INPUT.transactionId,
        appointmentId: VALID_INPUT.appointmentId,
        bookingReference: VALID_INPUT.bookingReference,
        amountPoisha: "150050",
        currency: "BDT",
      },
      payment_intent_data: {
        metadata: {
          paymentId: VALID_INPUT.paymentId,
          tranId: VALID_INPUT.transactionId,
          appointmentId: VALID_INPUT.appointmentId,
          bookingReference: VALID_INPUT.bookingReference,
          amountPoisha: "150050",
          currency: "BDT",
        },
      },
      success_url: CONFIG.checkoutSuccessUrl,
      cancel_url: CONFIG.checkoutCancelUrl,
    });
  });

  it("rejects invalid inputs and wraps provider failures without leaking provider details", async () => {
    let called = 0;
    const gateway = gatewayWithCreate(async () => {
      called += 1;
      throw new Error("SENSITIVE_PROVIDER_DETAIL");
    });

    for (const invalid of [
      { ...VALID_INPUT, amountPoisha: 0 },
      { ...VALID_INPUT, currency: "USD" as never },
      { ...VALID_INPUT, method: "sslcommerz" as never },
      { ...VALID_INPUT, transactionId: "" },
    ]) {
      await expect(gateway.createSession(invalid)).rejects.toBeInstanceOf(
        PaymentGatewayError,
      );
    }
    expect(called).toBe(0);

    const caught = await gateway
      .createSession(VALID_INPUT)
      .catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(PaymentGatewayError);
    expect((caught as Error).message).toBe(
      "Stripe Checkout session creation failed.",
    );
    expect((caught as Error).message).not.toContain("SENSITIVE_PROVIDER_DETAIL");
    expect(called).toBe(1);

    const incomplete = gatewayWithCreate(async () => {
      return { id: "cs_test_no_url", url: null } as Stripe.Checkout.Session;
    });
    await expect(incomplete.createSession(VALID_INPUT)).rejects.toThrow(
      "Stripe Checkout session response was incomplete.",
    );
  });
});

describe("StripePaymentGateway webhook verification and normalization", () => {
  const metadata = {
    tranId: VALID_INPUT.transactionId,
    appointmentId: VALID_INPUT.appointmentId,
    bookingReference: VALID_INPUT.bookingReference,
  };
  const paidSession = {
    id: "cs_test_1",
    object: "checkout.session",
    amount_total: VALID_INPUT.amountPoisha,
    currency: "bdt",
    client_reference_id: VALID_INPUT.transactionId,
    metadata,
    payment_intent: "pi_test_1",
    payment_status: "paid",
    status: "complete",
  };

  it("verifies the raw-body signature and rejects forged or altered payloads", () => {
    const gateway = gatewayForWebhooks();
    const { payload, signature } = sign(
      eventEnvelope("checkout.session.completed", paidSession),
    );

    const valid = gateway.constructWebhookEvent({ rawBody: payload, signature });
    expect(valid.valid).toBe(true);

    expect(
      gateway.constructWebhookEvent({ rawBody: payload, signature: "" }),
    ).toEqual({ valid: false, reason: "invalid_signature" });
    expect(
      gateway.constructWebhookEvent({
        rawBody: `${payload} `,
        signature,
      }),
    ).toEqual({ valid: false, reason: "invalid_signature" });
    expect(
      gateway.constructWebhookEvent({
        rawBody: payload,
        signature: "t=1,v1=forged",
      }),
    ).toEqual({ valid: false, reason: "invalid_signature" });

    const otherSecret = sign(
      eventEnvelope("checkout.session.completed", paidSession),
      "whsec_wrong_secret",
    );
    expect(
      gateway.constructWebhookEvent({
        rawBody: otherSecret.payload,
        signature: otherSecret.signature,
      }),
    ).toEqual({ valid: false, reason: "invalid_signature" });
  });

  it("normalizes checkout.session.completed paid and unpaid states", () => {
    const gateway = gatewayForWebhooks();

    const paid = sign(eventEnvelope("checkout.session.completed", paidSession));
    expect(
      gateway.constructWebhookEvent({
        rawBody: paid.payload,
        signature: paid.signature,
      }),
    ).toEqual({
      valid: true,
      eventId: "evt_test_1",
      eventType: "checkout.session.completed",
      supported: true,
      stripeCheckoutSessionId: "cs_test_1",
      stripePaymentIntentId: "pi_test_1",
      verification: {
        valid: true,
        transactionId: VALID_INPUT.transactionId,
        bookingReference: VALID_INPUT.appointmentId,
        amountPoisha: VALID_INPUT.amountPoisha,
        currency: "BDT",
        status: "paid",
        paidAt: new Date(1_785_578_400 * 1000),
      },
    });

    const unpaid = sign(
      eventEnvelope("checkout.session.completed", {
        ...paidSession,
        payment_status: "unpaid",
        status: "complete",
      }),
    );
    expect(
      gateway.constructWebhookEvent({
        rawBody: unpaid.payload,
        signature: unpaid.signature,
      }),
    ).toMatchObject({
      valid: true,
      supported: true,
      verification: {
        transactionId: VALID_INPUT.transactionId,
        status: "pending",
      },
    });
    const unpaidResult = gateway.constructWebhookEvent({
      rawBody: unpaid.payload,
      signature: unpaid.signature,
    });
    expect(
      unpaidResult.valid && unpaidResult.supported
        ? unpaidResult.verification.paidAt
        : "unexpected",
    ).toBeUndefined();
  });

  it("normalizes async success, async failure, and expired Checkout sessions", () => {
    const gateway = gatewayForWebhooks();

    const asyncSuccess = sign(
      eventEnvelope("checkout.session.async_payment_succeeded", paidSession),
    );
    expect(
      gateway.constructWebhookEvent({
        rawBody: asyncSuccess.payload,
        signature: asyncSuccess.signature,
      }),
    ).toMatchObject({
      valid: true,
      supported: true,
      verification: { status: "paid" },
    });

    const asyncFailure = sign(
      eventEnvelope("checkout.session.async_payment_failed", {
        ...paidSession,
        payment_status: "unpaid",
      }),
    );
    expect(
      gateway.constructWebhookEvent({
        rawBody: asyncFailure.payload,
        signature: asyncFailure.signature,
      }),
    ).toMatchObject({
      valid: true,
      supported: true,
      verification: {
        status: "failed",
        failureCode: "async_payment_failed",
      },
    });

    const expired = sign(
      eventEnvelope("checkout.session.expired", {
        ...paidSession,
        payment_status: "unpaid",
        status: "expired",
      }),
    );
    expect(
      gateway.constructWebhookEvent({
        rawBody: expired.payload,
        signature: expired.signature,
      }),
    ).toMatchObject({
      valid: true,
      supported: true,
      verification: {
        status: "cancelled",
        failureCode: "checkout_session_expired",
      },
    });
  });

  it("normalizes payment_intent succeeded, processing, failed, and canceled events", () => {
    const gateway = gatewayForWebhooks();
    const intent = {
      id: "pi_test_1",
      object: "payment_intent",
      amount: VALID_INPUT.amountPoisha,
      amount_received: VALID_INPUT.amountPoisha,
      currency: "bdt",
      metadata,
    };

    const succeeded = sign(
      eventEnvelope("payment_intent.succeeded", intent),
    );
    const succeededResult = gateway.constructWebhookEvent({
      rawBody: succeeded.payload,
      signature: succeeded.signature,
    });
    expect(succeededResult).toMatchObject({
      valid: true,
      supported: true,
      stripePaymentIntentId: "pi_test_1",
      verification: {
        valid: true,
        transactionId: VALID_INPUT.transactionId,
        bookingReference: VALID_INPUT.appointmentId,
        amountPoisha: VALID_INPUT.amountPoisha,
        currency: "BDT",
        status: "paid",
      },
    });
    expect(
      succeededResult.valid && succeededResult.supported
        ? succeededResult.stripeCheckoutSessionId
        : "unexpected",
    ).toBeUndefined();

    const processing = sign(
      eventEnvelope("payment_intent.processing", {
        ...intent,
        amount_received: 0,
      }),
    );
    expect(
      gateway.constructWebhookEvent({
        rawBody: processing.payload,
        signature: processing.signature,
      }),
    ).toMatchObject({
      valid: true,
      supported: true,
      verification: { status: "pending", amountPoisha: VALID_INPUT.amountPoisha },
    });

    const failed = sign(
      eventEnvelope("payment_intent.payment_failed", {
        ...intent,
        amount_received: 0,
        last_payment_error: { code: "card_declined" },
      }),
    );
    expect(
      gateway.constructWebhookEvent({
        rawBody: failed.payload,
        signature: failed.signature,
      }),
    ).toMatchObject({
      valid: true,
      supported: true,
      verification: { status: "failed", failureCode: "card_declined" },
    });

    const canceled = sign(
      eventEnvelope("payment_intent.canceled", {
        ...intent,
        amount_received: 0,
        cancellation_reason: "abandoned",
      }),
    );
    expect(
      gateway.constructWebhookEvent({
        rawBody: canceled.payload,
        signature: canceled.signature,
      }),
    ).toMatchObject({
      valid: true,
      supported: true,
      verification: { status: "cancelled", failureCode: "abandoned" },
    });
  });

  it("acknowledges unsupported events and rejects supported events with incomplete identity metadata", () => {
    const gateway = gatewayForWebhooks();
    const unsupported = sign(
      eventEnvelope("customer.created", { id: "cus_test_1", object: "customer" }),
    );
    expect(
      gateway.constructWebhookEvent({
        rawBody: unsupported.payload,
        signature: unsupported.signature,
      }),
    ).toEqual({
      valid: true,
      eventId: "evt_test_1",
      eventType: "customer.created",
      supported: false,
    });

    const missingMetadata = sign(
      eventEnvelope("checkout.session.completed", {
        ...paidSession,
        metadata: {},
        client_reference_id: null,
      }),
    );
    expect(
      gateway.constructWebhookEvent({
        rawBody: missingMetadata.payload,
        signature: missingMetadata.signature,
      }),
    ).toEqual({ valid: false, reason: "invalid_event_payload" });
  });
});

describe("StripePaymentGateway provider retrieval", () => {
  const tranId = VALID_INPUT.transactionId;
  const appointmentId = VALID_INPUT.appointmentId;

  it("maps a paid Checkout session to authoritative payment state", async () => {
    const gateway = gatewayWithCreate(
      async () => {
        throw new Error("not used");
      },
      {
        retrieveSession: async (sessionId) => {
          expect(sessionId).toBe("cs_test_retrieve_1");
          return {
            id: "cs_test_retrieve_1",
            object: "checkout.session",
            amount_total: 150_050,
            currency: "bdt",
            client_reference_id: tranId,
            metadata: { tranId, appointmentId },
            payment_intent: "pi_test_retrieve_1",
            payment_status: "paid",
            status: "complete",
          } as Stripe.Checkout.Session;
        },
      },
    );

    expect(await gateway.retrieveSession("cs_test_retrieve_1")).toEqual({
      found: true,
      payment: {
        transactionId: tranId,
        bookingReference: appointmentId,
        amountPoisha: 150_050,
        currency: "BDT",
        status: "paid",
        stripeCheckoutSessionId: "cs_test_retrieve_1",
        stripePaymentIntentId: "pi_test_retrieve_1",
      },
    });
  });

  it("maps an expired Checkout session to cancelled", async () => {
    const gateway = gatewayWithCreate(
      async () => {
        throw new Error("not used");
      },
      {
        retrieveSession: async () =>
          ({
            id: "cs_test_expired",
            object: "checkout.session",
            amount_total: 150_050,
            currency: "bdt",
            client_reference_id: tranId,
            metadata: { tranId, appointmentId },
            payment_intent: null,
            payment_status: "unpaid",
            status: "expired",
          }) as Stripe.Checkout.Session,
      },
    );

    const expired = await gateway.retrieveSession("cs_test_expired");
    expect(expired.found).toBe(true);
    if (!expired.found) {
      throw new Error("Expected a provider record.");
    }
    expect(expired.payment.status).toBe("cancelled");
  });

  it("maps PaymentIntent states and preserves provider amounts", async () => {
    const intent = (
      status: Stripe.PaymentIntent.Status,
      amountReceived: number,
    ) =>
      ({
        id: "pi_test_retrieve_2",
        object: "payment_intent",
        amount: 150_050,
        amount_received: amountReceived,
        currency: "bdt",
        metadata: { tranId, appointmentId },
        status,
      }) as Stripe.PaymentIntent;

    const succeeded = gatewayWithCreate(
      async () => {
        throw new Error("not used");
      },
      { retrievePaymentIntent: async () => intent("succeeded", 150_050) },
    );
    expect(
      await succeeded.retrievePaymentIntent("pi_test_retrieve_2"),
    ).toMatchObject({
      found: true,
      payment: {
        transactionId: tranId,
        bookingReference: appointmentId,
        amountPoisha: 150_050,
        currency: "BDT",
        status: "paid",
      },
    });

    const canceled = gatewayWithCreate(
      async () => {
        throw new Error("not used");
      },
      { retrievePaymentIntent: async () => intent("canceled", 0) },
    );
    const canceledResult =
      await canceled.retrievePaymentIntent("pi_test_retrieve_2");
    expect(canceledResult.found).toBe(true);
    if (!canceledResult.found) {
      throw new Error("Expected a provider record.");
    }
    expect(canceledResult.payment.status).toBe("cancelled");

    const open = gatewayWithCreate(
      async () => {
        throw new Error("not used");
      },
      {
        retrievePaymentIntent: async () =>
          intent("requires_payment_method", 0),
      },
    );
    const openResult =
      await open.retrievePaymentIntent("pi_test_retrieve_2");
    expect(openResult.found).toBe(true);
    if (!openResult.found) {
      throw new Error("Expected a provider record.");
    }
    expect(openResult.payment.status).toBe("pending");
  });

  it("reports a missing provider record and wraps other provider failures", async () => {
    const missing = gatewayWithCreate(
      async () => {
        throw new Error("not used");
      },
      {
        retrieveSession: async () => {
          throw Object.assign(new Error("missing"), {
            code: "resource_missing",
          });
        },
      },
    );
    expect(await missing.retrieveSession("cs_test_missing")).toEqual({
      found: false,
    });

    const failing = gatewayWithCreate(
      async () => {
        throw new Error("not used");
      },
      {
        retrieveSession: async () => {
          throw new Error("SENSITIVE_PROVIDER_DETAIL");
        },
      },
    );
    await expect(
      failing.retrieveSession("cs_test_failure"),
    ).rejects.toBeInstanceOf(PaymentGatewayError);
  });
});
