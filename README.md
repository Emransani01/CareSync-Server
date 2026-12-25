# CareSync Server

**CareSync — Next-Gen Telehealth & Specialist Care Booking Platform — REST API.**

This repository contains the CareSync Express/MongoDB backend used by the companion Next.js client in `../client`. It provides authentication and role-based access, doctor discovery, scheduling, appointment booking with collision protection, Stripe payments and refunds, reviews, favorites, support tickets, notifications, private medical documents, admin/operator/patient workflows, analytics aggregations, ImgBB profile uploads, and the CareSync AI health assistant.

## Repository Information

| Repository | URL |
| --- | --- |
| Server (this repository) | <https://github.com/Emransani01/CareSync-Server> |
| Client (companion app) | <https://github.com/Emransani01/CareSync-Client> |

> **Deployment status:** The assignment brief lists `https://caresync-health.vercel.app` as the client live URL. This repository does **not** assume that deployment is current or verified, and no production API URL is stored in source. Treat the live URL and credentials as **NEEDS VERIFICATION** until the manual smoke-test checklist passes. Deployment, database bootstrap, and live credentials must be verified separately before submission.

---

## Main Features

- **Authentication and RBAC:** Argon2id password hashing; short-lived HS256 JWT access tokens with issuer/audience/role validation; rotating refresh sessions with reuse-family revocation; HttpOnly refresh cookie; readable CSRF cookie plus `X-CSRF-Token` double-submit validation; trusted-origin checks; Google OAuth with PKCE/state.
- **Discovery:** compound doctor filtering (department, fee range, location/city, search), sorting, and server-side pagination using MongoDB aggregation (`$facet`, `$skip`, `$limit`), plus clinics, departments, and locations.
- **Scheduling and appointments:** operator availability rules and slots; public slot discovery; patient booking, hold/confirmation, cancellation, and reschedule; transaction-backed collision/double-booking prevention and idempotency; operator queue and appointment progress.
- **Payments:** Stripe Checkout (Test Mode supported), signed raw-body webhook handling, persisted transaction ID/booking reference/timestamp, paid/unpaid settlement projection, admin refunds, payment audit, and reconciliation/recovery.
- **Analytics:** operator earnings/appointment/rating analytics and admin platform analytics using MongoDB aggregation pipelines (`$match`, `$group`, `$project`).
- **Clinical and private data:** private medical/verification documents in MongoDB GridFS with audited admin access and `nosniff`; role-scoped clinical records, prescriptions, and consultation notes.
- **CareSync AI:** patient-authenticated private conversations through an OpenAI-compatible provider, fail-closed configuration, safety disclaimers, grounded department/specialist recommendations, and owner-scoped permanent conversation deletion (`DELETE /api/v1/ai/conversations/:conversationId`, transactional with a metadata-only audit entry and non-enumerating 404s).
- **Uploads:** validated profile-image upload through ImgBB; validation covers canonical base64, size limits, MIME type, and magic bytes.
- **Operations:** admin accounts, operator verification and document review, clinics, departments, reviews, support tickets, notifications, favorites, audit logs, read-only admin appointment oversight (`GET /api/v1/admin/appointments` and `GET /api/v1/admin/appointments/:appointmentId`, metadata-only audit entries, strict filters), rate limits, optional in-process stale-hold scheduler, readiness health probe, Helmet, and allowlisted credentialed CORS.

Stripe is the implemented payment gateway; SSLCommerz is permitted by the brief as an alternative but is not implemented. Optional client features (theme toggle, PDF invoice, wishlist UI) are not implemented.

---

## Technology Stack

- Node.js `>=24`, TypeScript, Express 5
- MongoDB with Mongoose 9
- Argon2id, `jsonwebtoken`, `cookie-parser`, Zod 4
- Stripe Node SDK
- Helmet, `express-rate-limit`, `cors`
- Vitest 5, ESLint 9
- TypeScript build output in `dist/`

---

## Client / Server Architecture and Deployment Topology

Canonical API routes are mounted under `/api/v1`.

The client may call the API directly in local development, but the recommended Vercel + Render production topology proxies `/api/:path*` through the Next.js client origin:

