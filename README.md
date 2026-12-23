# CareSync Server

REST API server for **CareSync — Next-Gen Telehealth & Specialist Care Booking Platform**.

The server is an Express 5 + TypeScript API backed by MongoDB/Mongoose. It implements authentication and session security (including Google OAuth), public discovery, operator self-service and scheduling, appointment booking with persisted attendance and consultation progress, clinical records and symptom logs, digital prescriptions, consultation notes with downloadable files, Stripe Test Mode payments (with an explicit Paid/Unpaid settlement projection) and refunds, reviews and ratings, favorites, notifications, support tickets, private medical-document metadata with a mock storage provider, private operator verification documents with admin review, profile management with server-side ImgBB image uploads, a real LLM-backed AI health assistant with grounded department/specialist recommendations, operator analytics, admin global analytics and transaction audit, admin account/operator/audit management, synthetic seeding, and one-time admin bootstrap.

> **Current integration status:** the companion Next.js client currently renders a public homepage with demo data and does not call these APIs yet. Google OAuth and AI replies require real Google/AI credentials in `server/.env`; private medical and verification document storage uses MongoDB GridFS outside tests (in-memory mock in tests); and ImgBB uploads require a locally configured API key. No live production deployment has been verified.

---

## Main Features

- **Authentication and security** — patient/operator registration, login, Argon2id password hashing, HS256 access tokens, rotating refresh sessions with reuse detection, `HttpOnly` refresh cookie, double-submit CSRF + trusted-origin checks, Helmet, allowlisted credentialed CORS, auth rate limiting, and RBAC/ownership middleware.
- **Google OAuth** — Authorization Code + PKCE flow with signed state cookies, real Google token/userinfo exchange, safe account linking (no auto-link by email), consent-denial handling, and session issuance through the existing auth service.
- **Public discovery** — verified operators, verified clinics, departments, public slots, public reviews/ratings, top-rated operators, and featured operators.
- **Operator self-service** — profile read/update for personal fields (name, phone, avatar URL, bio) and professional fields, multi-clinic associations (maximum 50), and a verified-only public profile projection.
- **Profile management and image uploads** — authenticated users can update their own name, phone, bio, and avatar URL (`PATCH /auth/me`); profile images are uploaded server-side to ImgBB with a server-only API key, validated by MIME/size/magic bytes, and persisted as the avatar URL.
- **Scheduling** — operator availability rules and slot management (create, reschedule, edit mode/clinic/fee, safe removal), plus public slot listing/detail.
- **Appointments** — patient booking, list, detail, cancel, and reschedule; operator queue, start, complete, pay-at-clinic collection, and cancel.
- **Attendance and consultation progress** — persisted operator-marked attendance (`not_marked`/`present`/`absent`) independent of the appointment status, plus the existing `pending → confirmed → in_progress → completed` lifecycle with cancellation and payment states preserved.
- **Clinical records and symptom logs** — patient medical history and symptom logs tied to the patient and optionally to an appointment, authored by the patient or an operator with a treatment relationship.
- **Digital prescriptions** — operator-issued prescriptions tied to a consultation, with medication entries, diagnosis, advice, follow-up date, and patient/operator retrieval.
- **Consultation notes** — one updatable note per appointment with patient/operator retrieval and audited plain-text downloads.
- **Payments and refunds** — Stripe Test Mode Checkout sessions and signed webhooks, pay-at-clinic records, admin refund creation/listing, and idempotency support. Payment DTOs expose the persisted lifecycle status plus an explicit `settlementStatus` (`paid`/`unpaid`), `transactionId`, and `bookingReference`. All monetary values use BDT integer poisha.
- **Reviews and ratings** — patient reviews, admin moderation, public operator/clinic reviews and rating summaries, and top-rated/featured operator lists.
- **Favorites, notifications, and support tickets** — patient/operator support conversations, in-app notifications, and favorites.
- **Private medical documents** — metadata and base64 upload/download API backed by durable MongoDB GridFS private storage outside tests (in-memory mock in tests; maximum upload size 2 MB; no public URLs).
- **Private verification documents** — operator-owned credential uploads (2 MB maximum) with durable MongoDB metadata, private storage references, admin-only audited inspection/download, and linkage to operator verification decisions. Documents are never exposed publicly.
- **AI health assistant** — real LLM-backed conversation API (OpenAI-compatible Chat Completions protocol, configured by environment) with the preserved safety layer: emergency guidance, mandatory disclaimer, diagnosis/prescription refusal, unsafe-output blocking, per-user rate limits, bounded history, and privacy approval. Triage replies recommend a matching department and verified available specialists from the live database.
- **Operator analytics** — operator-scoped analytics endpoint with a compatibility alias. MongoDB aggregation pipelines explicitly use `$match`, `$group`, and `$project` to report collections/refunds (total revenue), monthly booking and completed appointment volume, and the average approved patient rating for the operator's completed appointments.
- **Admin analytics and transaction audit** — admin-only platform-wide overview (revenue, users, active appointments, top departments) and a paginated, filterable platform-wide payment transaction listing with transaction ID and booking reference.
- **Admin tools** — operator verification/suspension/reactivation (including private verification-document inspection), account suspension/reactivation/role changes/session revocation, review moderation, support-ticket management, refund management, and audit log listing/corrections.
- **Synthetic seed and admin bootstrap CLIs** — fail-closed manual CLIs for local development/testing only; never run automatically at startup.
- **Centralized validation and errors** — Zod request schemas, safe `{ success, data }` / `{ success: false, error }` envelopes, redacting logger, and Mongoose error mapping.

---

## Technology Stack

- **Runtime:** Node.js `>=24` (ESM, `"type": "module"`, `NodeNext` module resolution)
- **Framework:** Express 5
- **Language:** TypeScript 5.9 (strict)
- **Validation:** Zod 4 (environment, request, and query validation)
- **Database:** MongoDB via Mongoose 9; `mongodb-memory-server` for isolated integration tests
- **Configuration:** `dotenv`
- **Security:** `argon2` (Argon2id), `jsonwebtoken` (HS256 JWT), `helmet`, `cors`, `express-rate-limit`, `cookie-parser`
- **Payments:** `stripe` SDK (Test Mode)
- **Testing:** Vitest 5 (unit, HTTP, and isolated Mongoose integration tests)
- **Quality:** ESLint 9 + typescript-eslint, `tsc --noEmit`, `tsx` for development/CLIs

---

## Client / Server Architecture

