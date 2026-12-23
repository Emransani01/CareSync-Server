import Stripe from "stripe";

import type { StripeConfig } from "../config/stripe.js";
import { CURRENCY_CODE, isValidPoisha } from "../models/shared/money.js";
import {
  PaymentGatewayError,
  type CreatePaymentSessionInput,
  type GatewayRetrieveResult,
  type GatewayVerificationOutcome,
  type GatewayWebhookEvent,
  type PaymentGateway,
  type PaymentSession,
  type PaymentWebhookInput,
} from "./paymentGateway.js";

export const STRIPE_PROVIDER = "stripe" as const;

export interface StripeGatewayClient {
  checkout: {
    sessions: {
      create(
        params: Stripe.Checkout.SessionCreateParams,
        options?: Stripe.RequestOptions,
      ): Promise<Stripe.Checkout.Session>;
      retrieve(sessionId: string): Promise<Stripe.Checkout.Session>;
    };
  };
  paymentIntents: {
    retrieve(paymentIntentId: string): Promise<Stripe.PaymentIntent>;
  };
  webhooks: {
    constructEvent(
      payload: string | Buffer,
      header: string,
      secret: string,
    ): Stripe.Event;
  };
}

export function createStripeGatewayClient(
  secretKey: string,
): StripeGatewayClient {
  const stripe = new Stripe(secretKey);
  return {
    checkout: {
      sessions: {
        create: (params, options) =>
          stripe.checkout.sessions.create(params, options),
        retrieve: (sessionId) =>
          stripe.checkout.sessions.retrieve(sessionId),
      },
    },
    paymentIntents: {
      retrieve: (paymentIntentId) =>
        stripe.paymentIntents.retrieve(paymentIntentId),
    },
    webhooks: {
      constructEvent: (payload, header, secret) =>
        stripe.webhooks.constructEvent(payload, header, secret),
    },
  };
}

export interface StripePaymentGatewayOptions {
  config: StripeConfig;
  client?: StripeGatewayClient;
}

type NormalizedWebhook = Extract<GatewayWebhookEvent, { supported: true }>;

function readMetadata(
  metadata: Stripe.Metadata | null | undefined,
): Record<string, string> {
  if (!metadata) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (typeof value === "string") {
      result[key] = value;
    }
  }
  return result;
}

function paymentIntentIdOf(
  value: string | Stripe.PaymentIntent | null | undefined,
): string | undefined {
  if (typeof value === "string" && value.length > 0) {
    return value;
  }
  if (value && typeof value === "object" && "id" in value) {
    return value.id;
  }
  return undefined;
}

function eventDate(event: Stripe.Event): Date {
  return new Date(event.created * 1000);
}

function isResourceMissing(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "resource_missing"
  );
}

function buildSupportedEvent(
  event: Stripe.Event,
  input: {
    metadata: Record<string, string>;
    clientReferenceId?: string | null;
    amount: number | null | undefined;
    currency: string | null | undefined;
    status: GatewayVerificationOutcome;
    paidAt?: Date;
    failureCode?: string;
    stripeCheckoutSessionId?: string;
    stripePaymentIntentId?: string;
  },
): GatewayWebhookEvent {
  const transactionId =
    input.metadata.tranId ??
    (input.clientReferenceId && input.clientReferenceId.length > 0
      ? input.clientReferenceId
      : undefined);
  const bookingReference =
    input.metadata.appointmentId ?? input.metadata.bookingReference;
  if (
    !transactionId ||
    !bookingReference ||
    typeof input.amount !== "number" ||
    !input.currency
  ) {
    return { valid: false, reason: "invalid_event_payload" };
  }
  const result: NormalizedWebhook = {
    valid: true,
    eventId: event.id,
    eventType: event.type,
    supported: true,
    verification: {
      valid: true,
      transactionId,
      bookingReference,
      amountPoisha: input.amount,
      currency: input.currency.toUpperCase(),
      status: input.status,
      ...(input.paidAt ? { paidAt: input.paidAt } : {}),
      ...(input.failureCode ? { failureCode: input.failureCode } : {}),
    },
    ...(input.stripeCheckoutSessionId
      ? { stripeCheckoutSessionId: input.stripeCheckoutSessionId }
      : {}),
    ...(input.stripePaymentIntentId
      ? { stripePaymentIntentId: input.stripePaymentIntentId }
      : {}),
  };
  return result;
}

/**
 * Stripe Checkout payment gateway. Checkout sessions are created with
 * idempotency keyed by the internal transaction ID so retried initiation calls
 * reuse the same payable session instead of creating multiple charges.
 */
export class StripePaymentGateway implements PaymentGateway {
  public readonly provider = STRIPE_PROVIDER;
  private readonly config: StripeConfig;
  private readonly client: StripeGatewayClient;

  constructor(options: StripePaymentGatewayOptions) {
    this.config = options.config;
    this.client = options.client ?? createStripeGatewayClient(options.config.secretKey);
  }

