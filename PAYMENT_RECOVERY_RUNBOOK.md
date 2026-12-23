# CareSync Payment Recovery and Manual Compensation Runbook

**Applies to:** CareSync Server payment recovery records (`payment_recoveries`)
**Scope:** Manual operational recovery for captured payments that cannot be applied to a booking or cannot be refunded through the normal in-app refund API.
**Status:** Procedure only. No automatic refund or provider-side action is implemented in P3-T1. Refund reconciliation (PAY-001/PAY-004) remains P3-T2.

---

## 1. Why the in-app refund API cannot always refund these payments

`RefundService.createRefund` only accepts a Payment whose persisted status is `paid` or `partially_refunded`. Some recoveries leave the linked Payment in another state:

| Recovery reason | Linked Payment state | In-app refund possible? |
|---|---|---|
| `late_paid_booking_not_confirmed` | `paid` (booking cancelled) | **Yes** — the payment is paid; use the normal admin refund flow. |
| `duplicate_capture` | `pending` (a second captured charge) | **No** — the local row was never marked paid because another payment owns the appointment. |
| `paid_after_terminal_state` | `failed` / `cancelled` | **No** — the local row is terminal even though Stripe may show a capture. |
| `unknown_paid_event` | no local Payment | **No** — nothing local to refund against. |
| `provider_identity_mismatch` / `provider_record_missing` | any | **No** until identity is confirmed. |

For `late_paid_booking_not_confirmed`, prefer the normal in-app refund flow; the recovery is resolved after the Payment reflects the refund.

## 2. Identifying the captured provider transaction

1. List or open the recovery as an Admin (authenticated admin token):
   - `GET /api/v1/admin/payments/recoveries?status=open`
   - `GET /api/v1/admin/payments/recoveries/:recoveryId`
2. Read the safe references in the recovery record: `paymentId`, `tranId`, `stripeCheckoutSessionId`, `stripePaymentIntentId`, `amountPoisha`, `currency`, `details`, `createdAt`.
3. In the Stripe Dashboard (Test Mode unless a live operation is explicitly approved), locate the Checkout Session or PaymentIntent. Confirm the Charge/PaymentIntent shows **succeeded/captured** and record the provider charge id.
4. Cross-check the local Payment in `GET /api/v1/admin/transactions` (transaction id and booking reference).

Never copy secret keys, webhook secrets, full card data, or raw provider payloads into notes, audit entries, or tickets.

## 3. Verification checklist before any Stripe-side refund

All items must pass; otherwise **STOP** and keep the recovery open:

- [ ] **Provider identity:** the Stripe PaymentIntent/Checkout Session id matches the recovery record, and the charge belongs to the same Stripe account/mode.
- [ ] **Ownership and appointment association:** Stripe metadata `tranId` and `appointmentId`/booking reference match the local Payment and Appointment; patient/operator references match.
- [ ] **Amount and currency:** captured amount equals the recovery/Payment amount in poisha and currency is BDT.
- [ ] **No existing refund:** inspect the Stripe charge/PaymentIntent refunds and the local `refunds` collection for this Payment. If any refund exists (including `processing`), do not issue another.
- [ ] **Provider eligibility:** the charge is captured, not disputed/chargeback, and has refundable balance.
- [ ] **Approval:** a second authorized operator/admin has reviewed the evidence.

## 4. Manual compensation action

1. Issue the refund in the Stripe Dashboard against the verified charge/PaymentIntent (or the approved provider console).
2. Record the provider refund id, amount, currency, timestamp, and operator outside CareSync's secrets (for example in the incident ticket).
3. Do **not** mark the recovery resolved before the provider confirms the refund.
4. When the refund is confirmed, close the recovery:
   ```http
   POST /api/v1/admin/payments/recoveries/:recoveryId/resolve
   Authorization: Bearer <admin access token>
   Content-Type: application/json

   {
     "status": "resolved",
     "note": "Stripe refund re_... confirmed for 1500.50 BDT on 2026-01-01; ticket CS-123",
     "acknowledge": { "paymentId": "<linked payment id>", "amountPoisha": 150050 },
     "overrideUnresolved": true
   }
   ```
   `overrideUnresolved: true` is required whenever the local Payment cannot reflect the provider refund (duplicate/terminal/unknown). The audit entry records the override, the Payment state at resolution, and the note.
5. For a `late_paid_booking_not_confirmed` recovery, use the normal refund API first. Once the Payment is `refunded` (or fully refunded by amount), resolve the recovery **without** an override.

## 5. When verification is incomplete

- Keep the recovery `open`; do not use `ignored` to hide an unresolved capture.
- Escalate to the payment owner with: recovery id, local Payment id, provider ids, amount, what is ambiguous, and what evidence is missing.
- If the event is confirmed unrelated (for example a foreign/test event with no CareSync funds), `ignored` is allowed with a mandatory note and, for payment-linked records, the acknowledgement fields.

## 6. Boundaries

- No automatic refund execution exists in P3-T1.
- No new Stripe admin action or provider mutation endpoint is added by this runbook.
- Automated refund reconciliation and replay recovery belong to P3-T2 (PAY-001, PAY-004).
- Recovery records have no TTL and must not be deleted while the discrepancy may still matter.
