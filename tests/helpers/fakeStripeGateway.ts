import Stripe from "stripe";

import type { StripeConfig } from "../../src/config/stripe.js";
import {
  PaymentGatewayError,
  type CreatePaymentSessionInput,
  type GatewayRetrieveResult,
  type GatewayVerificationOutcome,
  type GatewayWebhookEvent,
  type PaymentGateway,
  type PaymentSession,
  type PaymentWebhookInput,
} from "../../src/payments/paymentGateway.js";
import type {
  StripeGatewayClient,
} from "../../src/payments/stripePaymentGateway.js";
import { StripePaymentGateway } from "../../src/payments/stripePaymentGateway.js";
import type { PaymentService } from "../../src/payments/paymentService.js";
import type { StripeWebhookResult } from "../../src/payments/paymentService.js";
import type { CurrencyCode } from "../../src/models/shared/money.js";

export const TEST_STRIPE_WEBHOOK_SECRET = "whsec_caresync_test_secret";
export const TEST_STRIPE_CONFIG: StripeConfig = Object.freeze({
  secretKey: "sk_test_caresync_test_key",
  webhookSecret: TEST_STRIPE_WEBHOOK_SECRET,
  checkoutSuccessUrl:
    "http://localhost:3000/payments/success?session_id={CHECKOUT_SESSION_ID}",
  checkoutCancelUrl: "http://localhost:3000/payments/cancel",
});

const webhookCrypto = new Stripe(TEST_STRIPE_CONFIG.secretKey);

export interface FakeStripeOutcomeInput {
  status: GatewayVerificationOutcome;
  paidAt?: Date;
  failureCode?: string;
}

export interface FakeStripeTamperInput {
  transactionId?: string;
  bookingReference?: string;
  amountPoisha?: number;
  currency?: string;
  status?: GatewayVerificationOutcome;
  paidAt?: Date;
}

interface FakeStripeTransaction {
  transactionId: string;
  sessionId: string;
  paymentIntentId: string;
  bookingReference: string;
  amountPoisha: number;
  currency: CurrencyCode;
  status: GatewayVerificationOutcome;
  paidAt?: Date;
  failureCode?: string;
  tampered?: FakeStripeTamperInput;
}

export interface SignedWebhook {
  payload: string;
  signature: string;
  eventId: string;
  eventType: string;
}

export interface BuildWebhookOptions {
  eventId?: string;
  eventType?: string;
  outcome?: FakeStripeOutcomeInput;
}

/**
 * Test double around the real StripePaymentGateway. Only the outbound Stripe
 * Checkout session creation call is faked; webhook headers are signed and
 * verified with the official Stripe SDK's signature implementation.
 */
export class FakeStripeGateway implements PaymentGateway {
  public readonly provider = "stripe";
  public readonly createSessionCalls: CreatePaymentSessionInput[] = [];
  public failNextCreateSession = false;
  public failNextRetrieve = false;
  public unavailable = false;

  private readonly transactions = new Map<string, FakeStripeTransaction>();
  private readonly gateway: StripePaymentGateway;
  private eventSequence = 0;

  constructor() {
    const client: StripeGatewayClient = {
      checkout: {
        sessions: {
          create: async (params) => {
            const transactionId = params.client_reference_id;
            if (typeof transactionId !== "string" || transactionId.length === 0) {
              throw new Error("Fake Stripe session requires client_reference_id.");
            }
            const sessionId = `cs_test_${transactionId}`;
            const session = {
              id: sessionId,
              object: "checkout.session",
              url: `https://checkout.stripe.test/pay/${sessionId}`,
              client_reference_id: transactionId,
              metadata: params.metadata ?? null,
              payment_intent: `pi_test_${transactionId}`,
              amount_total: params.line_items?.[0]?.price_data?.unit_amount ?? 0,
              currency: params.line_items?.[0]?.price_data?.currency ?? "bdt",
              payment_status: "unpaid",
              status: "open",
            } as unknown as Stripe.Checkout.Session;
            return session;
          },
          retrieve: async (sessionId) => {
            const transaction = [...this.transactions.values()].find(
              (item) => item.sessionId === sessionId,
            );
            if (!transaction) {
              throw Object.assign(new Error("Synthetic missing session"), {
                code: "resource_missing",
              });
            }
            return this.toSession(transaction);
          },
        },
      },
      paymentIntents: {
        retrieve: async (paymentIntentId) => {
          const transaction = [...this.transactions.values()].find(
            (item) => item.paymentIntentId === paymentIntentId,
          );
          if (!transaction) {
            throw Object.assign(new Error("Synthetic missing intent"), {
              code: "resource_missing",
            });
          }
          return this.toPaymentIntent(transaction);
        },
      },
      webhooks: {
        constructEvent: (payload, header, secret) =>
          webhookCrypto.webhooks.constructEvent(payload, header, secret),
      },
    };
    this.gateway = new StripePaymentGateway({
      config: TEST_STRIPE_CONFIG,
      client,
    });
  }