```text
Browser (CareSync Client — Next.js, default http://localhost:3000)
  │  public discovery requests (future wiring) / credentialed auth requests
  │  Authorization: Bearer <access token>, cookies where applicable
  ▼
CareSync Server (Express API, default http://localhost:5000/api/v1)
  ├── Middleware: Helmet, CORS allowlist, JSON parser, cookie-parser, auth, CSRF/origin, rate limit, validation, errors
  ├── Routes (src/routes/)
  │     ├── /api/v1/health
  │     ├── /api/v1/auth
  │     ├── /api/v1/operators, /clinics, /departments, /slots
  │     ├── /api/v1/appointments, /payments, /documents, /uploads, /ai/conversations
  │     ├── /api/v1/clinical-records, /prescriptions, /consultation-notes
  │     ├── /api/v1/reviews, /favorites, /notifications, /support-tickets
  │     ├── /api/v1/operators/me (profile, scheduling, verification documents, appointments)
  │     ├── /api/v1/analytics/operator (+ /api/analytics/operator alias)
  │     └── /api/v1/admin/* (analytics, transactions, operators, verification documents, accounts, refunds, reviews, support, audit logs)
  ├── Services (business rules, ownership, state transitions)
  ├── Repositories (interfaces + Mongoose adapters)
  ├── Models (Mongoose schemas, indexes, shared conventions)
  ├── Providers: Stripe gateways, ImgBB image uploader, OpenAI-compatible AI provider, Google OAuth HTTP provider, MongoDB GridFS private storage (in-memory mock in tests)
  └── MongoDB (replica set required for multi-document transactions)
```

- **Separation of concerns:** routes handle HTTP concerns; services own business rules and authorization context; repositories isolate persistence; explicit DTO allowlists shape responses. Tests use in-memory repositories for unit/HTTP tests and an isolated `mongodb-memory-server` replica set for integration tests.
- **Client relationship:** the client is a separate Next.js application. It reads only `NEXT_PUBLIC_API_BASE_URL` and currently renders demo homepage content. The server's `CORS_ORIGINS` must include the client origin when browser requests are wired up.
- **Secrets stay server-side:** JWT/cookie secrets, Stripe keys, the ImgBB API key, AI API keys, Google OAuth client secrets, database credentials, and any future storage credentials belong only in `server/.env`, never in client `NEXT_PUBLIC_*` variables.

---

## Project Structure

```text
server/
├── src/
│   ├── accounts/        # Admin account management (list, status, role, session revocation)
│   ├── ai/              # AI provider boundary, OpenAI-compatible provider, conversation service/repository
│   ├── analytics/       # Operator and admin analytics service/repository
│   ├── appointments/    # Appointment service, DTOs, errors, repository
│   ├── audit/           # Audit log service, redaction, repository
│   ├── auth/            # Password hashing, tokens, cookies/CSRF, Google OAuth boundary, bootstrap
│   ├── clinical/        # Clinical records, prescriptions, consultation notes (services/repositories)
│   ├── config/          # env.ts, auth.ts, stripe.ts, imgbb.ts, ai.ts, database.ts
│   ├── discovery/       # Public operator/clinic/department discovery
│   ├── documents/       # Medical-document service, mock private storage provider
│   ├── favorites/       # Patient favorites
│   ├── middleware/      # authenticate, authorize, csrf, rateLimit, security, validate, errors
│   ├── models/          # 23 Mongoose models + shared conventions
│   ├── notifications/   # In-app notifications
│   ├── operators/       # Operator self-service, admin verification, scheduling repository boundary
│   ├── payments/        # Stripe Checkout gateway, payment service/repository
│   ├── refunds/         # Stripe Refund gateway, refund service/repository
│   ├── reviews/         # Reviews, moderation, ratings, featured/top-rated
│   ├── routes/          # Express routers mounted in src/app.ts
│   ├── scheduling/      # Availability rules, slots, schedule locks
│   ├── scripts/         # Manual admin bootstrap CLI
│   ├── seed/            # Deterministic synthetic seed framework and CLI
│   ├── support/         # Support tickets and messages
│   ├── types/           # Express request.auth typing
│   ├── uploads/         # ImgBB image upload adapter and profile image service
│   ├── utils/           # AppError, asyncRoute, logger, error mapping, pagination, validation
│   ├── validation/      # Zod request/query schemas
│   └── verification/    # Operator verification documents (private storage, admin review)
├── tests/               # 110 Vitest files (unit, HTTP, isolated Mongoose integration)
├── .env.example         # Documented safe placeholders (tracked)
├── .gitignore           # Ignores .env and .env.* except .env.example
├── eslint.config.mjs
├── package.json
├── tsconfig.json
├── vitest.config.ts
└── README.md
```

---

## Requirements

- Node.js `>=24`
- npm (the repository includes `package-lock.json`)
- A MongoDB connection string (`mongodb://` or `mongodb+srv://`) for running the server, seed, and bootstrap CLIs.
- A MongoDB replica-set deployment (for example MongoDB Atlas) for multi-document transactions used by booking/payment/refund/audit workflows. Standalone MongoDB does not support transactions.
- The normal test suite requires no external database or external service; integration tests start an isolated local `mongodb-memory-server` replica set.

---

## Local Installation and Setup

From the `server/` directory:

```bash
npm install
```

Create a local environment file from the tracked example:

```powershell
# PowerShell
Copy-Item .env.example .env
```

```bash
# Bash
cp .env.example .env
```

Fill in local values in `.env` (never commit it):

- `MONGODB_URI` - your local/development MongoDB connection string.
- `MONGODB_DB_NAME` - optional explicit database name (default `caresync`). It overrides any database path in `MONGODB_URI` and must be identical for the API, CLIs and cron/workers.
- `JWT_ACCESS_SECRET` and `AUTH_COOKIE_SECRET` — two different random secrets of at least 32 characters. For example:
  ```bash
  node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
  ```
- `CORS_ORIGINS` — explicit client origin(s), for example `http://localhost:3000`.
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` — Stripe Test Mode values (replace the `sk_test_replace_me` / `whsec_replace_me` placeholders; the default app constructs Stripe gateways at startup and fails closed without them).

Start the development server:

```bash
npm run dev
```

Verify the API:

```bash
curl http://localhost:5000/api/v1/health
```

The default local API base URL is `http://localhost:5000/api/v1`.

> **Never commit `.env` or real credentials.** `.env` and `.env.*` are git-ignored; only `.env.example` is unignored and tracked. Validation errors report variable names/messages, never values.

---

## Environment Variables

The source code reads exactly the variables below (from `src/config/env.ts`, `src/config/auth.ts`, `src/config/stripe.ts`, `src/config/imgbb.ts`, `src/config/ai.ts`, `src/seed/seedConfig.ts`, and `src/auth/adminBootstrap.ts`). Copy `.env.example` to `.env` and provide real values locally.

