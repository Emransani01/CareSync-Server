import { randomBytes } from "node:crypto";

import {
  CURRENCY_CODE,
  isValidPoisha,
} from "../models/shared/money.js";
import {
  RefundGatewayError,
  type CreateRefundRequest,
  type RefundGateway,
  type RefundProviderResult,
  type RefundProviderSnapshot,
  type RefundProviderStatus,
  type RefundRetrieveResult,
} from "./refundGateway.js";

export const MOCK_REFUND_PROVIDER = "sslcommerz-refund-mock" as const;

export interface MockRefundOutcome {
  status: RefundProviderStatus;
  failureCode?: string;
}

/**
 * Synthetic provider used for tests and local development. It makes no
 * network calls and never holds credentials. The configured outcome applies
 * to every new refund until changed; stored refunds can be updated by id to
 * simulate provider-side reconciliation.
 */
export class MockRefundGateway implements RefundGateway {
  public readonly provider = MOCK_REFUND_PROVIDER;
  public readonly calls: CreateRefundRequest[] = [];
  public failNextRefund = false;
  public failNextRetrieve = false;
  public outcome: MockRefundOutcome = { status: "completed" };

  private readonly refunds = new Map<string, RefundProviderSnapshot>();

  setOutcome(outcome: MockRefundOutcome): void {
    this.outcome = { ...outcome };
  }

  setRefundOutcome(
    gatewayRefundId: string,
    outcome: MockRefundOutcome,
  ): boolean {
    const existing = this.refunds.get(gatewayRefundId);
    if (!existing) {
      return false;
    }
    this.refunds.set(gatewayRefundId, {
      ...existing,
      status: outcome.status,
      ...(outcome.failureCode ? { failureCode: outcome.failureCode } : {}),
    });
    return true;
  }

  tamperRefund(
    gatewayRefundId: string,
    overrides: Partial<RefundProviderSnapshot>,
  ): boolean {
    const existing = this.refunds.get(gatewayRefundId);
    if (!existing) {
      return false;
    }
    this.refunds.set(gatewayRefundId, { ...existing, ...overrides });
    return true;
  }

  async createRefund(
    input: CreateRefundRequest,
  ): Promise<RefundProviderResult> {
    this.calls.push({ ...input });
    if (this.failNextRefund) {
      this.failNextRefund = false;
      throw new RefundGatewayError();
    }
    if (
      !input.refundId ||
      !input.paymentTransactionId ||
      !isValidPoisha(input.amountPoisha) ||
      input.amountPoisha <= 0 ||
      input.currency !== CURRENCY_CODE
    ) {
      throw new RefundGatewayError("Invalid synthetic refund input.");
    }

    const gatewayRefundId = `RF${randomBytes(12).toString("hex").toUpperCase()}`;
    this.refunds.set(gatewayRefundId, {
      gatewayRefundId,
      status: this.outcome.status,
      amountPoisha: input.amountPoisha,
      currency: input.currency,
      refundId: input.refundId,
      ...(input.paymentIntentId
        ? { paymentIntentId: input.paymentIntentId }
        : {}),
      ...(this.outcome.failureCode
        ? { failureCode: this.outcome.failureCode }
        : {}),
    });
    return {
      status: this.outcome.status,
      gatewayRefundId,
      ...(this.outcome.failureCode
        ? { failureCode: this.outcome.failureCode }
        : {}),
      processedAt: new Date(),
    };
  }

  async retrieveRefund(input: {
    gatewayRefundId: string;
  }): Promise<RefundRetrieveResult> {
    if (this.failNextRetrieve) {
      this.failNextRetrieve = false;
      throw new RefundGatewayError("Synthetic refund retrieval failure.");
    }
    const refund = this.refunds.get(input.gatewayRefundId);
    return refund ? { found: true, refund: { ...refund } } : { found: false };
  }
}
