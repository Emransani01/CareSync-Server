# CareSync Database Index Bootstrap and Migration Runbook

**Applies to:** CareSync Server (`server/`) MongoDB indexes
**Tasks:** Phase 3 P3-T4 — Database Integrity Foundation (DB-001, DB-002, PAY-006), P3-T1 — Payment Reconciliation & Recovery (PAY-003 one-pending index), and Phase 5 doctor directory visibility/specialty indexes.
**Status:** Manual command and runbook. No live/production MongoDB was connected to, migrated, or verified.

---

## 1. Policy

- Every Mongoose schema uses `MODEL_SCHEMA_OPTIONS` with `autoIndex: false`.
- Development/test may opt into automatic index creation through the existing index policy, but **production application startup never creates indexes**.
- Production index changes are a reviewed operations step executed before deploying the matching application build.
- The bootstrap helper **only creates missing schema-declared indexes**. It never calls `syncIndexes`, `dropIndex`, `dropIndexes`, or `dropDatabase`, and never modifies/rebuilds an existing index.
- Missing declared indexes are a deployment blocker: run `indexes:verify` after applying and before sending traffic.
- `GET /api/v1/health` is a read-only, cached readiness probe. It returns `200` only when MongoDB is connected, `hello` reports a writable replica-set primary, and the cached `planIndexBootstrap()` result is `ready` (no missing, conflicting, or blocked declared indexes). Otherwise it returns `503` with safe `database`, `topology`, and numeric-only index fields. The probe lazily imports the index catalog; application startup never eagerly imports it and never creates indexes. Use the health endpoint as the post-apply/post-deploy gate alongside `indexes:verify`.

## 2. Commands

Run from `server/` with `MONGODB_URI` configured for the authorized target deployment and `MONGODB_DB_NAME` (default `caresync`) set to the same database used by the API and every other CLI/worker (never commit `.env`):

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

`src/indexes/indexCatalog.ts` explicitly imports and lists all 24 CareSync models. `src/indexes/indexBootstrap.ts` reads every declared schema index (`Model.schema.indexes()`) and inspects the live collection metadata with the native MongoDB driver:

1. **Present** — an existing index has the declared name and an equivalent definition (key order/directions, `unique`, `sparse`, `partialFilterExpression`, `collation`, `expireAfterSeconds`, `hidden`). Collation defaults are normalized because MongoDB returns the full expanded collation object.
2. **Missing** — no index with the declared name or key pattern exists. For missing **unique** indexes, a read-only aggregation preflight checks for duplicate keys honoring `partialFilterExpression`, `sparse`, and `collation`. Only duplicate key/document counts are reported.
3. **Conflict** — an existing index has the same name with a different definition, or an existing index uses the same key pattern under another name/definition. No index is modified or dropped.
4. **Retained non-declared indexes** — existing indexes not declared in the current schemas are reported as retained and left untouched.

Current schema inventory: **24 models, 83 declared indexes** (25 unique, including the partial/sparse unique indexes such as `uniq_operator_profiles_bmdc_registration_number`; 1 TTL index on `refresh_sessions.expiresAt`). Phase 5 added two non-unique `operator_profiles` indexes for real-directory visibility and additional-specialty filtering. The clinic structured-location phase added `idx_clinics_district_status` to support district-only discovery. The P3-T4 inventory is recorded in `PROJECT_NOTEBOOK.md` Section 16 and the P3-T1 additions in Section 17; the current catalog can be reproduced with `npm run indexes:plan`.

### Structured clinic location (division/district)

`Clinic.division` and `Clinic.district` are optional canonical slugs from `src/locations/bangladeshLocations.ts`, indexed by the additive `idx_clinics_division_district_status`.

- **No backfill is required.** Legacy clinics without these fields remain valid and simply index as null.
- **Never derive them from free-text `city`/`address`.** Populate them only from verified source data, and keep the model rule that a district must belong to its division.
- Any future enrichment should run in reviewed batches against a backed-up database; then run `npm run indexes:verify` against the deployed schema.

### Doctor directory visibility and additional specialties (Phase 5)

`OperatorProfile` now declares two additive, non-unique indexes:

- `idx_operator_profiles_directory_visibility` on `{ directoryRecordType: 1, directoryReviewStatus: 1, verificationStatus: 1, directoryApprovalExpiresAt: 1 }` supports discovery visibility checks for verified demo profiles and separately approved real profiles.
- `idx_operator_profiles_specialties_visibility` on `{ specialtyDepartmentIds: 1, verificationStatus: 1, directoryReviewStatus: 1 }` supports filtering by approved additional Department relationships. The existing required `departmentId` remains the primary specialty and booking/scheduling department.

