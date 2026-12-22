import { randomUUID } from "node:crypto";

import {
  scheduleLockBusy,
  scheduleLockNotOwned,
} from "./schedulingErrors.js";
import type {
  ScheduleLockRecord,
  SchedulingRepository,
} from "./schedulingRepository.js";

export const SCHEDULE_LOCK_DEFAULT_LEASE_MS = 30_000;
export const SCHEDULE_LOCK_MAX_LEASE_MS = 5 * 60_000;

export interface ScheduleLockLease {
  operatorId: string;
  ownerToken: string;
  acquiredAt: Date;
  expiresAt: Date;
}

export interface ScheduleLockServiceDependencies {
  repository: Pick<
    SchedulingRepository,
    | "acquireScheduleLock"
    | "renewScheduleLock"
    | "releaseScheduleLock"
    | "findScheduleLock"
  >;
  now?: () => Date;
  defaultLeaseMs?: number;
}

function toLease(record: ScheduleLockRecord): ScheduleLockLease {
  return {
    operatorId: record.operatorId,
    ownerToken: record.ownerToken,
    acquiredAt: record.acquiredAt,
    expiresAt: record.expiresAt,
  };
}

function resolveLeaseMs(requested: number | undefined, fallback: number): number {
  const leaseMs = requested ?? fallback;
  if (
    !Number.isInteger(leaseMs) ||
    leaseMs < 1_000 ||
    leaseMs > SCHEDULE_LOCK_MAX_LEASE_MS
  ) {
    throw new RangeError(
      `ScheduleLock lease must be an integer between 1000 and ${SCHEDULE_LOCK_MAX_LEASE_MS} milliseconds.`,
    );
  }
  return leaseMs;
}

/**
 * Per-operator serialization lease used by scheduling and booking mutations.
 * It is intentionally separate from the 10-minute online-booking payment hold
 * stored on an Appointment/Slot. Ownership is proven by a random UUID token;
 * only the current unexpired owner may renew or release the lease, and an
 * expired lease may be taken over by the next caller.
 */
export class ScheduleLockService {
  private readonly repository: ScheduleLockServiceDependencies["repository"];
  private readonly now: () => Date;
  private readonly defaultLeaseMs: number;

  constructor(dependencies: ScheduleLockServiceDependencies) {
    this.repository = dependencies.repository;
    this.now = dependencies.now ?? (() => new Date());
    this.defaultLeaseMs =
      dependencies.defaultLeaseMs ?? SCHEDULE_LOCK_DEFAULT_LEASE_MS;
  }

  async acquireLease(
    operatorId: string,
    options: { leaseMs?: number } = {},
  ): Promise<ScheduleLockLease> {
    const now = this.now();
    const leaseMs = resolveLeaseMs(options.leaseMs, this.defaultLeaseMs);
    const ownerToken = randomUUID();
    const record = await this.repository.acquireScheduleLock({
      operatorId,
      ownerToken,
      now,
      expiresAt: new Date(now.getTime() + leaseMs),
    });
    if (!record) {
      throw scheduleLockBusy();
    }
    return toLease(record);
  }

  async renewLease(
    operatorId: string,
    ownerToken: string,
    options: { leaseMs?: number } = {},
  ): Promise<ScheduleLockLease> {
    const now = this.now();
    const leaseMs = resolveLeaseMs(options.leaseMs, this.defaultLeaseMs);
    const record = await this.repository.renewScheduleLock({
      operatorId,
      ownerToken,
      now,
      expiresAt: new Date(now.getTime() + leaseMs),
    });
    if (!record) {
      throw scheduleLockNotOwned();
    }
    return toLease(record);
  }

  async releaseLease(operatorId: string, ownerToken: string): Promise<void> {
    const released = await this.repository.releaseScheduleLock({
      operatorId,
      ownerToken,
      now: this.now(),
    });
    if (!released) {
      throw scheduleLockNotOwned();
    }
  }

  async getLockState(operatorId: string): Promise<ScheduleLockRecord | null> {
    return this.repository.findScheduleLock(operatorId);
  }
}