  async createSession(
    input: CreatePaymentSessionInput,
  ): Promise<PaymentSession> {
    if (
      !input.paymentId ||
      !input.transactionId ||
      !input.bookingReference ||
      !input.appointmentId ||
      !isValidPoisha(input.amountPoisha) ||
      input.amountPoisha <= 0 ||
      input.currency !== CURRENCY_CODE ||
      input.method !== "stripe"
    ) {
      throw new PaymentGatewayError("Invalid Stripe Checkout session input.");
    }

    const metadata = {
      paymentId: input.paymentId,
      tranId: input.transactionId,
      appointmentId: input.appointmentId,
      bookingReference: input.bookingReference,
      amountPoisha: String(input.amountPoisha),
      currency: input.currency,
    };

    let session: Stripe.Checkout.Session;
    try {
      session = await this.client.checkout.sessions.create(
        {
          mode: "payment",
          client_reference_id: input.transactionId,
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: input.currency.toLowerCase(),
                unit_amount: input.amountPoisha,
                product_data: {
                  name: "CareSync consultation",
                  description: `Appointment ${input.appointmentId}`,
                },
              },
            },
          ],
          metadata,
          payment_intent_data: { metadata },
          success_url: this.config.checkoutSuccessUrl,
          cancel_url: this.config.checkoutCancelUrl,
        },
        { idempotencyKey: `caresync_checkout_${input.transactionId}` },
      );
    } catch {
      throw new PaymentGatewayError("Stripe Checkout session creation failed.");
    }

    if (
      !session ||
      typeof session.id !== "string" ||
      session.id.length === 0 ||
      typeof session.url !== "string" ||
      session.url.length === 0
    ) {
      throw new PaymentGatewayError(
        "Stripe Checkout session response was incomplete.",
      );
    }

    return {
      transactionId: input.transactionId,
      providerSessionId: session.id,
      redirectUrl: session.url,
    };
  }

  constructWebhookEvent(input: PaymentWebhookInput): GatewayWebhookEvent {
    let event: Stripe.Event;
    try {
      event = this.client.webhooks.constructEvent(
        input.rawBody,
        input.signature,
        this.config.webhookSecret,
      );
    } catch {
      return { valid: false, reason: "invalid_signature" };
    }

    if (!event || typeof event.id !== "string" || typeof event.type !== "string") {
      return { valid: false, reason: "invalid_event_payload" };
    }

    const eventTime = eventDate(event);

    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object as Stripe.Checkout.Session;
        const metadata = readMetadata(session.metadata);
        const paid = session.payment_status === "paid";
        return buildSupportedEvent(event, {
          metadata,
          clientReferenceId: session.client_reference_id,
          amount: session.amount_total,
          currency: session.currency,
          status: paid ? "paid" : "pending",
          ...(paid ? { paidAt: eventTime } : {}),
          stripeCheckoutSessionId: session.id,
          ...(paymentIntentIdOf(session.payment_intent)
            ? { stripePaymentIntentId: paymentIntentIdOf(session.payment_intent) }
            : {}),
        });
      }
      case "checkout.session.async_payment_succeeded": {
        const session = event.data.object as Stripe.Checkout.Session;
        return buildSupportedEvent(event, {
          metadata: readMetadata(session.metadata),
          clientReferenceId: session.client_reference_id,
          amount: session.amount_total,
          currency: session.currency,
          status: "paid",
          paidAt: eventTime,
          stripeCheckoutSessionId: session.id,
          ...(paymentIntentIdOf(session.payment_intent)
            ? { stripePaymentIntentId: paymentIntentIdOf(session.payment_intent) }
            : {}),
        });
      }
      case "checkout.session.async_payment_failed": {
        const session = event.data.object as Stripe.Checkout.Session;
        return buildSupportedEvent(event, {
          metadata: readMetadata(session.metadata),
          clientReferenceId: session.client_reference_id,
          amount: session.amount_total,
          currency: session.currency,
          status: "failed",
          failureCode: "async_payment_failed",
          stripeCheckoutSessionId: session.id,
          ...(paymentIntentIdOf(session.payment_intent)
            ? { stripePaymentIntentId: paymentIntentIdOf(session.payment_intent) }
            : {}),
        });
      }
      case "checkout.session.expired": {
        const session = event.data.object as Stripe.Checkout.Session;
        return buildSupportedEvent(event, {
          metadata: readMetadata(session.metadata),
          clientReferenceId: session.client_reference_id,
          amount: session.amount_total,
          currency: session.currency,
          status: "cancelled",
          failureCode: "checkout_session_expired",
          stripeCheckoutSessionId: session.id,
          ...(paymentIntentIdOf(session.payment_intent)
            ? { stripePaymentIntentId: paymentIntentIdOf(session.payment_intent) }
            : {}),
        });
      }
      case "payment_intent.succeeded": {
        const intent = event.data.object as Stripe.PaymentIntent;
        return buildSupportedEvent(event, {
          metadata: readMetadata(intent.metadata),
          amount:
            typeof intent.amount_received === "number" &&
            intent.amount_received > 0
              ? intent.amount_received
              : intent.amount,
          currency: intent.currency,
          status: "paid",
          paidAt: eventTime,
          stripePaymentIntentId: intent.id,
        });
      }
      case "payment_intent.processing": {
        const intent = event.data.object as Stripe.PaymentIntent;
        return buildSupportedEvent(event, {
          metadata: readMetadata(intent.metadata),
          amount:
            typeof intent.amount_received === "number" &&
            intent.amount_received > 0
              ? intent.amount_received
              : intent.amount,
          currency: intent.currency,
          status: "pending",
          stripePaymentIntentId: intent.id,
        });
      }
      case "payment_intent.payment_failed": {
        const intent = event.data.object as Stripe.PaymentIntent;
        return buildSupportedEvent(event, {
          metadata: readMetadata(intent.metadata),
          amount: intent.amount,
          currency: intent.currency,
          status: "failed",
          failureCode: intent.last_payment_error?.code ?? "payment_failed",
          stripePaymentIntentId: intent.id,
        });
      }
      case "payment_intent.canceled": {
        const intent = event.data.object as Stripe.PaymentIntent;
        return buildSupportedEvent(event, {
          metadata: readMetadata(intent.metadata),
          amount: intent.amount,
          currency: intent.currency,
          status: "cancelled",
          failureCode: intent.cancellation_reason ?? "payment_canceled",
          stripePaymentIntentId: intent.id,
        });
      }
      default:
        return {
          valid: true,
          eventId: event.id,
          eventType: event.type,
          supported: false,
        };
    }
  }

  async retrieveSession(sessionId: string): Promise<GatewayRetrieveResult> {
    if (typeof sessionId !== "string" || sessionId.length === 0) {
      throw new PaymentGatewayError("Stripe Checkout session id is invalid.");
    }

    let session: Stripe.Checkout.Session;
    try {
      session = await this.client.checkout.sessions.retrieve(sessionId);
    } catch (error) {
      if (isResourceMissing(error)) {
        return { found: false };
      }
      throw new PaymentGatewayError(
        "Stripe Checkout session retrieval failed.",
      );
    }

    if (!session || typeof session.id !== "string") {
      throw new PaymentGatewayError(
        "Stripe Checkout session response was incomplete.",
      );
    }

    const metadata = readMetadata(session.metadata);
    const transactionId =
      metadata.tranId ??
      (typeof session.client_reference_id === "string" &&
      session.client_reference_id.length > 0
        ? session.client_reference_id
        : undefined);
    const bookingReference =
      metadata.appointmentId ?? metadata.bookingReference;
    const paymentIntentId = paymentIntentIdOf(session.payment_intent);
    const paid = session.payment_status === "paid";
    const status: GatewayVerificationOutcome = paid
      ? "paid"
      : session.status === "expired"
        ? "cancelled"
        : "pending";

    return {
      found: true,
      payment: {
        ...(transactionId ? { transactionId } : {}),
        ...(bookingReference ? { bookingReference } : {}),
        ...(typeof session.amount_total === "number"
          ? { amountPoisha: session.amount_total }
          : {}),
        ...(typeof session.currency === "string" && session.currency.length > 0
          ? { currency: session.currency.toUpperCase() }
          : {}),
        status,
        stripeCheckoutSessionId: session.id,
        ...(paymentIntentId ? { stripePaymentIntentId: paymentIntentId } : {}),
      },
    };
  }

  async retrievePaymentIntent(
    paymentIntentId: string,
  ): Promise<GatewayRetrieveResult> {
    if (
      typeof paymentIntentId !== "string" ||
      paymentIntentId.length === 0
    ) {
      throw new PaymentGatewayError("Stripe PaymentIntent id is invalid.");
    }

    let intent: Stripe.PaymentIntent;
    try {
      intent = await this.client.paymentIntents.retrieve(paymentIntentId);
    } catch (error) {
      if (isResourceMissing(error)) {
        return { found: false };
      }
      throw new PaymentGatewayError(
        "Stripe PaymentIntent retrieval failed.",
      );
    }

    if (!intent || typeof intent.id !== "string") {
      throw new PaymentGatewayError(
        "Stripe PaymentIntent response was incomplete.",
      );
    }

    const metadata = readMetadata(intent.metadata);
    const transactionId = metadata.tranId;
    const bookingReference =
      metadata.appointmentId ?? metadata.bookingReference;
    const status: GatewayVerificationOutcome =
      intent.status === "succeeded"
        ? "paid"
        : intent.status === "canceled"
          ? "cancelled"
          : "pending";
    const amount =
      typeof intent.amount_received === "number" &&
      intent.amount_received > 0
        ? intent.amount_received
        : intent.amount;

    return {
      found: true,
      payment: {
        ...(transactionId ? { transactionId } : {}),
        ...(bookingReference ? { bookingReference } : {}),
        ...(typeof amount === "number" ? { amountPoisha: amount } : {}),
        ...(typeof intent.currency === "string" && intent.currency.length > 0
          ? { currency: intent.currency.toUpperCase() }
          : {}),
        status,
        stripePaymentIntentId: intent.id,
        ...(intent.last_payment_error?.code
          ? { failureCode: intent.last_payment_error.code }
          : {}),
      },
    };
  }
}