There is no required production backfill. Missing legacy `directoryRecordType` values are treated as `demo` by API query/DTO boundaries; Mongoose defaults new profiles to `demo`. Legacy records are never implicitly promoted to `real`. Classification, provenance, source review, and directory approval are application-level transitions; the index definitions do not confer verification or publication permission. Source URLs, source history, reviewer data, and directory review history are not indexed.

No index planning/apply command was run against a live database. Before any future production rollout, an authorized operator must inspect these two additive definitions with `indexes:plan`, review any same-key conflicts, apply only in the approved change window, and verify. Do not add a production backfill or create indexes as part of this Phase 5 implementation.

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

P3-T4 added no new uniqueness constraints; P3-T1 added the one-pending-payment index. Existing declared unique indexes and the data-model assumptions they rely on:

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
| `payments` | `uniq_payments_one_pending_per_appointment` | Partial unique on `{ appointmentId: 1 }` where `status: "pending"` (P3-T1, PAY-003). At most one open Checkout attempt per appointment; paid/failed/cancelled history is excluded. Preflight reports existing duplicate pending rows as blockers. |
| `payment_recoveries` | `uniq_payment_recoveries_dedupe_key` | Unique deterministic recovery key; repeated webhook/reconciliation delivery cannot duplicate a recovery record. |
| `payment_recoveries` | `idx_payment_recoveries_status_created` | Admin recovery listing by status, newest first. |
| `payment_recoveries` | `idx_payment_recoveries_payment_created` | Recovery lookup by payment, newest first. |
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

- No slot interval-overlap DB constraint (DB-003) — accepted service-level serialization remains documented; no schema redesign.
- No changes to payment amount or appointment reservation business rules.

### 5.1 Legacy `payments.idx_payments_appointment` remediation (P3-T1)

P3-T1 replaced the non-unique `idx_payments_appointment` (`{ appointmentId: 1 }`) with the partial unique `uniq_payments_one_pending_per_appointment` on the same key. An existing database that still has the legacy index will be reported by `indexes:plan` as a **same-key/different-name conflict**, and `indexes:apply` will make no changes. The bootstrap never drops or rebuilds indexes.

Only an authorized operator, after review, may remove the confirmed redundant legacy index:

1. **Inspect first (read-only), in a reviewed change window:**
   ```js
   // mongosh against the authorized database
   db.payments.getIndexes()
   ```
2. **Confirm it is the legacy index:** `key: { appointmentId: 1 }`, `name: "idx_payments_appointment"`, `unique` absent/false, and no `partialFilterExpression`. If the definition differs (unique, partial, sparse, or another name), **STOP** and investigate.
3. **Confirm no duplicate pending payments** (the new unique index would block on them):
   ```js
   db.payments.aggregate([
     { $match: { status: "pending" } },
     { $group: { _id: "$appointmentId", count: { $sum: 1 } } },
     { $match: { count: { $gt: 1 } } },
   ])
   ```
   If any row is returned, resolve the duplicate pending payments with a reviewed plan first. `indexes:plan` also preflights this.
4. **Review dependencies:** the new partial index serves pending-payment lookups; other appointment-payment reads (all statuses) will no longer have a dedicated `appointmentId` index after the drop. Confirm that is acceptable for the collection size, or plan a replacement index in a separate reviewed change.
5. **Obtain operator approval and take a backup/snapshot** per the organization's backup policy.
6. **Remove only the confirmed legacy index** and record the command/result:
   ```js
   db.payments.dropIndex("idx_payments_appointment")
   ```
7. **Apply and verify through the supported CLI** (from `server/` with `MONGODB_URI` set):
   ```bash
   npm run indexes:plan
   npm run indexes:apply
   npm run indexes:verify
   ```
   `indexes:plan` must show no conflict; `indexes:verify` must exit `0`.
8. **Verify the resulting definitions:**
   ```js
   db.payments.getIndexes()
   ```
   Confirm `uniq_payments_one_pending_per_appointment` exists with `unique: true` and `partialFilterExpression: { status: "pending" }`, and `idx_payments_appointment` is gone.
9. Deploy the matching application build only after verification.

**Rollback note:** the new partial unique index is compatible with the previous application version (it only forbids multiple pending payments). Do not recreate the legacy index while the new one is deployed; application rollback does not require an index rollback. Any index removal after that requires a separate reviewed migration.

## 6. TTL and Retention Policy

- **Only TTL index:** `refresh_sessions.ttl_refresh_sessions_expires_at` on `{expiresAt:1}` with `expireAfterSeconds: 0`. Authorization still checks `expiresAt` server-side.
- **No TTL on financial collections:** `payments`, `payment_recoveries`, `refunds`, `idempotency_records`, `schedule_locks`, `audit_logs`, and other clinical/financial records have no TTL indexes.
- **PaymentRecovery retention:** recovery records preserve unresolved financial discrepancies and are retained until an approved retention policy exists.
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
