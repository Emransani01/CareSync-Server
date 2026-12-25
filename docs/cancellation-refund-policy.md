# Cancellation and refund handling

## Current policy and unresolved decision

CareSync does not currently define a cancellation-fee schedule or a patient-facing entitlement to a full versus partial refund. Therefore the server does not infer refund eligibility or calculate a cancellation fee. The safe interim rule is: **an appointment with any captured amount still outstanding cannot be cancelled**. An administrator must use the authorized refund workflow to decide and explicitly submit the amount and reason; cancellation is then available once the captured balance is fully refunded. This is a financial safety gate, not a claim that every cancellation is legally entitled to a full refund.

Product/legal/finance owners still need to define the effective cancellation window, fee/partial-refund rules, Pay-at-Clinic obligations, exceptions, and any provider-specific terms before those rules can be automated.

## Operational workflow

1. Patient or operator requests cancellation from the appointment detail page.
2. If a settled payment has an outstanding captured balance, cancellation is rejected and the patient sees that an administrator must resolve the refund first. The slot remains booked.
3. An authorized admin checks the payment and policy outside this API, then submits an explicit amount, reason, and unique idempotency key at `POST /api/v1/admin/refunds` (or the `Idempotency-Key` header). The server invokes the configured payment gateway; it does not silently treat a request as completed.
4. For `processing`/pending provider outcomes, retain the appointment and slot and reconcile using `POST /api/v1/admin/refunds/:refundId/reconcile`. Failed refund entries remain visible and can be retried with the same ledger identity/idempotency key or reconciled; do not create a new refund key to bypass an unresolved provider result.
5. Once the full captured amount is refunded, patient/operator can retry cancellation. The appointment transition and slot release are transactional and audited.

Unpaid, failed, cancelled, and Pay-at-Clinic appointments with no captured online balance may be cancelled under the existing appointment-state rules. Completed/in-progress appointments are not cancellable. Online payment attempts that are not captured do not create a refund obligation; the payment webhook and conditional appointment transition remain authoritative.

Refund processing is real-money capable in deployed environments. Tests use synthetic repositories/gateways; local development must use Stripe test mode or the mock gateway. Never use production credentials to validate this flow.

## Refund integrity

- Refunds require paid/partially-refunded payments and a positive integer poisha amount.
- The repository reserves cumulative completed plus in-flight refund amounts atomically against the payment's remaining balance.
- Refund ledger id is the provider idempotency key; replay resumes the same ledger entry.
- Webhook/reconciliation operations are idempotent and only authoritative provider outcomes finalize ledger/payment state.
- A gateway failure is recorded as a failed refund attempt without reducing the payment balance; admin reconciliation/retry is required.

## Stale-hold scheduler lease operations

The distributed scheduler lease uses the `scheduler_leases` collection with `_id` equal to the fixed job key `stale-hold-sweep`. MongoDB's built-in unique `_id` index is the only required index; no additional production index migration is needed. Lease acquisition atomically updates only an expired row or a row already owned by that worker, otherwise it attempts an insert and treats duplicate-key as held by another worker. Renewal and release filter by both job key and unique per-run UUID owner. Renewals occur during long sweeps and ownership is checked before every batch. A process crash leaves a lease that expires after the configured TTL; a failed renewal stops later batches. The existing sweep's per-operator lock and conditional transaction remain the final protection for work already in flight.

Before enabling the scheduler operationally, verify the application DB user can read/write this collection and set a lease TTL comfortably longer than one batch's expected worst-case time. Watch the skip/lease-loss logs and failed sweep metrics; expired lease takeover is automatic, but persistent infrastructure errors need operator attention. No actual database or production scheduler settings were changed.