  async createSession(
    input: CreatePaymentSessionInput,
  ): Promise<PaymentSession> {
    this.createSessionCalls.push({ ...input });
    if (this.unavailable || this.failNextCreateSession) {
      this.failNextCreateSession = false;
      throw new PaymentGatewayError("Synthetic Stripe outage.");
    }
    const session = await this.gateway.createSession(input);
    const existing = this.transactions.get(input.transactionId);
    if (existing) {
      return {
        transactionId: existing.transactionId,
        providerSessionId: existing.sessionId,
        redirectUrl: session.redirectUrl,
      };
    }
    this.transactions.set(input.transactionId, {
      transactionId: input.transactionId,
      sessionId: session.providerSessionId,
      paymentIntentId: `pi_test_${input.transactionId}`,
      bookingReference: input.bookingReference,
      amountPoisha: input.amountPoisha,
      currency: input.currency,
      status: "pending",
    });
    return session;
  }

  constructWebhookEvent(input: PaymentWebhookInput): GatewayWebhookEvent {
    return this.gateway.constructWebhookEvent(input);
  }

  private toSession(transaction: FakeStripeTransaction): Stripe.Checkout.Session {
    const tampered = transaction.tampered ?? {};
    const amount = tampered.amountPoisha ?? transaction.amountPoisha;
    const currency = tampered.currency ?? transaction.currency;
    const status = tampered.status ?? transaction.status;
    return {
      id: transaction.sessionId,
      object: "checkout.session",
      amount_total: amount,
      currency: currency.toLowerCase(),
      client_reference_id:
        tampered.transactionId ?? transaction.transactionId,
      metadata: {
        tranId: tampered.transactionId ?? transaction.transactionId,
        appointmentId: tampered.bookingReference ?? transaction.bookingReference,
        amountPoisha: String(amount),
        currency,
      },
      payment_intent: transaction.paymentIntentId,
      payment_status: status === "paid" ? "paid" : "unpaid",
      status:
        status === "cancelled"
          ? "expired"
          : status === "pending"
            ? "open"
            : "complete",
      created: Math.floor(
        (transaction.paidAt ?? new Date("2026-01-01T00:00:00.000Z")).getTime() /
          1000,
      ),
    } as unknown as Stripe.Checkout.Session;
  }

  private toPaymentIntent(
    transaction: FakeStripeTransaction,
  ): Stripe.PaymentIntent {
    const tampered = transaction.tampered ?? {};
    const amount = tampered.amountPoisha ?? transaction.amountPoisha;
    const currency = tampered.currency ?? transaction.currency;
    const status = tampered.status ?? transaction.status;
    return {
      id: transaction.paymentIntentId,
      object: "payment_intent",
      amount,
      amount_received: status === "paid" ? amount : 0,
      currency: currency.toLowerCase(),
      metadata: {
        tranId: tampered.transactionId ?? transaction.transactionId,
        appointmentId: tampered.bookingReference ?? transaction.bookingReference,
        amountPoisha: String(amount),
        currency,
      },
      status:
        status === "paid"
          ? "succeeded"
          : status === "cancelled"
            ? "canceled"
            : "requires_payment_method",
      ...(status === "failed"
        ? { last_payment_error: { code: "card_declined" } }
        : {}),
    } as unknown as Stripe.PaymentIntent;
  }

  async retrieveSession(
    sessionId: string,
  ): Promise<GatewayRetrieveResult> {
    if (this.unavailable || this.failNextRetrieve) {
      this.failNextRetrieve = false;
      throw new PaymentGatewayError("Synthetic Stripe retrieve outage.");
    }
    return this.gateway.retrieveSession(sessionId);
  }

  async retrievePaymentIntent(
    paymentIntentId: string,
  ): Promise<GatewayRetrieveResult> {
    if (this.unavailable || this.failNextRetrieve) {
      this.failNextRetrieve = false;
      throw new PaymentGatewayError("Synthetic Stripe retrieve outage.");
    }
    return this.gateway.retrievePaymentIntent(paymentIntentId);
  }

  getTransaction(transactionId: string): Readonly<FakeStripeTransaction> | undefined {
    const transaction = this.transactions.get(transactionId);
    return transaction ? { ...transaction } : undefined;
  }