```text
Browser
  -> https://caresync-health.vercel.app/api/v1/...   (same-origin request)
  -> Next.js rewrite using API_PROXY_TARGET          (server-side Vercel env)
  -> https://<render-service-origin>/api/v1/...
  -> Express API
```

Why: `*.vercel.app` and `*.onrender.com` are different sites. A direct cross-site API call would not send the Server's `SameSite=Strict` refresh cookie and frontend JavaScript could not read the CSRF cookie set on the Render host. Proxying keeps both cookies first-party on the Vercel origin, so the existing cookie/CSRF security is preserved without weakening `SameSite`.

Relevant settings:

- Vercel: `NEXT_PUBLIC_API_BASE_URL=/api/v1`; server-side `API_PROXY_TARGET=https://<render-service-origin>` (bare origin only).
- Render env: add the Vercel origin to `CORS_ORIGINS`; leave `AUTH_COOKIE_DOMAIN` unset for the Vercel proxy topology.
- Google OAuth: `GOOGLE_OAUTH_REDIRECT_URI=https://caresync-health.vercel.app/api/v1/auth/google/callback` (must exactly match the Google Cloud console), so the OAuth callback also lands on the first-party client origin.
- Stripe return URLs point to the Vercel client (`/payments/success?session_id={CHECKOUT_SESSION_ID}`, `/payments/cancel`).
- Stripe webhooks must call the Render API **directly** at `/api/v1/payments/stripe/webhook`; webhook handling is mounted before the JSON body parser so Stripe signature verification receives raw bytes.

Do not put the Render origin, JWT/cookie secrets, Stripe secrets, OAuth secrets, ImgBB key, AI key, or database credentials in the client repository or in `NEXT_PUBLIC_*` variables.

### Deploying the Server to Render

1. Prepare the production MongoDB Atlas (or other replica-set) database. Multi-document transactions require a replica set. Before routing traffic, run the reviewed index workflow from `server/` against the authorized production database: `npm run indexes:plan`, then `npm run indexes:apply` in the approved change window, then `npm run indexes:verify`. The API never creates indexes at startup, and `/api/v1/health` returns `503` until the database is a writable replica-set primary and all declared indexes are ready. See `INDEX_MIGRATION_RUNBOOK.md`.
2. In Render, create a Blueprint/Web Service from the `CareSync-Server` repository using the checked-in `render.yaml`. It configures Node.js 24, build `npm ci --include=dev && npm run build`, start `npm start`, health check `/api/v1/health`, and `TRUST_PROXY_HOPS=1`. The build explicitly includes devDependencies because `NODE_ENV=production` would otherwise make `npm ci` omit the TypeScript compiler.
3. Enter every `sync: false` value in the Render dashboard: `MONGODB_URI`, `JWT_ACCESS_SECRET`, `AUTH_COOKIE_SECRET`, `CORS_ORIGINS`, the Google OAuth trio, the Stripe keys/return URLs, `AI_API_KEY`/`AI_MODEL`, and `IMGBB_API_KEY`. Use the verified Vercel client origin in `CORS_ORIGINS`, point Stripe return URLs at the verified Vercel client pages, and leave `AUTH_COOKIE_DOMAIN` unset for the Vercel same-origin proxy. `MONGODB_DB_NAME` defaults to `caresync` in the Blueprint; keep CLI jobs on the same database name.
4. Configure the Stripe webhook in Stripe to call the Render API directly at `https://<render-service-origin>/api/v1/payments/stripe/webhook` (not through the Vercel proxy). Register the exact Google OAuth callback URI (`https://<verified-client-origin>/api/v1/auth/google/callback` when using the same-origin proxy) in Google Cloud.
5. Deploy and confirm `GET https://<render-service-origin>/api/v1/health` returns `200` with `status: "ok"`. A `503` with `degraded` means the database connection, replica-set topology, or declared indexes are not ready; inspect the safe readiness fields and resolve before smoke testing.

### Production smoke-test gate