| Variable | Required | Default | Description |
|---|---|---|---|
| `NODE_ENV` | No | `development` | One of `development`, `test`, `production`. Controls production-only safeguards (Secure cookies, CORS requirement, Stripe return-URL requirements, seed refusal). |
| `PORT` | No | `5000` | HTTP port (integer `1`–`65535`). |
| `TRUST_PROXY_HOPS` | No | `0` | Number of trusted reverse-proxy hops (`0`–`10`). Keep `0` for direct connections; use `1` (or the platform's documented value) behind Render/Vercel so rate limiting sees the real client IP. |
| `MONGODB_URI` | Yes | - | MongoDB connection string starting with `mongodb://` or `mongodb+srv://`. Never log or commit it. |
| `MONGODB_DB_NAME` | No | `caresync` | Explicit database name (1-63 chars; letters, digits, `_`, `-`). Overrides any database path in `MONGODB_URI`; must match across the API, CLIs and workers. |
| `JWT_ACCESS_SECRET` | Yes | — | Server-side HS256 signing secret; at least 32 characters and must differ from `AUTH_COOKIE_SECRET`. |
| `AUTH_COOKIE_SECRET` | Yes | — | Server-side HMAC-SHA256 secret used to sign and verify the OAuth state cookie payload; at least 32 characters and must differ from `JWT_ACCESS_SECRET`. |
| `CORS_ORIGINS` | Yes in production | `http://localhost:3000,http://localhost:5173` outside production | Comma-separated explicit `http(s)` origins for credentialed CORS. Wildcards, paths, queries, fragments, and credentials are rejected. Empty/unset in production fails closed. |
| `GOOGLE_OAUTH_CLIENT_ID` | No | disabled | Google OAuth client ID. Must be configured together with `GOOGLE_OAUTH_CLIENT_SECRET` and `GOOGLE_OAUTH_REDIRECT_URI`. |
| `GOOGLE_OAUTH_CLIENT_SECRET` | No | disabled | Server-only Google OAuth client secret. Never expose it to the client or commit it. |
| `GOOGLE_OAUTH_REDIRECT_URI` | No | disabled | Must be an `http(s)` URL without credentials or fragments whose path is exactly `/api/v1/auth/google/callback`. Example local callback: `http://localhost:5000/api/v1/auth/google/callback`. |
| `STRIPE_SECRET_KEY` | Yes | — | Stripe Test Mode secret API key (`sk_test_…`). Server startup fails closed without it; never expose to the browser. |
| `STRIPE_WEBHOOK_SECRET` | Yes | — | Signing secret (`whsec_…`) for `/api/v1/payments/stripe/webhook`; server startup fails closed without it. |
| `STRIPE_PUBLISHABLE_KEY` | No | — | Optional Stripe Test Mode publishable key (`pk_test_…`). Parsed as an optional trimmed string by `src/config/stripe.ts`, but not used by current server routes (no client payment UI yet). |
| `STRIPE_CHECKOUT_SUCCESS_URL` | No | `http://localhost:3000/payments/success?session_id={CHECKOUT_SESSION_ID}` | `http(s)` URL Stripe redirects to after Checkout success. The `{CHECKOUT_SESSION_ID}` placeholder is preserved. Required in production, where localhost/loopback hosts are rejected. |
| `STRIPE_CHECKOUT_CANCEL_URL` | No | `http://localhost:3000/payments/cancel` | `http(s)` URL Stripe redirects to when the patient cancels Checkout. Required in production, where localhost/loopback hosts are rejected. |
| `IMGBB_API_KEY` | Yes for profile-image uploads | — | Server-only ImgBB API key used by `POST /api/v1/uploads/profile-image`. The server still starts without it, but upload requests fail closed. Never expose it to the browser, log it, or commit it. |
| `IMGBB_UPLOAD_URL` | No | `https://api.imgbb.com/1/upload` | Optional `http(s)` override of the ImgBB upload endpoint (no credentials allowed). |
| `AI_API_KEY` | Yes for the AI assistant | — | Server-only key for the configured LLM provider. The assistant fails closed without it; never expose it to the browser, log it, or commit it. |
| `AI_MODEL` | Yes for the AI assistant | — | Provider model name (at most 128 characters). |
| `AI_BASE_URL` | No | `https://api.openai.com/v1` | OpenAI-compatible API base URL (for example Gemini's compatible endpoint). Must be `http(s)` without credentials, query, or fragment. |
| `AI_REQUEST_TIMEOUT_MS` | No | `30000` | Provider request timeout in milliseconds (1000–120000). |
| `SEED_ENABLED` | No (required for `npm run seed`) | disabled | Must be `true` (case-insensitive, surrounding whitespace ignored) to run `npm run seed` in `development`/`test`. `NODE_ENV=production` is always refused. Not read by the HTTP server. |
| `ADMIN_BOOTSTRAP_ENABLED` | No (required for `npm run bootstrap:admin`) | disabled | Must be `true` (case-insensitive, surrounding whitespace ignored) for the one-time admin bootstrap CLI. Never read by normal server startup. |
| `ADMIN_BOOTSTRAP_EMAIL` | No (required to bootstrap) | — | Explicit first-admin email for the manual CLI. No default admin email exists. |
| `ADMIN_BOOTSTRAP_PASSWORD` | No (required to bootstrap) | — | Policy-compliant first-admin password for the manual CLI (8–256 characters, at least one lowercase, one uppercase, and one symbol). Never commit or print it. |
| `ADMIN_BOOTSTRAP_NAME` | No | `CareSync Administrator` | Optional first-admin display name for the manual CLI. |

### Fixed authentication/JWT settings (not environment variables)

This project uses **custom HS256 JWT authentication** (`jsonwebtoken`), not Better Auth. The following values are constants in `src/config/auth.ts` and are not configurable through `.env`:

- **JWT issuer:** `caresync-server`
- **JWT audience:** `caresync-api`
- **Access token TTL:** 15 minutes (`900` seconds)
- **Refresh session TTL:** 7 days (`604800` seconds)
- **OAuth state TTL:** 10 minutes (`600` seconds)
- **Cookies:** `caresync_refresh` (`HttpOnly`, `SameSite=Strict`, `Path=/api/v1/auth`), `caresync_csrf` (readable by browser JS for CSRF header, `SameSite=Strict`, `Path=/`, optional `AUTH_COOKIE_DOMAIN` for sibling subdomains), `caresync_oauth_state` (`HttpOnly`, `SameSite=Lax`, `Path=/api/v1/auth/google`)
- Cookies use `Secure` when `NODE_ENV=production`; production must run over HTTPS.
- Access tokens are returned in JSON as `accessToken` with `tokenType: "Bearer"` and `expiresIn: 900`; refresh tokens are delivered only through the refresh cookie.
- `POST /api/v1/auth/refresh` and `POST /api/v1/auth/logout` require a trusted `Origin` header from `CORS_ORIGINS` and a matching `X-CSRF-Token` header/`caresync_csrf` cookie.

### Stripe configuration notes

- Online payments use **Stripe Test Mode** only. Do not put live keys in `.env`, source files, or tests.
- No Stripe price/product ID environment variables are read. Checkout Sessions use inline `price_data` with product name `CareSync consultation`, currency `bdt`, and the appointment consultation fee in integer poisha. Idempotency prefixes are `caresync_checkout_` and `caresync_refund_`.
- Webhook endpoint: `POST /api/v1/payments/stripe/webhook`; it is mounted before `express.json()` so signatures are verified against raw request bytes. Handled events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `payment_intent.succeeded`, `payment_intent.processing`, `payment_intent.payment_failed`, and `payment_intent.canceled`.
- **BDT caveat:** confirm BDT presentment/settlement support and minimum charge amounts for your Stripe account/region in Test Mode before any live rollout.

### Features with no environment variables yet

- **Private document storage:** no storage environment variables are read. Outside tests the server uses `MongoGridFSPrivateStorageProvider` (`providerName: "mongodb-gridfs"`) in the explicitly configured database (`MONGODB_DB_NAME`, default `caresync`, on the `MONGODB_URI` deployment); tests use the in-memory `MockPrivateStorageProvider`. Bytes are durable across restarts in MongoDB, addressed by opaque keys, and no public document URLs exist.

### Legacy/unused names in the local `.env`

An audit of the local (git-ignored) `server/.env` found legacy keys that the current source code does **not** read. They are intentionally not documented as supported configuration:

`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `SSLCOMMERZ_STORE_ID`, `SSLCOMMERZ_STORE_PASSWORD`, `SSLCOMMERZ_IS_LIVE`, `STORAGE_PROVIDER`, `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY`, `STORAGE_BUCKET`.

In particular, the supported Google names are `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, and `GOOGLE_OAUTH_REDIRECT_URI` (configured together, with the callback path enforced); the legacy `GOOGLE_CLIENT_*` / `GOOGLE_REDIRECT_URI` names are ignored. Do not rename or add only part of the supported Google trio in a way that leaves configuration invalid. No secret values are reproduced here.

---

## Stripe Test Mode Setup

1. In the Stripe Dashboard (Test Mode), create or locate a test secret key and set `STRIPE_SECRET_KEY` locally.
2. Forward webhooks to the local server and copy the printed signing secret into `STRIPE_WEBHOOK_SECRET`:
   - `stripe listen --forward-to localhost:5000/api/v1/payments/stripe/webhook`
   - Or register `/api/v1/payments/stripe/webhook` in the Dashboard and subscribe it to the handled events listed above.
3. Set `STRIPE_CHECKOUT_SUCCESS_URL` / `STRIPE_CHECKOUT_CANCEL_URL` to the frontend return pages. The success URL may include `{CHECKOUT_SESSION_ID}`; it is a UI redirect only and never confirms payment by itself. In production both values are required and must not use localhost or a loopback address.
4. Keep webhook signature verification on raw request bytes; do not place a body-parsing/JSON-mutating proxy ahead of the webhook route.
5. The client payment UI is not part of this repository yet; a future client calls `POST /api/v1/payments/initiate` with the patient session and redirects the browser to the returned `checkout.redirectUrl`.

---

## AI Health Assistant Setup

1. Set `AI_API_KEY` and `AI_MODEL` in `server/.env`. These are server-only values; never send them to the client.
2. Optionally set `AI_BASE_URL` to any OpenAI-compatible Chat Completions endpoint (for example `https://generativelanguage.googleapis.com/v1beta/openai` for Gemini) and `AI_REQUEST_TIMEOUT_MS`.
3. Missing or invalid configuration fails closed with `500 AI_INVALID_CONFIGURATION` when the assistant is used; provider timeouts/outages return `502 AI_PROVIDER_UNAVAILABLE`; provider HTTP 429 returns `429 AI_RATE_LIMITED`.
4. The adapter uses the OpenAI-compatible Chat Completions protocol. Provider response bodies, API keys, and patient message content are never logged in errors or audit entries.
5. Safety behavior is enforced server-side regardless of provider: emergency guidance, mandatory disclaimer, diagnosis/prescription refusal, unsafe-output blocking, bounded history, per-user rate limiting, and external-provider privacy approval. Triage replies may recommend a matching department and verified available specialists from the database, but never replace a licensed doctor.

---

## Google OAuth Setup

1. In Google Cloud Console, create an OAuth 2.0 **Web application** client.
2. Add the exact authorized redirect URI: `http://localhost:5000/api/v1/auth/google/callback` locally (or `https://<api-domain>/api/v1/auth/google/callback` in deployment).
3. Set `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, and `GOOGLE_OAUTH_REDIRECT_URI` together in `server/.env`. The server validates the callback path and refuses partial configuration.
4. `GET /api/v1/auth/google/start` begins login; an authenticated `POST /api/v1/auth/google/link/start` links Google to the current account. Existing email/password login and refresh-token rotation are unaffected.
5. The legacy names `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REDIRECT_URI` are not read.

---

## Scripts and Development Commands

Run all commands from `server/`:

| Command | Purpose |
|---|---|
| `npm run dev` | Start development server in watch mode (`tsx watch src/server.ts`) |
| `npm run build` | Compile TypeScript to `dist/` (`tsc -p tsconfig.json`) |
| `npm start` | Run compiled server (`node dist/server.js`) |
| `npm run typecheck` | Type-check without emitting files (`tsc --noEmit`) |
| `npm run lint` | Run ESLint over the repository |
| `npm test` | Run the full Vitest suite (`vitest run`; no external database or external service required) |
| `npm run seed` | Run the manual synthetic seed CLI (`tsx src/seed/runSeed.ts`); requires `SEED_ENABLED=true`, non-production `NODE_ENV`, and valid `MONGODB_URI`. Never runs automatically. |
| `npm run bootstrap:admin` | Run the one-time manual admin bootstrap CLI (`tsx src/scripts/bootstrapAdmin.ts`); requires `ADMIN_BOOTSTRAP_ENABLED=true` plus email/password values. Never runs automatically at startup. |
| `npm run stale-holds:sweep` | Run the standalone stale-hold sweep worker (`tsx src/scripts/runStaleHoldSweep.ts`); requires `STALE_HOLD_SWEEP_ENABLED=true` and a valid `MONGODB_URI`. Never starts inside the web server. See [`STALE_HOLD_SWEEP_RUNBOOK.md`](./STALE_HOLD_SWEEP_RUNBOOK.md). |
| `npm run departments:bootstrap` | Read-only plan for the initial platform department configuration (`tsx src/scripts/bootstrapDepartments.ts`); requires `DEPARTMENTS_BOOTSTRAP_ENABLED=true` and a valid `MONGODB_URI`. Never runs automatically. |
| `npm run departments:bootstrap:apply` | Idempotent apply of the initial department configuration (`... --apply`); creates only missing departments by slug and never overwrites existing or admin-edited records. |
| `npm run indexes:plan` | Read-only index inspection against `MONGODB_URI` (`tsx src/scripts/bootstrapIndexes.ts --plan`). Reports every declared schema index as present/missing/conflict and preflights missing unique indexes for duplicate data. Never writes. |
| `npm run indexes:verify` | Read-only index gate; exits non-zero if any declared index is missing or blocked. |
| `npm run indexes:apply` | Reviewed manual index bootstrap; creates only missing declared indexes, blocks without changes on conflicts/duplicate data, never drops/rebuilds indexes, and verifies afterward. See [`INDEX_MIGRATION_RUNBOOK.md`](./INDEX_MIGRATION_RUNBOOK.md). |

### Test, Lint, Typecheck, and Build

```bash
# Typecheck
npm run typecheck

# Lint
npm run lint

# Full test suite (119 test files / 904 tests)
npm test

# Compile production output to dist/
npm run build
```

- Unit and HTTP tests use synthetic fixtures, in-memory repositories, and ephemeral localhost Express servers; they never use real credentials or a real database.
- Integration tests start isolated local `mongodb-memory-server` replica sets with dedicated test databases and clean up afterward; they never connect to Atlas or a real database.
- The normal test suite never runs the seed or admin bootstrap CLIs and never makes real external calls to Google, Stripe, or an AI/storage provider.
- The commands above pass in the current repository state. The `seed`, `bootstrap:admin`, `departments:bootstrap*`, and `indexes:*` CLIs require explicit opt-in and a disposable local/authorized database, so they are documented but not executed against any real/shared/production database; without their opt-in flags `seed`, `bootstrap:admin`, and `departments:bootstrap*` fail closed with `SEED_NOT_ENABLED`, `ADMIN_BOOTSTRAP_DISABLED`, and the department-bootstrap disabled error respectively.

---

## API Overview

- **Base URL (local):** `http://localhost:5000/api/v1`. All paths below are relative to `/api/v1` unless noted.
- **Response envelope:** success `{ "success": true, "data": ... }`; error `{ "success": false, "error": { "code", "message", "details?" } }`.
- **Authentication:** protected routes require `Authorization: Bearer <accessToken>`. Public routes need no authentication. Role requirements are enforced by middleware (`patient`, `operator`, `admin`); suspended accounts are rejected even with a valid token. Resource ownership failures use `404` to avoid leaking existence.
- **Validation:** strict Zod schemas live in `src/validation/`; invalid input returns `400 VALIDATION_ERROR` without echoing submitted values.
- **Rate limiting:** all auth routes except `GET /auth/me` (patient/operator registration, login, refresh, logout, and Google start/link/callback) share an in-memory limiter (default 20 requests / 15 minutes / IP).

### Public and authentication endpoints

| Area | Method & path | Notes |
|---|---|---|
| Health | `GET /health` | Application status, MongoDB connection state, uptime, timestamp. |
| Auth | `POST /auth/register/patient` | Register a patient; returns user, access token, and auth cookies. |
| Auth | `POST /auth/register/operator` | Register an operator plus pending `OperatorProfile`; returns session. |
| Auth | `POST /auth/login` | Email/password login; identical `401` for unknown email or wrong password. |
| Auth | `POST /auth/refresh` | Rotate refresh session; requires refresh cookie + trusted `Origin` + CSRF header. |
| Auth | `POST /auth/logout` | Revoke presented session, clear cookies; idempotent `204`; requires trusted `Origin` + CSRF. |
| Auth | `GET /auth/me` | Current safe public user; requires Bearer access token. |
| Auth | `PATCH /auth/me` | Updates only the authenticated user's own `name`, `phone`, `bio`, and `avatarUrl` (nullable to clear); strict allowlist, no client-supplied user id. |
| Auth | `GET /auth/google/start` | Starts Google OAuth with a signed state cookie; returns `503 GOOGLE_OAUTH_NOT_CONFIGURED` when the Google trio is not configured. |
| Auth | `POST /auth/google/link/start` | Authenticated Google account-link start; requires Bearer token. |
| Auth | `GET /auth/google/callback` | OAuth callback; validates signed state + PKCE, exchanges the code with Google, handles consent denial, and issues the existing auth session. |
| Discovery | `GET /operators`, `GET /operators/:id` | Verified, active operators; explicit public DTOs. |
| Discovery | `GET /clinics`, `GET /clinics/:idOrSlug` | Verified clinics; detail by ObjectId or slug. |
| Discovery | `GET /departments`, `GET /departments/:idOrSlug` | Departments; detail by ObjectId or slug. |
| Scheduling | `GET /slots`, `GET /slots/:slotId` | Public slot listing and detail. |
| Reviews | `GET /operators/:operatorId/reviews`, `GET /operators/:operatorId/rating` | Public approved reviews/rating summary for an operator. |
| Reviews | `GET /clinics/:clinicId/reviews`, `GET /clinics/:clinicId/rating` | Public approved reviews/rating summary for a clinic. |
| Reviews | `GET /reviews/top-rated-operators`, `GET /reviews/featured-operators` | Public ranked/featured verified operator lists. |
| Payments | `POST /payments/stripe/webhook` | Stripe signed webhook; raw body, signature verified; public provider endpoint. |

### Patient endpoints (Bearer token, `patient` role)

| Area | Method & path |
|---|---|
| Appointments | `POST /appointments`, `GET /appointments`, `GET /appointments/:appointmentId`, `POST /appointments/:appointmentId/cancel`, `POST /appointments/:appointmentId/reschedule` |
| Clinical records | `POST /clinical-records`, `GET /clinical-records`, `GET /clinical-records/:recordId` |
| Prescriptions | `GET /prescriptions`, `GET /prescriptions/:prescriptionId` |
| Consultation notes | `GET /consultation-notes`, `GET /consultation-notes/:noteId`, `GET /consultation-notes/:noteId/download` |
| Payments | `POST /payments/initiate`, `GET /payments/appointments/:appointmentId`, `GET /payments/:paymentId` |
| Reviews | `POST /reviews`, `GET /reviews/me`, `GET /reviews/me/:reviewId`, `DELETE /reviews/:reviewId` |
| Favorites | `POST /favorites`, `GET /favorites`, `DELETE /favorites/:targetType/:targetId` |
| Medical documents | `POST /documents`, `GET /documents`, `DELETE /documents/:documentId` (patient-only); `GET /documents/:documentId` and `GET /documents/:documentId/download` also allow `operator` |
| AI assistant | `POST /ai/conversations`, `GET /ai/conversations`, `GET /ai/conversations/:conversationId`, `POST /ai/conversations/:conversationId/messages` |

### Shared support-ticket endpoints (Bearer token, `patient` or `operator` role)

| Area | Method & path | Notes |
|---|---|---|
| Support tickets | `POST /support-tickets`, `GET /support-tickets`, `GET /support-tickets/:ticketId`, `POST /support-tickets/:ticketId/messages` | Only the ticket owner can read or post; admins use the separate `/admin/support-tickets` routes. |

### Notification endpoints (Bearer token, any authenticated role)

| Area | Method & path | Notes |
|---|---|---|
| Notifications | `GET /notifications`, `GET /notifications/unread-count`, `POST /notifications/read-all`, `GET /notifications/:notificationId`, `PATCH /notifications/:notificationId/read` | Each authenticated user (`patient`, `operator`, or `admin`) can access only its own notifications. |

### Profile image upload (Bearer token, any authenticated role)

| Area | Method & path | Notes |
|---|---|---|
| Image upload | `POST /uploads/profile-image` | JSON `{ mimeType, contentBase64 }` with `image/jpeg`, `image/png`, or `image/webp`, maximum 5 MB. The server uploads to ImgBB with `IMGBB_API_KEY`, persists the returned URL as the user's avatar, and returns only `{ avatarUrl }`. Storage references and the API key are never returned. |

### Operator endpoints (Bearer token, `operator` role)

| Area | Method & path (mounted under `/operators/me` unless noted) |
|---|---|
| Profile | `GET /`, `PATCH /`, `PUT /clinics/:clinicId`, `DELETE /clinics/:clinicId`, `GET /public-profile` |
| Scheduling | `GET /availability-rules`, `POST /availability-rules`, `PATCH /availability-rules/:ruleId`, `DELETE /availability-rules/:ruleId`, `GET /slots`, `POST /slots`, `PATCH /slots/:slotId`, `PATCH /slots/:slotId/status`, `DELETE /slots/:slotId` |
| Verification documents | `POST /verification-documents`, `GET /verification-documents`, `GET /verification-documents/:documentId`, `DELETE /verification-documents/:documentId` |
| Appointments | `GET /appointments/queue`, `GET /appointments`, `GET /appointments/:appointmentId`, `POST /appointments/:appointmentId/start`, `POST /appointments/:appointmentId/complete`, `PATCH /appointments/:appointmentId/attendance`, `POST /appointments/:appointmentId/pay-at-clinic`, `POST /appointments/:appointmentId/cancel` |
| Clinical records | `GET /patients/:patientId/clinical-records`, `POST /patients/:patientId/clinical-records`, `GET /clinical-records/:recordId` |
| Prescriptions | `POST /appointments/:appointmentId/prescriptions`, `GET /prescriptions`, `GET /prescriptions/:prescriptionId` |
| Consultation notes | `POST /appointments/:appointmentId/consultation-notes`, `PATCH /consultation-notes/:noteId`, `GET /consultation-notes`, `GET /consultation-notes/:noteId`, `GET /consultation-notes/:noteId/download` |
| Analytics | `GET /api/v1/analytics/operator` (compatibility alias: `GET /api/analytics/operator`) |

### Admin endpoints (Bearer token, `admin` role)

| Area | Method & path |
|---|---|
| Operators | `GET /admin/operators`, `GET /admin/operators/:operatorId`, `PATCH /admin/operators/:operatorId/verification`, `POST /admin/operators/:operatorId/suspend`, `POST /admin/operators/:operatorId/reactivate`, `GET /admin/operators/:operatorId/audit-history` |
| Verification documents | `GET /admin/operators/:operatorId/verification-documents`, `GET /admin/verification-documents/:documentId`, `GET /admin/verification-documents/:documentId/download` |
| Refunds | `POST /admin/refunds`, `GET /admin/refunds/payment/:paymentId`, `GET /admin/refunds/:refundId` |
| Reviews | `GET /admin/reviews`, `PATCH /admin/reviews/:reviewId/moderate` |
| Support | `GET /admin/support-tickets`, `GET /admin/support-tickets/:ticketId`, `PATCH /admin/support-tickets/:ticketId`, `POST /admin/support-tickets/:ticketId/messages` |
| Accounts | `GET /admin/accounts`, `GET /admin/accounts/:userId`, `POST /admin/accounts/:userId/suspend`, `POST /admin/accounts/:userId/reactivate`, `PATCH /admin/accounts/:userId/role`, `POST /admin/accounts/:userId/revoke-sessions` |
| Audit logs | `GET /admin/audit-logs`, `GET /admin/audit-logs/:auditId`, `POST /admin/audit-logs/:auditId/corrections` |
| Analytics | `GET /admin/analytics` |
| Transactions | `GET /admin/transactions` (query: `status`, `from`, `to`, `page`, `limit`) |

> Request/response body schemas, validation rules, and error codes are defined in `src/validation/` and the service/DTO modules. This overview lists routes; it is not a substitute for those schemas.

**Profile, verification-document, and scheduling contracts**

- `PATCH /api/v1/auth/me` and `PATCH /api/v1/operators/me` accept only allowlisted fields; `null` clears optional values. Ownership always comes from the access token, never from a body id.
- Verification documents are private: uploads (PDF/JPEG/PNG/WebP, maximum 2 MB) return safe metadata only, never storage keys or URLs. Operators can list, read, and delete only their own active documents; deletion returns `409 VERIFICATION_DOCUMENT_IN_USE` once a verification decision references the document. Admins inspect metadata through the admin routes and download bytes as audited `no-store` attachments.
- `PATCH /api/v1/admin/operators/:operatorId/verification` accepts unique `verificationDocumentIds`. Every id must exist, be active, and belong to that operator; valid ids are stored on the sensitive `OperatorProfile.verificationDocumentIds` field and are never returned in DTOs.
- `PATCH /api/v1/operators/me/slots/:slotId` accepts `startsAt`, `endsAt`, `mode`, `clinicId`, `feePoisha`, and `status`. Time changes are re-validated against the slot's availability rule, clinic changes must reference an associated clinic, and overlapping intervals are rejected with `409 SLOT_OVERLAP`. `DELETE /api/v1/operators/me/slots/:slotId` removes only `available`/`cancelled` slots; held or booked slots return `409 SLOT_NOT_MODIFIABLE`.

**Clinical workflow contracts**

- Attendance is persisted on the appointment (`not_marked` | `present` | `absent`) and marked only by the owning operator through `PATCH /operators/me/appointments/:appointmentId/attendance`. It is never derived from appointment status, and the queue returns the stored value across progress transitions.
- Clinical records accept `recordType` `medical_history` or `symptom_log` (symptom logs require symptoms; severity is symptom-log only) and an optional `appointmentId` that must belong to the patient (and to the operator when operator-authored). Patients read only their own records; an operator needs a non-cancelled appointment relationship with the patient.
- Prescriptions are issued only by the owning operator for `in_progress`/`completed` appointments. Patient, operator, clinic, and department are copied from the appointment; other statuses return `409 PRESCRIPTION_NOT_ALLOWED`. Patients retrieve only their own prescriptions and operators only those they issued.
- Consultation notes are limited to one per appointment, created for `in_progress`/`completed` appointments and updated only by the owning operator. Duplicate creation returns `409 CONSULTATION_NOTE_ALREADY_EXISTS`; downloads are audited plain-text attachments (`no-store`, `nosniff`) available only to the recorded patient and operator.

**Payment contracts**

- `PaymentDto` keeps the persisted lifecycle `status` and adds `settlementStatus` (`paid` for `paid`/`partially_refunded`/`refunded`, otherwise `unpaid`), `transactionId` (`tranId` or `null`), and `bookingReference` (the appointment id).
- Stripe Checkout return URLs are UI redirects only. Appointment confirmation happens exclusively from a signature-verified webhook whose transaction, booking reference, amount, and currency match the stored payment.
- Webhook handling is idempotent: duplicate paid events return `already-paid`/`confirmed`, duplicate terminal failure or expiry events return their already-* outcome, and late events after a terminal state are ignored without reviving the payment or appointment.
- Initiation and pay-at-clinic collection are protected by `IdempotencyRecord`; retries reuse the pending payment/checkout session instead of creating a second charge.

**Analytics and transaction audit contracts**

- `GET /api/v1/analytics/operator` and `GET /api/v1/admin/analytics` return `{ success: true, data: { analytics } }`. Operator analytics includes `collections` (gross/online/pay-at-clinic/refunds/net), `appointments.byBookingMonth`, `appointments.byCompletedMonth`, and `rating` (approved reviews for completed appointments only). Admin analytics includes `revenue` (same net calculation across the platform), `users` (total/active/suspended/byRole), `appointments.active`, and `topDepartments` (top 5 by volume).
- `GET /api/v1/admin/transactions` returns `{ success: true, data: { items, pagination } }`, newest first. Optional query filters: `status` (a payment status), `from` and `to` (inclusive `YYYY-MM-DD` calendar dates in `Asia/Dhaka` applied to `createdAt`), `page` (default `1`), and `limit` (default `20`, max `100`). Each item is a safe payment presentation with `transactionId` (`tranId` or `null`) and `bookingReference` (the appointment ID); provider secrets, card data, and raw gateway payloads are never returned.

---

## Database and Models

MongoDB collections are registered through explicit names in `src/models/shared/collectionNames.ts` (23 models):

`users`, `operator_profiles`, `clinics`, `departments`, `availability_rules`, `slots`, `schedule_locks`, `appointments`, `payments`, `refunds`, `reviews`, `favorites`, `notifications`, `support_tickets`, `medical_documents`, `verification_documents`, `clinical_records`, `prescriptions`, `consultation_notes`, `refresh_sessions`, `ai_conversations`, `audit_logs`, `idempotency_records`.

Conventions:

- **Timestamps:** stored as UTC `Date` values; display timezone conversion belongs to the presentation layer.
- **Money:** non-negative safe integers in **poisha**; currency **BDT** (`POISHA_PER_TAKA = 100`). Floating-point arithmetic is not used for money.
- **Sensitive fields:** declared sensitive paths (password hashes, refresh token hashes, storage keys, private document messages, etc.) are `select: false` and stripped from `toJSON()`/`toObject()`; services also use explicit DTO allowlists.
- **Indexes:** declared explicitly on schemas (75 indexes across 23 models, including unique/partial/sparse constraints and one refresh-session TTL index). `autoIndex` is disabled in production; create production indexes through the reviewed manual bootstrap in [`INDEX_MIGRATION_RUNBOOK.md`](./INDEX_MIGRATION_RUNBOOK.md) (`npm run indexes:plan`, `indexes:verify`, `indexes:apply`) before deploying matching code. The bootstrap only creates missing indexes, never drops/rebuilds existing indexes, and blocks without changes on definition conflicts or duplicate data. Development/test may auto-create indexes via the shared index policy.
- **Transactions:** `withTransaction` in `src/config/database.ts` requires a connected replica set and applies bounded retries only for MongoDB's `TransientTransactionError` (whole callback with a fresh session) and `UnknownTransactionCommitResult` (commit retry only on the same session); validation, duplicate-key, and business errors are not retried. Callbacks are database-only and must be safe to rerun; external Stripe operations stay outside transaction callbacks.
- **Idempotency retention:** `idempotency_records` has no TTL/expiry field. Records are intentionally retained indefinitely for now (PAY-006 decision) because they protect financial/booking replay and conflict decisions; no automatic cleanup is enabled. Payment initiation, pay-at-clinic, appointment create, and appointment reschedule use separate scopes; refunds use the separate `refunds.idempotencyKey` unique index.
- **Seed data:** the synthetic seed CLI inserts 16 deterministic fixtures across 6 models (`departments`, `clinics`, `users`, `operator_profiles`, `availability_rules`, `slots`) using insert-only `$setOnInsert` upserts. Seeded users use `@caresync.example` emails and have no credentials, so they cannot log in. Seeding is blocked in production and requires `SEED_ENABLED=true`.

---

## Synthetic Seed and Admin Bootstrap

### Synthetic seed (`npm run seed`)

- Manual CLI only; never imported by server startup or tests.
- Requires `NODE_ENV=development` or `test`, `SEED_ENABLED=true`, and a valid `MONGODB_URI`.
- `NODE_ENV=production` is always refused.
- Inserts missing deterministic synthetic fixtures; never deletes or modifies existing records.
- Never point it at production, shared staging, or real patient data. Use a disposable local/development database.

```powershell
# PowerShell (set only for the authorized seed run)
$env:NODE_ENV = "development"
$env:SEED_ENABLED = "true"
$env:MONGODB_URI = "mongodb://127.0.0.1:27017/caresync_local_dev"
npm run seed
Remove-Item Env:SEED_ENABLED
```

### Admin bootstrap (`npm run bootstrap:admin`)

- No admin is ever created automatically at startup, import, seed, or test setup.
- Manual CLI only; requires `ADMIN_BOOTSTRAP_ENABLED=true`, a valid `ADMIN_BOOTSTRAP_EMAIL`, a policy-compliant `ADMIN_BOOTSTRAP_PASSWORD`, and optional `ADMIN_BOOTSTRAP_NAME` (default `CareSync Administrator`).
- Refuses if any admin already exists or if the email already belongs to any account; never promotes an existing account.
- Clear the bootstrap env values after use; the CLI never prints email, password, or hash.
- This is a provisional fail-closed provisioning mechanism; final production admin credential policy remains unresolved.

### Initial department configuration (`npm run departments:bootstrap`)

- Manual CLI only; never imported by server startup or tests.
- Requires `DEPARTMENTS_BOOTSTRAP_ENABLED=true` and a valid `MONGODB_URI`.
- The default command is a **read-only plan**. `npm run departments:bootstrap:apply` creates the six real platform departments (Cardiology, Neurology, Pediatrics, Dermatology, Orthopedics, General Medicine) only when they are missing.
- Idempotent and non-destructive: existing slugs are preserved even if an Admin renamed the department; a desired name already owned by a different slug aborts before any write. Admin edits are never overwritten.
- Never runs automatically at startup, deploy, or test. Production requires a deliberate manual `--apply` run with the flag set.

```powershell
# PowerShell (set only for the authorized run)
$env:DEPARTMENTS_BOOTSTRAP_ENABLED = "true"
$env:MONGODB_URI = "mongodb://127.0.0.1:27017/caresync_local_dev"
npm run departments:bootstrap        # read-only plan
npm run departments:bootstrap:apply  # create missing departments
Remove-Item Env:DEPARTMENTS_BOOTSTRAP_ENABLED
```

---

## Deployment Instructions

A GitHub Actions CI workflow (`.github/workflows/ci.yml`) and a secret-free Render blueprint (`render.yaml`) are included. No Dockerfile exists and no live deployment has been performed or verified.

Generic deployment checklist for the API:

1. **Provision MongoDB** with a replica-set deployment (for example MongoDB Atlas) and a dedicated database/user. Do not reuse the local development database.
2. **Set production environment variables** in the hosting provider's secret manager:
   - `NODE_ENV=production`
   - `PORT` (as required by the host)
   - `MONGODB_URI`
   - `MONGODB_DB_NAME=caresync` (same value for the API, every CLI and every cron/worker)
   - `JWT_ACCESS_SECRET` and `AUTH_COOKIE_SECRET` (different, at least 32 random characters each)
   - `CORS_ORIGINS` — explicit HTTPS origin(s) of the deployed client (required in production; wildcards rejected)
   - `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (Stripe Test Mode for staging/testing; do not use live keys unless explicitly approved)
   - `STRIPE_CHECKOUT_SUCCESS_URL`, `STRIPE_CHECKOUT_CANCEL_URL` — deployed client return URLs
   - `STRIPE_PUBLISHABLE_KEY` if desired for a future client payment UI
   - `IMGBB_API_KEY` for profile-image uploads (server-only; the endpoint fails closed without it)
   - `AI_API_KEY` and `AI_MODEL` (server-only) plus optional `AI_BASE_URL` / `AI_REQUEST_TIMEOUT_MS` for the AI health assistant
   - Optionally the full Google OAuth trio `GOOGLE_OAUTH_CLIENT_ID` + `GOOGLE_OAUTH_CLIENT_SECRET` + `GOOGLE_OAUTH_REDIRECT_URI` (configure together; redirect must end at `/api/v1/auth/google/callback`)
   - Never set `SEED_ENABLED=true` in production (production seeding is always refused)
3. **Build and start:** `npm ci`, `npm run build`, then `npm start` (runs `node dist/server.js`) under Node.js `>=24`.
4. **HTTPS/TLS:** terminate TLS at the hosting platform/proxy. Production cookies are `Secure`; refresh/CSRF cookies are `SameSite=Strict`, so the deployed client and API must be same-site (for example sibling subdomains) for browser cookie flows to work.
5. **Stripe webhook:** register `https://<api-domain>/api/v1/payments/stripe/webhook` and set `STRIPE_WEBHOOK_SECRET` from Stripe. Ensure the proxy does not parse or alter the raw request body before it reaches the route.
6. **Indexes (before deploying matching code):** production `autoIndex` is disabled and application startup never creates indexes. With `MONGODB_URI` set for the authorized target database, run `npm run indexes:plan`, review missing indexes/conflicts/duplicate blockers, run `npm run indexes:apply` during a reviewed window, then run `npm run indexes:verify` and confirm exit `0`. The apply step only creates missing indexes, never drops/rebuilds existing ones, and refuses to change anything on conflicts or duplicate data. Follow the full procedure, unique-index assumptions, and rollback guidance in [`INDEX_MIGRATION_RUNBOOK.md`](./INDEX_MIGRATION_RUNBOOK.md).
7. **Departments (before operator registration):** with the target `MONGODB_URI` and `DEPARTMENTS_BOOTSTRAP_ENABLED=true`, run `npm run departments:bootstrap` to review the read-only plan, then `npm run departments:bootstrap:apply` to create the six platform departments, then unset the flag. The command is idempotent and never overwrites Admin edits.
8. **Admin provisioning:** run `npm run bootstrap:admin` once against the target database with one-time env values, then remove those values. Resolve the production admin-provisioning policy before going live.
9. **Rate limiting/proxy:** the current limiter uses an in-memory store and there is no `trust proxy` configuration yet. Configure a shared store and trusted proxy settings before relying on it behind multiple replicas/proxies.
10. **Post-deploy checks:** verify `GET https://<api-domain>/api/v1/health`, CORS from the client origin, cookie attributes, and Stripe webhook signature handling.

---

## Live URLs

| Environment | API base URL | Status |
|---|---|---|
| Local development | `http://localhost:5000/api/v1` | Verified local default |
| Production / staging | `https://<api-domain>/api/v1` | **Placeholder — not deployed/verified yet** |

No production or staging URL exists in the repository. Do not treat any placeholder as a live deployment.

---

## Test Credentials

No verified test accounts or credentials are committed or pre-provisioned. The synthetic seed creates credential-free users that intentionally cannot log in. Do not use real patient data or real credentials.

| Role | Status | Safe local placeholder / creation path |
|---|---|---|
| Admin | **Not provisioned — placeholder only** | Run `npm run bootstrap:admin` once against a disposable local/test database with one-time `ADMIN_BOOTSTRAP_*` env values. Placeholder email: `admin@caresync.example`; set a unique local password locally (8–256 chars, upper/lower/symbol). Never commit the password. |
| Operator | **Not pre-seeded with credentials — placeholder only** | Configure departments first (`npm run departments:bootstrap:apply`), then register through `POST /api/v1/auth/register/operator` on a local server with synthetic details (registration requires an existing active department ObjectId). Placeholder email: `operator@caresync.example`; set a unique local password locally. |
| Patient | **Not pre-seeded with credentials — placeholder only** | Register through `POST /api/v1/auth/register/patient` on a local server with synthetic details. Placeholder email: `patient@caresync.example`; set a unique local password locally. |

All listed emails/passwords are clearly marked placeholders and are **not** created or verified accounts. Replace them with disposable local test values only when running against an authorized local/test database.

---

## Known Limitations and Deferred Work

- **Google OAuth:** the real token/userinfo provider, PKCE/state flow, callback-path validation, and safe account linking are implemented, but they require real Google credentials and a configured redirect URI; no live Google consent flow was exercised in the test suite (the provider HTTP client is mocked).
- **AI provider:** the real OpenAI-compatible provider requires `AI_API_KEY` and `AI_MODEL`; without them the assistant fails closed. No live LLM call was made in the test suite (the HTTP client is mocked). External-provider privacy approval defaults to true in the app wiring for this authorized integration and can be disabled.
- **Private document storage:** MongoDB GridFS keeps medical and verification document bytes durable inside the application database. No external object storage, customer-managed encryption, malware scanning, or approved retention policy is configured.
- **Image uploads / ImgBB:** the ImgBB adapter is implemented, but it requires a real `IMGBB_API_KEY`; without one `POST /uploads/profile-image` fails closed. Uploaded profile image URLs are public by design. No live upload was performed in the test suite (the HTTP client is mocked).
- **Clinical workflow UI:** the attendance, clinical-record, prescription, and consultation-note APIs are backend-only; no dashboard pages exist in this repository yet.
- **Email/SMS/push delivery:** notifications are in-app only; no external delivery channels.
- **Deployment hardening:** no Dockerfile/platform manifest, no shared rate-limit store, no `trust proxy` configuration, and no live deployment verification yet.
- **Database index rollout / retention:** no production or shared MongoDB was inspected, migrated, or verified in P3-T4; production index state must be confirmed with the runbook commands. Idempotency records have no retention window/cleanup yet, and payment/refund reconciliation, scheduler invocation, and remaining P3 findings are tracked separately.
- **Other deferred workflows:** email verification, password reset/change, clinic verification/admin management, real refund approval policy, legal audit retention, and final production admin-provisioning policy remain unresolved/deferred.
- **Environment audit note:** the local git-ignored `server/.env` still contains legacy keys that current source does not read (listed above). They were not deleted or printed in this documentation pass; supported configuration is exactly the table in this README and `server/.env.example`.
