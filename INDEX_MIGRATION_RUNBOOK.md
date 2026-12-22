# CareSync Database Index Bootstrap and Migration Runbook

**Applies to:** CareSync Server (`server/`) MongoDB indexes  
**Task:** Phase 3 P3-T4 — Database Integrity Foundation (DB-001, DB-002, PAY-006)  
**Status:** Manual command and runbook added. No live/production MongoDB was connected to, migrated, or verified in the implementation pass.

---

## 1. Policy

- Every Mongoose schema uses `MODEL_SCHEMA_OPTIONS` with `autoIndex: false`.
- Development/test may opt into automatic index creation through the existing index policy, but **production application startup never creates indexes**.
- Production index changes are a reviewed operations step executed before deploying the matching application build.
- The bootstrap helper **only creates missing schema-declared indexes**. It never calls `syncIndexes`, `dropIndex`, `dropIndexes`, or `dropDatabase`, and never modifies/rebuilds an existing index.
- Missing declared indexes are a deployment blocker: run `indexes:verify` after applying and before sending traffic.

## 2. Commands

Run from `server/` with `MONGODB_URI` configured for the authorized target database (never commit `.env`):

```bash
# Read-only preview: reports every declared index as present/missing/conflict
npm run indexes:plan

# Read-only gate: exits non-zero if any declared index is missing or blocked
npm run indexes:verify

# Reviewed apply: creates only missing declared indexes, then verifies
npm run indexes:apply
```

`npm run indexes:plan` is also the default with no arguments (`tsx src/scripts/bootstrapIndexes.ts --plan`). `--dry-run` is an alias for `--plan`. Only one mode may be supplied. Unknown arguments fail with a non-zero exit code.

Exit codes:

| Mode | Exit 0 | Exit non-zero |
|---|---|---|
| `--plan` | Inspection completed and no definition conflicts or duplicate-data blockers were found (missing indexes are still reported) | Conflicts or duplicate-data blockers exist, or the command failed |
| `--verify` | All declared indexes are present with matching definitions | Any index is missing/conflicting/blocked, or the command failed |
| `--apply` | All declared indexes are present after the run (created or already present) | Blocked before any write, creation failed, or post-apply verification failed |

The CLI prints only model/collection/index names, statuses, duplicate counts, and safe error categories. It never prints `MONGODB_URI`, credentials, or document values.

## 3. What the Bootstrap Enumerates and Checks

`src/indexes/indexCatalog.ts` explicitly imports and lists all 23 CareSync models. `src/indexes/indexBootstrap.ts` reads every declared schema index (`Model.schema.indexes()`) and inspects the live collection metadata with the native MongoDB driver:

1. **Present** — an existing index has the declared name and an equivalent definition (key order/directions, `unique`, `sparse`, `partialFilterExpression`, `collation`, `expireAfterSeconds`, `hidden`). Collation defaults are normalized because MongoDB returns the full expanded collation object.
2. **Missing** — no index with the declared name or key pattern exists. For missing **unique** indexes, a read-only aggregation preflight checks for duplicate keys honoring `partialFilterExpression`, `sparse`, and `collation`. Only duplicate key/document counts are reported.
3. **Conflict** — an existing index has the same name with a different definition, or an existing index uses the same key pattern under another name/definition. No index is modified or dropped.
4. **Retained non-declared indexes** — existing indexes not declared in the current schemas are reported as retained and left untouched.

Current schema inventory: **23 models, 75 declared indexes** (22 unique, including the partial/sparse unique indexes; 1 TTL index on `refresh_sessions.expiresAt`). The full per-model list is recorded in `PROJECT_NOTEBOOK.md` Section 16 (P3-T4) and can be reproduced with `npm run indexes:plan`.

### Duplicate-data and conflict behavior