Use only the deployed test-mode Stripe configuration and synthetic test bookings; do not create a real charge. Verify the Vercel homepage and static assets, `/login`, `/register`, `/doctors`, doctor profile, and public clinic/department pages. Then verify registration/login, refresh restoration after a full browser reload, logout/session revocation, role-protected dashboard restoration, doctor search/filter pagination, booking without opening or completing a live checkout, and loading/API-unavailable states. Test on desktop, tablet, and mobile. Confirm the refresh cookie is HttpOnly, Secure in production, host-only on the Vercel origin, path `/api/v1/auth`, SameSite Strict; CSRF cookie is readable, Secure, host-only, path `/`, SameSite Strict. Confirm `AUTH_COOKIE_DOMAIN` is absent. Test Google OAuth only when its redirect URL exactly matches the configured Vercel origin; Google’s top-level callback uses the intentionally Lax OAuth-state cookie.

Do not call a local build or these instructions proof of a production deployment. Live verification remains pending until the approved Vercel/Render URLs pass this checklist.

---

## Requirements

- Node.js `>=24` and npm
- MongoDB Atlas or another MongoDB replica set for multi-document transactions
- Stripe Test Mode account/keys for online payments
- Optional external integrations: Google OAuth credentials, ImgBB API key, OpenAI-compatible AI provider credentials

---

## Local Installation and Setup

```powershell
cd server
npm install
```

1. Copy `.env.example` to `.env` and fill in **local** values. Never commit `.env`. Do not use production credentials for local testing.
2. Ensure MongoDB is reachable. Multi-document appointment transactions require a replica-set deployment.
3. Start the API:

   ```powershell
   npm run dev
   ```

   Local API base: `http://localhost:5000/api/v1`; health: `http://localhost:5000/api/v1/health`.

4. In another terminal, start the client from `../client` (see `../client/README.md`).

For a same-origin local client proxy, set `API_PROXY_TARGET=http://localhost:5000` and `NEXT_PUBLIC_API_BASE_URL=/api/v1` in the client environment.

---

## Environment Configuration

`server/.env.example` is the complete, authoritative template. It documents every variable and safe placeholder; real `.env` files are ignored by Git and must never be committed or printed. Copy it to `.env` locally or enter the values in the Render dashboard; never modify or commit an actual `.env` with production secrets as part of documentation.

**Production requirement summary:**

