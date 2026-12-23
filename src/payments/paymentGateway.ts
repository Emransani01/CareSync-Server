import type { CurrencyCode } from "../models/shared/money.js";

export type StripePaymentMethod = "stripe";

export interface CreatePaymentSessionInput {
  paymentId: string;
  transactionId: string;
  bookingReference: string;
  appointmentId: string;
  amountPoisha: number;
  currency: CurrencyCode;
  method: StripePaymentMethod;
}

export interface PaymentSession {
  transactionId: string;
  /** Provider-side checkout session identifier (for example `cs_test_...`). */
  providerSessionId: string;
  redirectUrl: string;
}

export type GatewayVerificationOutcome = "pending" | "paid" | "failed" | "cancelled";

/**
 * Server-side verified transaction state returned by the provider. Browser
 * redirect/query values are never accepted as authoritative.
 */
export type GatewayVerificationResult =
  | { valid: false; reason?: string }
  | {
      valid: true;
      transactionId: string;
      bookingReference: string;
      amountPoisha: number;
      currency: string;
      status: GatewayVerificationOutcome;
      paidAt?: Date;
      failureCode?: string;
    };

/**
 * Authoritative provider state retrieved directly from Stripe during
 * reconciliation. Fields are optional because a provider record may be
 * incomplete; the caller must verify every identity field before applying it.
 */
export interface GatewayRetrievedPayment {
  transactionId?: string;
  bookingReference?: string;
  amountPoisha?: number;
  currency?: string;
  status: GatewayVerificationOutcome;
  paidAt?: Date;
  failureCode?: string;
  stripeCheckoutSessionId?: string;
  stripePaymentIntentId?: string;
}

export type GatewayRetrieveResult =
  | { found: false }
  | { found: true; payment: GatewayRetrievedPayment };

export interface PaymentWebhookInput {
  /** Raw, unparsed request body used for signature verification. */
  rawBody: Buffer | string;
  signature: string;
}

export type GatewayWebhookEvent =
  | { valid: false; reason?: string }
  | {
      valid: true;
      eventId: string;
      eventType: string;
      supported: false;
    }
  | {
      valid: true;
      eventId: string;
      eventType: string;
      supported: true;
      verification: Extract<GatewayVerificationResult, { valid: true }>;
      stripeCheckoutSessionId?: string;
      stripePaymentIntentId?: string;
    };

/**
 * Provider-neutral payment gateway boundary. The production adapter is Stripe
 * Checkout; webhook events are verified from the raw request body and are the
 * authoritative source of payment status.
 */
export interface PaymentGateway {
  readonly provider: string;
  createSession(input: CreatePaymentSessionInput): Promise<PaymentSession>;
  constructWebhookEvent(input: PaymentWebhookInput): GatewayWebhookEvent;
  /** Retrieves the authoritative state of a Checkout Session by id. */
  retrieveSession(sessionId: string): Promise<GatewayRetrieveResult>;
  /** Retrieves the authoritative state of a PaymentIntent by id. */
  retrievePaymentIntent(
    paymentIntentId: string,
  ): Promise<GatewayRetrieveResult>;
}

export class PaymentGatewayError extends Error {
  constructor(message = "Payment gateway failure.") {
    super(message);
    this.name = "PaymentGatewayError";
  }
}