- If any definition conflict or duplicate-data blocker exists, `--apply` makes **no changes** and exits non-zero.
- Duplicate data or an index definition conflict is **never cleaned up automatically**. Resolve the data/definition manually with a reviewed plan (back up, correct or archive conflicting records, or explicitly reconcile the index definition), then re-run `--plan` and `--apply`.
- If a creation still fails mid-run (for example a duplicate inserted between preflight and build, or an index conflict/race), the run stops immediately and reports the safe failure category and index. Indexes already created remain; there is no automatic rollback. Fix the blocker and re-run; the next run skips present indexes and only creates the rest.

## 4. Standard Deployment Procedure

1. **Back up / snapshot** the target database according to the organization's backup policy before any index build.
2. Confirm `MONGODB_URI` points to the intended environment/database and that the deployment operator has index-creation privileges. Do not use the local development database.
3. Run `npm run indexes:plan` during a reviewed change window. Review:
   - missing indexes that will be built,
   - any conflicts (same name/key with different definition),
   - any duplicate-data blockers,
   - any retained non-declared indexes.
4. If blocked, stop and resolve manually. Do not drop existing production indexes to force the script through.
5. Schedule the build for appropriate load (large collections can take time and consume I/O). The application can remain on its current version while indexes are built, but **deploy the application build only after the required indexes are verified**.
6. Run `npm run indexes:apply` with the approved environment. Review the created list; the script runs a second plan internally and requires all declared indexes present.
7. Run `npm run indexes:verify`; it must exit `0`.
8. Deploy/start the matching application version. Then run `npm run indexes:verify` again against the deployed environment as a post-deploy check.

### Rollback

- The tool has no rollback/drop operation by design.
- If a newly created non-unique index must be removed, do so only through a separately reviewed manual migration after confirming the query impact.
- If a newly created unique index must be removed, first confirm no application path depends on its constraint and that removing it cannot permit financial/booking duplicates. Never drop an index merely to bypass a duplicate-data blocker.
- Application rollback does not automatically change database indexes. Existing indexes remain.

## 5. Unique-Index Assumptions Verified Against Data Models

No new uniqueness constraints were added in P3-T4. Existing declared unique indexes and the data-model assumptions they rely on:

| Collection | Index | Assumption / notes |
|---|---|---|
| `users` | `uniq_users_email` | Email is stored normalized lowercase by the schema; unique on stored value. |
| `users` | `uniq_users_google_id` | Partial unique where `googleId` is a string; multiple users without Google identity are allowed. |
| `clinics` | `uniq_clinics_slug` | Slug setter lowercases; unique slug. |
| `departments` | `uniq_departments_name` | Name is trimmed only; case-insensitive uniqueness via `{locale:"en", strength:2}` collation. Preflight uses the same collation. |
| `departments` | `uniq_departments_slug` | Slug setter lowercases; unique slug. |
| `operator_profiles` | `uniq_operator_profiles_user_id` | One profile per user. |
| `operator_profiles` | `uniq_operator_profiles_license_number` | Exact trimmed string; currently case-sensitive. Case-insensitive business matching would require a separate normalization/collation decision. |
| `slots` | `uniq_slots_operator_starts_at` | Prevents duplicate start time per operator only; overlapping intervals with different starts remain guarded by ScheduleLock + overlap query (DB-003 not newly enforced here). |
| `schedule_locks` | `uniq_schedule_locks_operator_id` | One retained lock document per operator for atomic acquisition/takeover. No TTL. |
| `appointments` | `uniq_appointments_active_slot` | Partial unique on `slotId` for active statuses `pending`, `confirmed`, `in_progress`; cancelled appointments are excluded so a slot can be rebooked. Preflight respects the partial filter. |
| `payments` | `uniq_payments_tran_id` | Sparse unique on optional internal transaction ID; pending/pay-at-clinic records without `tranId` are allowed, assigned IDs must be unique. If present, `null`/empty values are indexed like normal values. |
| `payments` | `uniq_payments_stripe_checkout_session_id` | Sparse unique; same optional-identity assumption. |
| `payments` | `uniq_payments_stripe_payment_intent_id` | Sparse unique; same optional-identity assumption. |
| `refunds` | `uniq_refunds_idempotency_key` | Global refund idempotency key unique in the `refunds` collection. |
| `refunds` | `uniq_refunds_gateway_refund_id` | Sparse unique on optional provider refund ID; pending refunds may omit it. |
| `consultation_notes` | `uniq_consultation_notes_appointment` | One consultation note per appointment. |
| `reviews` | `uniq_reviews_appointment_id` | One review per appointment. |
| `favorites` | `uniq_favorites_user_target` | One favorite per `(userId, targetType, targetId)`. |
| `medical_documents` | `uniq_medical_documents_storage_ref` | One metadata record per `(storageProvider, storageKey)`. |
| `verification_documents` | `uniq_verification_documents_storage_ref` | One metadata record per `(storageProvider, storageKey)`. |
| `refresh_sessions` | `uniq_refresh_sessions_token_hash` | Unique hashed refresh token. |
| `idempotency_records` | `uniq_idempotency_scope_user_key` | Unique `(scope, userId, key)`; scopes are isolated strings so payment/refund-booking/appointment keys do not collide. Refunds use the separate `refunds.idempotencyKey` index. |