- **Mandatory at server startup in production:** `NODE_ENV=production`, `MONGODB_URI`, `JWT_ACCESS_SECRET` (≥32 chars), `AUTH_COOKIE_SECRET` (≥32 chars and different from the JWT secret), explicit `CORS_ORIGINS`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_CHECKOUT_SUCCESS_URL`, and `STRIPE_CHECKOUT_CANCEL_URL` (non-loopback). `STRIPE_MODE` defaults to `test`, so test keys must match or `STRIPE_MODE=live` must be set explicitly with live keys.
- **Feature-required:** `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REDIRECT_URI` (all three together) for Google login; `AI_API_KEY` and `AI_MODEL` for CareSync AI; `IMGBB_API_KEY` for profile image uploads. Missing feature credentials fail closed for that feature without taking down the rest of the API, except Stripe which is validated at startup.
- **Optional with defaults:** `MONGODB_DB_NAME` (default `caresync`; keep API and CLIs on the same value), `PORT` (default `5000`), `TRUST_PROXY_HOPS` (default `0`; Render uses `1`), `AUTH_COOKIE_DOMAIN` (leave unset for the Vercel same-origin proxy), `STRIPE_PUBLISHABLE_KEY` (unused by current client), `AI_BASE_URL`, `AI_REQUEST_TIMEOUT_MS`, `IMGBB_UPLOAD_URL`, and the stale-hold scheduler variables. Blank optional values are treated as unset.
- **Manual CLI-only (never read during normal startup):** `SEED_ENABLED`, `ADMIN_BOOTSTRAP_*`, `DEPARTMENTS_BOOTSTRAP_ENABLED`.

Key groups:

| Group | Main variables | Notes |
|---|---|---|
| Core | `NODE_ENV`, `PORT`, `TRUST_PROXY_HOPS`, `MONGODB_URI`, `MONGODB_DB_NAME` | Use a dedicated database name; keep API and CLIs on the same database. Production behind Render uses `TRUST_PROXY_HOPS=1` (as in `render.yaml`). |
| Auth/cookies | `JWT_ACCESS_SECRET`, `AUTH_COOKIE_SECRET`, `CORS_ORIGINS`, optional `AUTH_COOKIE_DOMAIN` | Secrets must be at least 32 characters and different from each other. Production CORS fails closed if no explicit origins are set. Access TTL is 15 minutes; refresh session TTL is 7 days. |
| Google OAuth | `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REDIRECT_URI` | Configure all three together or leave all unset. Callback path must be `/api/v1/auth/google/callback`. |
| Stripe | `STRIPE_MODE`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, optional `STRIPE_PUBLISHABLE_KEY`, `STRIPE_CHECKOUT_SUCCESS_URL`, `STRIPE_CHECKOUT_CANCEL_URL` | `STRIPE_MODE` defaults to `test`; test and live keys are never mixed. Production return URLs must not use localhost/loopback. Webhook endpoint: `/api/v1/payments/stripe/webhook`. |
| ImgBB | `IMGBB_API_KEY`, optional `IMGBB_UPLOAD_URL` | Server-only key. Upload requests fail closed when the key is missing while the rest of the API runs. |
| AI | `AI_API_KEY`, `AI_MODEL`, optional `AI_BASE_URL`, `AI_REQUEST_TIMEOUT_MS` | Server-only key. Defaults to an OpenAI-compatible endpoint; fail-closed when credentials/model are missing. |
| Stale-hold scheduler | `STALE_HOLD_SCHEDULER_ENABLED` (default `false`), optional `STALE_HOLD_SCHEDULER_INTERVAL_MS`, `STALE_HOLD_SCHEDULER_LEASE_TTL_MS`, `STALE_HOLD_SWEEP_BATCH_SIZE`, `STALE_HOLD_SWEEP_MAX_BATCHES` | Optional in-process scheduler; disabled by default. Invalid values fail startup without echoing values. See `STALE_HOLD_SWEEP_RUNBOOK.md`. |
| Rate limiting | No env variables | Nine buckets configured in code. Default store is in-memory per limiter, which is single-instance only and resets on restart. Inject a shared `RateLimitStoreFactory` via `createApp` before multi-instance deployment; all limiters fail closed on store errors. |
| Manual CLI-only | `SEED_ENABLED`, one-time `ADMIN_BOOTSTRAP_*`, `DEPARTMENTS_BOOTSTRAP_ENABLED` | Never read during normal server startup. Run only intentionally against an authorized non-production/local database. |

### Health readiness

`GET /api/v1/health` is the Render health check. It is read-only and cached, never imports the index catalog eagerly, and returns `200` only when:

- the database connection is connected,
- the MongoDB topology is a writable replica-set primary (`hello`), and
- the cached index plan reports `ready` (every declared schema index present with no conflicts/blockers).

Otherwise it returns `503` with the standard error envelope and the safe readiness fields `status`, `database`, `topology`, `indexes` (status only, plus numeric counts), `uptimeSeconds`, and `timestamp`. It never leaks `MONGODB_URI`, credentials, index definitions, or document data. Startup does not create indexes; see `INDEX_MIGRATION_RUNBOOK.md` for the reviewed manual index workflow before deploying a build with new indexes.

### Production integration and scaling notes

- **MongoDB:** use a replica-set URI (Atlas is one option); standalone MongoDB is not transaction-ready. Complete the reviewed `indexes:plan` → approval/backup → `indexes:apply` → `indexes:verify` sequence in `INDEX_MIGRATION_RUNBOOK.md` before routing traffic. Do not run index commands from application startup.
- **Render:** `render.yaml` pins Node.js 24, `npm ci --include=dev && npm run build`, `npm start`, `/api/v1/health`, and `TRUST_PROXY_HOPS=1`. It currently selects the free plan; expect cold starts/sleep and verify provider limits before relying on it for appointment workflows. Upgrade only through an authorized account decision; this task changes no paid plan.
- **Vercel proxy/CORS:** set `NEXT_PUBLIC_API_BASE_URL=/api/v1` and `API_PROXY_TARGET=https://<render-service-origin>` in each Vercel environment that builds the app. Add the exact deployed Vercel origin (and only intentionally used preview origins) to Render `CORS_ORIGINS`. Wildcards are rejected. Keep `AUTH_COOKIE_DOMAIN` absent.
- **Google OAuth:** set the client ID, secret, and redirect URI together. The redirect URI is `https://<verified-vercel-origin>/api/v1/auth/google/callback` and must exactly match the Google OAuth client. Configure each environment explicitly; no account configuration is changed by this repository.
- **Stripe:** `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and non-loopback success/cancel URLs are startup-required. Use matching Stripe test-mode credentials (`STRIPE_MODE=test`) for deployment smoke tests. Configure webhook destination directly as `https://<render-service-origin>/api/v1/payments/stripe/webhook`; never proxy webhook signature verification through Vercel. Do not use live keys or create real transactions during verification.
- **AI and image uploads:** `AI_API_KEY` + `AI_MODEL` and `IMGBB_API_KEY` are server-only optional feature configuration. If absent, those features fail safely while unrelated API routes remain available. Never place these values in `NEXT_PUBLIC_*` or client files.
- **Rate limiting:** current limiter storage is in-memory and therefore single-instance only; restart resets counters and multiple Render instances do not share counts. Before horizontal scaling, provide a shared `RateLimitStoreFactory` with atomic counters/expiry, outage behavior, and security review. Do not treat the scheduler lease as shared rate-limit storage.
- **Stale holds:** scheduler is disabled by default. Choose either the single Render service's leased in-process scheduler or a separately operated one-shot Cron Job; do not enable both without an explicit reason. See `STALE_HOLD_SWEEP_RUNBOOK.md`. The DB lease protects cross-worker sweeps, but not the in-memory rate limiter.

