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

There are two supported callers for the same bounded sweep, and they may safely coexist:

1. **Optional in-process scheduler (recommended for the single Render web service).**
   `server/src/server.ts` validates scheduler settings at startup, and when
   `STALE_HOLD_SCHEDULER_ENABLED=true` starts one in-process scheduler after
   MongoDB connects and the HTTP server listens. It is disabled by default so
   tests, scripts, and local development never start background timers
   accidentally.
   - Non-overlapping ticks inside the process: a run is skipped/deferred if the
     previous run is still active, and timers are rescheduled only after a run
     completes.
   - A distributed lease document in the `scheduler_leases` collection (keyed
     by `_id`, acquired/renewed/released with owner checks) prevents two
     instances from running the scheduler concurrently if the service is ever
     scaled beyond one instance. Expired leases can be taken over atomically.
   - The lease is renewed while a run is active. Failures are logged and
     isolated; the scheduler keeps ticking. `stop()` clears timers and waits
     for any active run during graceful shutdown before the HTTP server closes
     and MongoDB disconnects.
   - The existing per-operator `ScheduleLock`, conditional updates, and
     transactions remain the source of truth; the lease only reduces duplicate
     work and is not relied on for correctness.
2. **One-shot manual/cron worker.** Still available for environments that
   prefer external scheduling or one-off operations. Overlapping or repeated
   invocations (with each other or with the in-process scheduler) are safe
   because of the existing locks, conditional updates, and transactions.

## 3. Entry points and commands

| Purpose | Command |
|---|---|
| In-process scheduler | Set `STALE_HOLD_SCHEDULER_ENABLED=true` on the API web service env |
| Production one-shot worker (compiled) | `node dist/scripts/runStaleHoldSweep.js` |
| Local one-shot sweep | `npm run stale-holds:sweep` |

The one-shot worker accepts **no arguments**; anything else exits non-zero before connecting.

## 4. Required configuration

| Variable | Required | Default | Notes |
|---|---|---|---|
| `MONGODB_URI` | Yes (server) | none | Authorized target deployment; never printed |
| `MONGODB_DB_NAME` | No | `caresync` | Explicit database name; must match the API and every other CLI/worker |
| `STALE_HOLD_SCHEDULER_ENABLED` | No | `false` | Must be `true` or `false`. Enables the in-process scheduler on the API server |
| `STALE_HOLD_SCHEDULER_INTERVAL_MS` | No | `300000` | 30000-3600000 ms; tick/run interval for the in-process scheduler |
| `STALE_HOLD_SCHEDULER_LEASE_TTL_MS` | No | `120000` | 30000-3600000 ms; lease TTL, renewed while a run is active. Keep comfortably above one sweep duration |
| `STALE_HOLD_SWEEP_ENABLED` | Yes for one-shot worker | none | Must be exactly `true`; prevents accidental ad-hoc CLI runs. The API server does not read this variable |
| `STALE_HOLD_SWEEP_BATCH_SIZE` | No | `100` | 1-500 appointments per batch; shared by scheduler and worker |
| `STALE_HOLD_SWEEP_MAX_BATCHES` | No | `10` | 1-100 batches per invocation/run; bounds run time for both |

The API server validates scheduler settings before connecting or listening; invalid values fail startup with a safe error that does not echo values. The worker needs no Stripe, JWT, AI, or upload credentials.

## 5. Scheduling configuration

- **Recommended:** enable the in-process scheduler on the single Render web
  service with `STALE_HOLD_SCHEDULER_ENABLED=true` and the default 5-minute
  interval (`STALE_HOLD_SCHEDULER_INTERVAL_MS=300000`). Holds last 10 minutes,
  so staleness is bounded to roughly 5-15 minutes. Every 10 minutes is the
  minimum acceptable cadence.
- **Alternative:** keep the API scheduler disabled and create a separate Render
  Cron Job running the one-shot worker every 5 minutes (`*/5 * * * *`) with
  `MONGODB_URI`, `STALE_HOLD_SWEEP_ENABLED=true`, optional batch settings, and
  `NODE_ENV=production`.
- Do **not** run the scheduler and assume leases remove the need for the
  existing locks: keep the locks/transactions intact. If both a scheduler and a
  cron job are enabled, they cooperate via leases, locks, and transactions, but
  one primary mechanism is sufficient.
- Example Render cron fragment (**template only - not added to `render.yaml`; verify against the Render Blueprint specification and account plan before applying**):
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

Set `STALE_HOLD_SCHEDULER_ENABLED=false` (or remove it) and redeploy/restart the API service to disable the in-process scheduler; disable or delete any cron job as well. No schema or data rollback is required: both callers perform the same hold expiry already used by the application's lazy paths, and every action is transactional and audited. The `scheduler_leases` collection can be left in place; stale leases are taken over after their TTL.

## 10. Limitations

- The in-process scheduler assumes a single web service; the lease prevents duplicate scheduler runs if scaled, but the default rate limiter is still single-instance/in-memory (see `server/README.md`).
- The one-shot worker is still available but must be scheduled externally if used.
- No metrics endpoint or alerting integration is added; rely on platform logs/exit codes.
- The sweep is bounded per run by design; a large backlog drains over successive runs.
- No scheduler or cron job was run against a real/production database as part of implementation or testing; enabling it remains an explicit operator step.
