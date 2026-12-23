import type { CurrencyCode } from "../models/shared/money.js";

export interface CreateRefundRequest {
  refundId: string;
  paymentTransactionId: string;
  /** Stripe Payment Intent identifier for the captured payment. */
  paymentIntentId?: string;
  amountPoisha: number;
  currency: CurrencyCode;
}

export type RefundProviderStatus = "completed" | "failed" | "pending";

export interface RefundProviderResult {
  status: RefundProviderStatus;
  gatewayRefundId?: string;
  failureCode?: string;
  processedAt?: Date;
}

/**
 * Authoritative provider refund snapshot used for reconciliation. Identity
 * fields are optional because a provider record may omit them; callers must
 * verify every available field before applying a terminal outcome.
 */
export interface RefundProviderSnapshot {
  gatewayRefundId: string;
  status: RefundProviderStatus;
  amountPoisha?: number;
  currency?: string;
  paymentIntentId?: string;
  /** CareSync refund id echoed in provider metadata, when present. */
  refundId?: string;
  failureCode?: string;
  processedAt?: Date;
}

export type RefundRetrieveResult =
  | { found: false }
  | { found: true; refund: RefundProviderSnapshot };

export interface RetrieveRefundRequest {
  gatewayRefundId: string;
}

/**
 * Provider-neutral refund boundary. The production adapter calls the Stripe
 * Refund API; tests may inject a deterministic adapter.
 */
export interface RefundGateway {
  readonly provider: string;
  createRefund(input: CreateRefundRequest): Promise<RefundProviderResult>;
  retrieveRefund(input: RetrieveRefundRequest): Promise<RefundRetrieveResult>;
}

export class RefundGatewayError extends Error {
  constructor(message = "Synthetic refund gateway failure.") {
    super(message);
    this.name = "RefundGatewayError";
  }
}
