# CareSync Stale Hold Sweep Worker Runbook

**Applies to:** CareSync Server (`server/`)
**Task:** Phase 3 P3-T3 - Production Stale Hold Scheduler (FUNC-S-001)
**Status:** Entry point and documentation added. No worker was deployed or run against a real database.

---

## 1. Purpose

Online appointment holds reserve a slot for 10 minutes. If a patient abandons Checkout, the hold must be cancelled and the slot released. Until P3-T3 the sweep existed (`AppointmentService.expireStaleHolds`) but had no production caller.

The sweep:

- finds `pending` appointments whose `holdExpiresAt <= now` (bounded batch, oldest first),
- takes the per-operator `ScheduleLock`,
- transactionally cancels the appointment, releases the held slot, and writes an `appointment.hold_expired` audit entry,
- skips operators whose lock is busy or whose candidate changed concurrently.

## 2. Architecture decision

The sweep runs as a **separate one-shot worker/cron process**, never inside the API web server. `server/src/server.ts` does not import the worker or start any scheduler. Overlapping or repeated invocations are safe because of the existing locks, conditional updates and transactions.

## 3. Entry point and commands

| Purpose | Command |
|---|---|
| Production worker (compiled) | `node dist/scripts/runStaleHoldSweep.js` |
| Local development | `npm run stale-holds:sweep` |

The worker accepts **no arguments**; anything else exits non-zero before connecting.

## 4. Required configuration

| Variable | Required | Default | Notes |
|---|---|---|---|
| `MONGODB_URI` | Yes | none | Authorized target deployment; never printed |
| `MONGODB_DB_NAME` | No | `caresync` | Explicit database name; must match the API and every other CLI/worker |
| `STALE_HOLD_SWEEP_ENABLED` | Yes | none | Must be exactly `true`; prevents accidental ad-hoc runs |
| `STALE_HOLD_SWEEP_BATCH_SIZE` | No | `100` | 1-500 appointments per batch |
| `STALE_HOLD_SWEEP_MAX_BATCHES` | No | `10` | 1-100 batches per invocation; bounds run time |

The worker needs no Stripe, JWT, AI, or upload credentials.

## 5. Scheduling configuration

- **Recommended schedule:** every 5 minutes (`*/5 * * * *`). Holds last 10 minutes, so staleness is bounded to roughly 5-15 minutes. Every 10 minutes is the minimum acceptable cadence.
- **Provider:** the repository's deployment blueprint configures a Render web service (`server/render.yaml`). Create the worker as a **separate Render Cron Job**, not as a second process in the web service and not as an in-process timer.
- In the Render dashboard (confirm plan/schedule availability for the account):
  - Command: `node dist/scripts/runStaleHoldSweep.js`
  - Build command: `npm ci && npm run build`
  - Schedule: `*/5 * * * *`
  - Environment: `MONGODB_URI`, `STALE_HOLD_SWEEP_ENABLED=true`, optional batch settings, `NODE_ENV=production`.
- Example blueprint fragment (**template only - not added to `render.yaml`; verify against the Render Blueprint specification and account plan before applying**):
  ```yaml
  - type: cron
    name: caresync-stale-hold-sweep
    runtime: node
    region: singapore
    schedule: "*/5 * * * *"
    buildCommand: npm ci && npm run build
    startCommand: node dist/scripts/runStaleHoldSweep.js
    envVars:
      - key: NODE_ENV
        value: production
      - key: MONGODB_URI
        sync: false
      - key: STALE_HOLD_SWEEP_ENABLED
        value: "true"
  ```

## 6. Concurrency and idempotency

- Two overlapping workers may both query the same candidates.
- The per-operator `ScheduleLock` lets one proceed; the other counts the candidate as `skipped`.
- `expireHold` uses a conditional `status:"pending"` + `holdExpiresAt <= now` transaction, so even without the lock only one update can win.
- The slot release is conditional on `status:"held"` and runs in the same transaction as the cancellation and audit.
- The next run retries skipped candidates; no manual cleanup is required.
- A run bounded by `MAX_BATCHES` logs a warning; the next run continues.

## 7. Observability and failure handling

Structured log entries (no secrets or personal data):

- `Stale hold sweep started` - batch size and batch limit.
- `Stale hold sweep completed` - batches, checked, expired, skipped, duration.
- `Stale hold sweep skipped candidates` - skipped count (lock contention or per-candidate failure).
- `Stale hold sweep stopped at the configured batch limit` - backlog may remain.
- `Stale hold sweep failed` - error name and counts.

Exit code is `0` on success (including partial skips) and `1` on an unhandled failure. Configure the cron platform to alert on non-zero exits. Per-candidate errors are logged by the sweep and retried next run; a database/connection failure fails the process.

## 8. Manual verification (never against production ad hoc)

Run only against a disposable local/authorized database:

```powershell
$env:MONGODB_URI = "mongodb://127.0.0.1:27017/caresync_local_dev"
$env:STALE_HOLD_SWEEP_ENABLED = "true"
npm run stale-holds:sweep
Remove-Item Env:MONGODB_URI, Env:STALE_HOLD_SWEEP_ENABLED
```

## 9. Rollback

Disable or delete the cron job. No schema or data rollback is required: the worker only performs the same hold expiry already used by the application's lazy paths, and every action is transactional and audited.

## 10. Limitations

- The worker is one-shot; the platform must provide scheduling and retries.
- No metrics endpoint or alerting integration is added; rely on platform logs/exit codes.
- The sweep is bounded per run by design; a large backlog drains over successive runs.
- Production deployment of the cron job remains an external operator step and was not performed.