### Safe deployment sequence

1. Confirm the intended Vercel root (`client`), Node 24, `npm ci`, and `npm run build`; set the exact proxy variables before build. Never store server secrets in the client project.
2. Prepare a replica-set MongoDB target and run the reviewed index plan/apply/verify workflow against that authorized target; no production writes are performed by this checklist.
3. Configure Render secrets using the names in `.env.example` without copying credentials into source control. Set exact CORS origins and leave `AUTH_COOKIE_DOMAIN` unset.
4. Deploy Render and wait for `/api/v1/health` to return `200`. A `503` is a blocker: check DB connectivity/replica-set primary and index readiness; do not route traffic or bypass readiness.
5. Configure Google OAuth redirect and Stripe test-mode webhook/return URLs as above, then build/deploy Vercel. External account changes are operator actions and are not part of this code change.
6. Run the smoke-test gate above, including cookie inspection, refresh after reload, protected route, discovery, booking without completing checkout, and mobile/tablet/desktop. Verify loading and unavailable-service states.
7. Confirm logs show no configuration, CORS, database, or upstream proxy errors. Record the deployed build identifiers and health result. If failures arise, rollback the app build, keep the database/index state intact, and resolve forward; index rollback is a separately reviewed manual operation.

### Cancellation and refund integrity

`POST /api/v1/appointments/:appointmentId/cancel` (patient) and the operator cancellation endpoint enforce the same policy inside `AppointmentService` before any audit write or slot release:

- Cancellation is allowed for `pending` or `confirmed` appointments when no captured payment has an unrefunded balance.
- While any captured payment (`paid` or `partially_refunded`) has `amountPoisha - refundedAmountPoisha > 0`, cancellation is rejected with `409 APPOINTMENT_REFUND_REQUIRED`. Payments with `refunded` status, and absent/pending/failed/cancelled payments, never block cancellation.
- The Server does not trigger an automatic provider refund on cancellation; an administrator completes the refund through the existing admin refund flow before the appointment can be cancelled.
- The client patient detail page mirrors this policy: it shows the cancel action only for pending/confirmed appointments without an outstanding captured balance, and otherwise shows a refund-required notice. Any stale client that still submits the request receives the safe `409` error message.