  setOutcome(
    transactionId: string,
    outcome: FakeStripeOutcomeInput,
  ): boolean {
    const transaction = this.transactions.get(transactionId);
    if (!transaction) {
      return false;
    }
    transaction.status = outcome.status;
    transaction.failureCode = outcome.failureCode;
    transaction.paidAt =
      outcome.status === "paid"
        ? (outcome.paidAt ?? new Date())
        : undefined;
    return true;
  }

  tamperVerification(
    transactionId: string,
    overrides: FakeStripeTamperInput,
  ): boolean {
    const transaction = this.transactions.get(transactionId);
    if (!transaction) {
      return false;
    }
    transaction.tampered = { ...overrides };
    return true;
  }

  buildWebhook(
    transactionId: string,
    options: BuildWebhookOptions = {},
  ): SignedWebhook {
    this.eventSequence += 1;
    const eventId = options.eventId ?? `evt_test_${this.eventSequence}`;
    const stored = this.transactions.get(transactionId);
    const status = options.outcome?.status ?? stored?.status ?? "paid";
    const transaction: FakeStripeTransaction = stored ?? {
      transactionId,
      sessionId: `cs_test_${transactionId}`,
      paymentIntentId: `pi_test_${transactionId}`,
      bookingReference: "690000000000000000000001",
      amountPoisha: 150_050,
      currency: "BDT",
      status,
    };
    const tampered = stored?.tampered ?? {};
    const metadataTransactionId = tampered.transactionId ?? transaction.transactionId;
    const bookingReference =
      tampered.bookingReference ?? transaction.bookingReference;
    const amountPoisha = tampered.amountPoisha ?? transaction.amountPoisha;
    const currency = tampered.currency ?? transaction.currency;
    const effectiveStatus = tampered.status ?? status;
    const paidAt =
      tampered.paidAt ??
      options.outcome?.paidAt ??
      (effectiveStatus === "paid" ? (stored?.paidAt ?? new Date()) : undefined);
    const failureCode = options.outcome?.failureCode ?? stored?.failureCode;
    const eventType =
      options.eventType ??
      (effectiveStatus === "failed"
        ? "payment_intent.payment_failed"
        : effectiveStatus === "cancelled"
          ? "checkout.session.expired"
          : "checkout.session.completed");
    const created = Math.floor((paidAt ?? new Date()).getTime() / 1000);
    const metadata = {
      tranId: metadataTransactionId,
      appointmentId: bookingReference,
      bookingReference,
      paymentId: "payment-id",
      amountPoisha: String(amountPoisha),
      currency,
    };
    const paymentIntent = transaction.paymentIntentId;
    const sessionObject = {
      id: transaction.sessionId,
      object: "checkout.session",
      amount_total: amountPoisha,
      currency: currency.toLowerCase(),
      client_reference_id: metadataTransactionId,
      metadata,
      payment_intent: paymentIntent,
      payment_status: effectiveStatus === "paid" ? "paid" : "unpaid",
      status:
        effectiveStatus === "cancelled"
          ? "expired"
          : effectiveStatus === "pending"
            ? "open"
            : "complete",
    };

    let dataObject: Record<string, unknown>;
    if (eventType.startsWith("payment_intent.")) {
      dataObject = {
        id: paymentIntent,
        object: "payment_intent",
        amount: amountPoisha,
        amount_received: effectiveStatus === "paid" ? amountPoisha : 0,
        currency: currency.toLowerCase(),
        metadata,
        latest_charge: "ch_test_charge",
        ...(eventType === "payment_intent.payment_failed"
          ? {
              last_payment_error: {
                code: failureCode ?? "card_declined",
                message: "Synthetic decline",
              },
            }
          : {}),
        ...(eventType === "payment_intent.canceled"
          ? { cancellation_reason: "abandoned" }
          : {}),
      };
    } else {
      dataObject = sessionObject;
    }

    const event = {
      id: eventId,
      object: "event",
      api_version: "2025-06-30.basil",
      created,
      data: { object: dataObject },
      livemode: false,
      pending_webhooks: 0,
      request: { id: null, idempotency_key: null },
      type: eventType,
    };
    const payload = JSON.stringify(event);
    const signature = webhookCrypto.webhooks.generateTestHeaderString({
      payload,
      secret: TEST_STRIPE_CONFIG.webhookSecret,
    });
    return { payload, signature, eventId, eventType };
  }

  signedWebhook(
    transactionId: string,
    options: BuildWebhookOptions = {},
  ): SignedWebhook {
    return this.buildWebhook(transactionId, options);
  }

  async deliverWebhook(
    paymentService: PaymentService,
    transactionId: string,
    options: BuildWebhookOptions = {},
  ): Promise<StripeWebhookResult> {
    const signed = this.buildWebhook(transactionId, options);
    return paymentService.handleStripeWebhook(signed.payload, signed.signature);
  }
}
