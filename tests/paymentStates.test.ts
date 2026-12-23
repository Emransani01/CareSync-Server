import { describe, expect, it } from "vitest";

import { PAYMENT_STATUSES } from "../src/models/shared/enums.js";
import {
  isPaidPaymentStatus,
  toSettlementStatus,
} from "../src/payments/paymentStates.js";

describe("payment settlement projection", () => {
  it("maps every persisted status to the assignment's Paid/Unpaid state", () => {
    expect(
      PAYMENT_STATUSES.map((status) => [status, toSettlementStatus(status)]),
    ).toEqual([
      ["pending", "unpaid"],
      ["paid", "paid"],
      ["failed", "unpaid"],
      ["cancelled", "unpaid"],
      ["partially_refunded", "paid"],
      ["refunded", "paid"],
    ]);
  });

  it("stays consistent with the paid-status predicate", () => {
    for (const status of PAYMENT_STATUSES) {
      expect(isPaidPaymentStatus(status)).toBe(
        toSettlementStatus(status) === "paid",
      );
    }
  });
});