### AI conversation deletion and privacy

- `DELETE /api/v1/ai/conversations/:conversationId` is patient-authenticated and owner-scoped. It deletes the conversation (and its embedded messages) and appends a metadata-only `ai.conversation_deleted` audit entry in one MongoDB transaction. Audit summaries contain no title or message content.
- Missing, invalid, and non-owned ids never reveal another user's data: invalid ids return `400 VALIDATION_ERROR`, and missing/non-owned ids return `404 RESOURCE_NOT_FOUND`. Operators/admins are rejected by role middleware (`403`). Repeating a delete is a `404` and does not create extra audit entries.
- AI conversations are private to the owning patient account and retained until the patient deletes them; there is no automatic expiry. The client history panel requires explicit confirmation before calling delete, clears the active chat if it was deleted, and discloses this privacy/retention behavior on the AI assistant page.

### Admin appointment oversight API

- `GET /api/v1/admin/appointments` — admin-only, strict query schema: optional `status`, `patientId`, `operatorId`, `clinicId`, `departmentId`, Dhaka `date` (`YYYY-MM-DD`) or `from`/`to` ISO instants (mutually exclusive with `date`, max 366 days), `page`, `limit` (1-100, default 20), `sort=asc|desc` (default `desc`). Unknown parameters and malformed ObjectIds are rejected with a safe `400 VALIDATION_ERROR`. Responses use the safe `AppointmentDto` and pagination DTO.
- `GET /api/v1/admin/appointments/:appointmentId` — admin-only detail across all patients/operators; invalid ids return `400`, missing ids return `404 RESOURCE_NOT_FOUND` (non-enumerating).
- Each list and detail read appends a metadata-only audit entry (`admin.appointments_listed` or `admin.appointment_viewed`) with actor, filters/counts or appointment id/status. No cancellation reason, free-text patient input, or provider secret is stored in the audit summary. If the audit append fails, the request fails closed with `500` and returns no appointment data. No admin mutation/cancel/refund endpoint is exposed by these routes.
- The legacy unversioned `/api/admin/...` compatibility rewrite also applies to these routes, with the same admin auth and validation.

---

## External Integrations

### Stripe Test Mode

- Configure Stripe Test Mode keys and webhook secret on the Server.
- Create Checkout sessions through `POST /api/v1/payments/initiate` (patient-authenticated) from pending online appointments; the client redirects to the returned Checkout URL.
- For local webhook forwarding:

  ```powershell
  stripe listen --forward-to localhost:5000/api/v1/payments/stripe/webhook
  ```

- In production configure the Stripe webhook endpoint directly at `https://<render-service-origin>/api/v1/payments/stripe/webhook`.
- Payment state is confirmed by signed webhook events, not by redirect query parameters. The admin API exposes refund, transaction audit, payment audit, and reconciliation flows.

### Google OAuth

- Configure `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, and `GOOGLE_OAUTH_REDIRECT_URI`.
- Add the exact redirect URI in Google Cloud. Local example: `http://localhost:5000/api/v1/auth/google/callback`. With the Vercel proxy: `https://caresync-health.vercel.app/api/v1/auth/google/callback`.
- The API uses PKCE/state protection and links/creates accounts according to role rules. Live Google consent is not exercised by unit tests.

### AI Health Assistant

- Configure `AI_API_KEY` and `AI_MODEL`; optionally set `AI_BASE_URL` for another OpenAI-compatible provider and `AI_REQUEST_TIMEOUT_MS`.
- Conversations are patient-authenticated under `/api/v1/ai/conversations`; responses include safety disclaimers and ground department/specialist suggestions in directory data.
- Real provider calls require valid external credentials and have not been verified by local source changes.

### ImgBB and Private Documents

- Profile image upload: `POST /api/v1/uploads/profile-image`, authenticated, validated before forwarding to ImgBB.
- Private medical/verification documents are stored in MongoDB GridFS (`private_documents` outside tests), not ImgBB, and are served only through audited admin/authorized endpoints.

---

## Development Commands

