import Stripe from "stripe";

import type { StripeConfig } from "../config/stripe.js";
import { CURRENCY_CODE, isValidPoisha } from "../models/shared/money.js";
import {
  RefundGatewayError,
  type CreateRefundRequest,
  type RefundGateway,
  type RefundProviderResult,
  type RefundProviderSnapshot,
  type RefundProviderStatus,
  type RefundRetrieveResult,
  type RetrieveRefundRequest,
} from "./refundGateway.js";

export const STRIPE_REFUND_PROVIDER = "stripe" as const;

export interface StripeRefundClient {
  refunds: {
    create(
      params: Stripe.RefundCreateParams,
      options?: Stripe.RequestOptions,
    ): Promise<Stripe.Refund>;
    retrieve(refundId: string): Promise<Stripe.Refund>;
  };
}

export function createStripeRefundClient(secretKey: string): StripeRefundClient {
  const stripe = new Stripe(secretKey);
  return {
    refunds: {
      create: (params, options) => stripe.refunds.create(params, options),
      retrieve: (refundId) => stripe.refunds.retrieve(refundId),
    },
  };
}

export interface StripeRefundGatewayOptions {
  config: Pick<StripeConfig, "secretKey">;
  client?: StripeRefundClient;
}

function mapRefundStatus(status: Stripe.Refund["status"]): RefundProviderStatus {
  switch (status) {
    case "succeeded":
      return "completed";
    case "failed":
    case "canceled":
      return "failed";
    case "pending":
    case "requires_action":
    default:
      return "pending";
  }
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

function mapRefund(refund: Stripe.Refund): RefundProviderResult {
  const base: RefundProviderResult = {
    status: mapRefundStatus(refund.status),
    gatewayRefundId: refund.id,
  };
  if (refund.status === "succeeded") {
    return {
      ...base,
      processedAt: new Date(refund.created * 1000),
    };
  }
  if (refund.status === "failed" || refund.status === "canceled") {
    return {
      ...base,
      failureCode:
        refund.status === "canceled"
          ? "refund_canceled"
          : (refund.failure_reason ?? "provider_failed"),
    };
  }
  return base;
}

function toSnapshot(refund: Stripe.Refund): RefundProviderSnapshot {
  const paymentIntentId = paymentIntentIdOf(refund.payment_intent);
  const metadataRefundId = refund.metadata?.refundId;
  return {
    gatewayRefundId: refund.id,
    status: mapRefundStatus(refund.status),
    amountPoisha: refund.amount,
    currency: refund.currency.toUpperCase(),
    ...(paymentIntentId ? { paymentIntentId } : {}),
    ...(typeof metadataRefundId === "string" && metadataRefundId.length > 0
      ? { refundId: metadataRefundId }
      : {}),
    ...(refund.status === "failed" || refund.status === "canceled"
      ? {
          failureCode:
            refund.status === "canceled"
              ? "refund_canceled"
              : (refund.failure_reason ?? "provider_failed"),
        }
      : {}),
    ...(refund.status === "succeeded"
      ? { processedAt: new Date(refund.created * 1000) }
      : {}),
  };
}

function isResourceMissing(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "resource_missing"
  );
}

/**
 * Stripe Refund API adapter. Refund creation is idempotent per CareSync refund
 * ledger entry by using its stable refund identifier as the Stripe idempotency
 * key.
 */
export class StripeRefundGateway implements RefundGateway {
  public readonly provider = STRIPE_REFUND_PROVIDER;
  private readonly client: StripeRefundClient;

  constructor(options: StripeRefundGatewayOptions) {
    this.client =
      options.client ?? createStripeRefundClient(options.config.secretKey);
  }

  async createRefund(input: CreateRefundRequest): Promise<RefundProviderResult> {
    if (
      !input.refundId ||
      !input.paymentTransactionId ||
      !input.paymentIntentId ||
      !isValidPoisha(input.amountPoisha) ||
      input.amountPoisha <= 0 ||
      input.currency !== CURRENCY_CODE
    ) {
      throw new RefundGatewayError("Invalid Stripe refund input.");
    }

    let refund: Stripe.Refund;
    try {
      refund = await this.client.refunds.create(
        {
          payment_intent: input.paymentIntentId,
          amount: input.amountPoisha,
          metadata: {
            refundId: input.refundId,
            paymentTransactionId: input.paymentTransactionId,
            currency: input.currency,
          },
        },
        { idempotencyKey: `caresync_refund_${input.refundId}` },
      );
    } catch {
      throw new RefundGatewayError("Stripe refund creation failed.");
    }

    if (!refund || typeof refund.id !== "string" || refund.id.length === 0) {
      throw new RefundGatewayError("Stripe refund response was incomplete.");
    }

    return mapRefund(refund);
  }

  async retrieveRefund(
    input: RetrieveRefundRequest,
  ): Promise<RefundRetrieveResult> {
    if (
      typeof input.gatewayRefundId !== "string" ||
      input.gatewayRefundId.length === 0
    ) {
      throw new RefundGatewayError("Invalid Stripe refund identifier.");
    }

    let refund: Stripe.Refund;
    try {
      refund = await this.client.refunds.retrieve(input.gatewayRefundId);
    } catch (error) {
      if (isResourceMissing(error)) {
        return { found: false };
      }
      throw new RefundGatewayError("Stripe refund retrieval failed.");
    }

    if (!refund || typeof refund.id !== "string" || refund.id.length === 0) {
      throw new RefundGatewayError("Stripe refund response was incomplete.");
    }
    return { found: true, refund: toSnapshot(refund) };
  }
}