Deliberately **not added** in P3-T4:

- No one-pending/one-active-payment-per-appointment unique index (PAY-003 / P3-T1 scope) — it requires a reconciled duplicate-capture policy and data assessment first.
- No slot interval-overlap DB constraint (DB-003) — accepted service-level serialization remains documented; no schema redesign.
- No changes to payment amount or appointment reservation business rules.

## 6. TTL and Retention Policy

- **Only TTL index:** `refresh_sessions.ttl_refresh_sessions_expires_at` on `{expiresAt:1}` with `expireAfterSeconds: 0`. Authorization still checks `expiresAt` server-side.
- **No TTL on financial collections:** `payments`, `refunds`, `idempotency_records`, `schedule_locks`, `audit_logs`, and other clinical/financial records have no TTL indexes.
- **IdempotencyRecord retention (PAY-006 decision):** records are retained indefinitely for now. No automatic deletion or TTL was added. Deleting records while replay protection may still be required would weaken duplicate-payment/refund/booking safeguards, so cleanup remains deferred until a product-owner-approved retention window, replay-window justification, and safe cleanup procedure are defined. Payment initiation, pay-at-clinic, appointment create, and appointment reschedule use separate scope strings in the same collection; refunds use their own collection/index.

## 7. Transaction Retry Policy (DB-002 companion reference)

`withTransaction` in `src/config/database.ts` now implements bounded retries for MongoDB transaction error labels:

- `TransientTransactionError` during the callback or commit: abort, then retry the whole callback with a fresh session and exponential backoff (default 3 total attempts, base delay 20 ms).
- `UnknownTransactionCommitResult`: retry only `commitTransaction` on the same session (default 5 total commit attempts); the callback is not rerun. If the outcome remains unknown, the error is surfaced.
- All other errors (validation, duplicate key, business errors) abort and rethrow immediately without retry.

Transaction callbacks must be safe to rerun and contain only database work. Non-idempotent external calls (Stripe Checkout session creation, Stripe refund creation) remain outside transaction callbacks; their outcomes are persisted through separate database operations.

## 8. Verification Status and Limitations

- Automated tests exercise the catalog, read-only planning, apply/repeatability, retained non-declared indexes, conflict blocking, duplicate-data preflight (including partial, sparse, and collation behavior), constraint enforcement after apply, TTL absence on financial collections, and transaction retry labels against an isolated in-memory MongoDB replica set.
- **No production or shared MongoDB was inspected, migrated, or verified.** Production index state must be confirmed with `npm run indexes:plan` / `indexes:verify` by an authorized operator before rollout.