```powershell
npm run dev                         # tsx watch src/server.ts
npm run typecheck                   # tsc --noEmit
npm run lint                        # ESLint
npm test                            # full Vitest suite
npm run build                       # compile to dist/
npm run start                       # node dist/server.js
```

Operational scripts (run only with explicit authorization and the correct environment):

```powershell
npm run indexes:plan                # read-only index plan
npm run indexes:verify              # verify deployed indexes
npm run indexes:apply               # writes indexes (requires authorization)
npm run departments:bootstrap       # read-only department plan
npm run departments:bootstrap:apply # writes missing departments (requires authorization)
npm run bootstrap:admin             # one-time admin bootstrap (requires authorization)
npm run stale-holds:sweep           # stale appointment hold cleanup (requires authorization)
npm run seed                        # synthetic local seed only; blocked in production
```

See the server runbooks for procedures and safeguards: `INDEX_MIGRATION_RUNBOOK.md`, `PAYMENT_RECOVERY_RUNBOOK.md`, `STALE_HOLD_SWEEP_RUNBOOK.md`, `BMDC_VERIFICATION_RUNBOOK.md`, `DOCTOR_DIRECTORY_PHASE5.md`, `REAL_DOCTOR_DATA_PHASE4.md`.

---

## API Overview

All canonical endpoints are under `/api/v1` and use JSON envelopes (`{ success: true, data }` or `{ success: false, error }`).

- **Health:** `GET /api/v1/health`
- **Auth:** `/api/v1/auth/*` (register patient/operator, login, refresh, logout, me, Google OAuth)
- **Discovery:** `/api/v1/operators`, `/api/v1/clinics`, `/api/v1/departments`, `/api/v1/locations`
- **Reviews/favorites/notifications/support:** `/api/v1/reviews`, `/api/v1/favorites`, `/api/v1/notifications`, `/api/v1/support-tickets`
- **Scheduling:** public `/api/v1/slots`; operator self-service `/api/v1/operators/me/*`
- **Appointments:** `/api/v1/appointments` (patient); `/api/v1/operators/me/appointments/*` (operator queue/progress)
- **Clinical:** `/api/v1/clinical-records`, `/api/v1/prescriptions`, `/api/v1/consultation-notes`, `/api/v1/documents`
- **AI:** `/api/v1/ai/conversations` (list/create/get/send, plus `DELETE /api/v1/ai/conversations/:conversationId` for owner-scoped permanent deletion)
- **Payments/refunds:** `/api/v1/payments`, `/api/v1/payments/me`, `/api/v1/payments/stripe/webhook`, `/api/v1/admin/refunds`, `/api/v1/admin/transactions`, `/api/v1/admin/payments`
- **Analytics:** `/api/v1/analytics/operator`, `/api/v1/admin/analytics`
- **Admin:** `/api/v1/admin/appointments` (read-only oversight), `/api/v1/admin/operators`, `/api/v1/admin/clinics`, `/api/v1/admin/accounts`, `/api/v1/admin/departments`, `/api/v1/admin/reviews`, `/api/v1/admin/support-tickets`, `/api/v1/admin/audit-logs`, and verification-document routes

### Assignment compatibility aliases

The brief names literal unversioned challenge paths. These aliases are supported by rewriting to the same canonical `/api/v1` handlers, so they share the same JWT/RBAC middleware, rate limits, validation, and behavior:

| Assignment route | Canonical route |
|---|---|
| `GET /api/analytics/operator` | `GET /api/v1/analytics/operator` |
| `/api/appointments` | `/api/v1/appointments` |
| `/api/slots` | `/api/v1/slots` |
| `/api/admin/*` | `/api/v1/admin/*` |

Public slot discovery (`GET /api/v1/slots` and its `/api/slots` alias) is intentionally unauthenticated; operator slot management and admin routes require JWT authentication with the appropriate role. Protected routes reject missing/invalid tokens with 401 and unauthorized roles with 403.

---

## Database, Bootstrap, and Safety

### Database and index setup

- Use a MongoDB replica set (for example MongoDB Atlas). `connectDatabase` applies `MONGODB_DB_NAME` consistently across the API and every CLI; multi-document transactions and the readiness probe require a writable replica-set primary.
- Apply schema indexes with the reviewed manual workflow from `server/` using the authorized target environment: `npm run indexes:plan` (read-only), `npm run indexes:apply` (creates only missing declared indexes after safety checks), and `npm run indexes:verify` (read-only gate; must exit `0`). Production startup never creates or drops indexes. See `INDEX_MIGRATION_RUNBOOK.md` for the full procedure and duplicate/conflict handling.
- Bootstrap departments only when needed with `npm run departments:bootstrap` (read-only plan) and `npm run departments:bootstrap:apply` (creates only missing departments). Bootstrap the first admin with the explicit opt-in `ADMIN_BOOTSTRAP_ENABLED=true` plus `ADMIN_BOOTSTRAP_*` values via `npm run bootstrap:admin`; remove those values after the one-time run.
- `npm run seed` inserts synthetic fixture data and is blocked in production; seeded users are not credential-bearing login accounts. It is not a substitute for real operator/patient provisioning or admin bootstrap.
- Never run production writes, index changes, or bootstrap commands without explicit authorization. Never commit `.env` or real credentials. Only `.env.example` is tracked.

### Application safety notes

- Models/repositories cover users, operator profiles, departments, clinics, availability rules, slots, appointments, payments, refunds, reviews, favorites, notifications, support tickets, medical documents, verification documents, audit logs, and AI conversations.
- Appointment booking uses a MongoDB transaction and schedule lock/idempotency logic to reject colliding or double-booked slots cleanly (409-style conflicts). Production MongoDB must be a replica set.
- Admin, department, and index setup are explicit one-time/opt-in commands, never automatic on server startup. Use approved non-production data for local testing and do not run production writes from this repository without explicit authorization.

---

## Testing

```powershell
npm run typecheck
npm run lint
npm test
npm run build
```

The suite contains unit, HTTP, and Mongoose-focused tests using synthetic fixtures, in-memory repositories, and isolated test adapters. Standard tests do not require real external-service credentials, a production database, or real payments. Real Stripe webhooks, Google OAuth consent, ImgBB uploads, AI-provider calls, production MongoDB transactions/indexes, and deployed browser behavior remain integration checks that must be run separately. Current executed results should be taken from the actual commands run in the tree being verified rather than hard-coded into this README.

---

## Test Credentials

**Status: NEEDS VERIFICATION.** No credential below has been verified against the live deployment during local source/documentation work. Real credentials are never committed to this repository.

| Role | Email | Password | Status |
|---|---|---|---|
| Admin | [Configure a verified admin email locally] | [Configure a secure admin password locally] | Not working test credentials. Create a real admin account only through the documented secure bootstrap process. |
| Operator / Doctor | `<operator-email>` | `<operator-password>` | **Placeholder — supply after authorized provisioning.** Create through the operator registration flow and approve/verify the operator in the target environment; no operator login account is seeded by this repository. |
| Patient | `<patient-email>` | `<patient-password>` | **Placeholder — supply after authorized provisioning.** Create through the patient registration flow or an authorized operator workflow in the target environment. |

Do not treat placeholder or unverified credentials as working. Never invent credentials or commit real `.env` secrets.

---

## Known Limitations and Remaining Work

- Live Vercel/Render deployment, direct-route reload behavior, CORS, and refresh-persistent auth must be verified after hosting configuration; they are not proven by this repository's local tests.
- Production render origin and hosting environment variables are not stored here; configure `API_PROXY_TARGET` on Vercel and the corresponding Server environment variables on Render.
- Google OAuth, Stripe Test Mode, ImgBB, AI-provider calls, and production MongoDB transactions/indexes require configured external accounts and a live database; verify them end to end before claiming PASS.
- Explanation video, verified live demo credentials, official social/X URL, and verified support hotline/email remain manual deliverables/user inputs.
- Optional features not implemented: persistent dark/light theme toggle, downloadable PDF consultation invoice, saved-specialists/wishlist UI. Stripe is implemented in place of SSLCommerz.
