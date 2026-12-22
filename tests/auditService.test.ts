import { describe, expect, it } from "vitest";

import {
  appendAuditEvent,
  AuditLogService,
} from "../src/audit/auditService.js";
import {
  AUDIT_REDACTED_PLACEHOLDER,
  buildAuditSummary,
  hashRequestPayload,
  redactAuditText,
  sanitizeAuditMetadata,
} from "../src/audit/auditRedaction.js";
import { AppError } from "../src/utils/appError.js";
import { InMemoryAuditLogRepository } from "./helpers/inMemoryAuditLogRepository.js";

const BASE = new Date("2026-09-03T10:00:00.000Z");
const ADMIN_ID = "64d000000000000000000001";
const PATIENT_ID = "64d000000000000000000002";
const ENTITY_A = "64d000000000000000000010";
const ENTITY_B = "64d000000000000000000011";

function makeClock() {
  let tick = 0;
  return () => new Date(BASE.getTime() + tick++ * 1000);
}

async function expectAppError(
  promise: Promise<unknown>,
  statusCode: number,
  code: string,
): Promise<void> {
  const error = await promise.catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(AppError);
  expect((error as AppError).statusCode).toBe(statusCode);
  expect((error as AppError).code).toBe(code);
}

describe("audit redaction helpers", () => {
  it("redacts credentials, tokens, storage keys, and document content from text, metadata, and summaries", () => {
    const sensitive = [
      "password=SuperSecret1!",
      "access_token=abc123",
      "refresh_token=def456",
      "token=plain-token",
      "api_key=key-123",
      "client_secret=top-secret",
      "storageKey=private/object/key",
      "content=patient medical details",
      "body=raw payload",
      "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature",
      "a".repeat(64),
    ];
    for (const sample of sensitive) {
      const redacted = redactAuditText(`before ${sample} after`);
      expect(redacted).toContain(AUDIT_REDACTED_PLACEHOLDER);
      expect(redacted).not.toContain("SuperSecret1!");
      expect(redacted).not.toContain("abc123");
      expect(redacted).not.toContain("plain-token");
      expect(redacted).not.toContain("private/object/key");
      expect(redacted).not.toContain("patient medical details");
      expect(redacted).not.toContain("a".repeat(64));
    }
    const safe = redactAuditText("Appointment confirmed; consultation fee recorded");
    expect(safe).toBe("Appointment confirmed; consultation fee recorded");

    const metadata = sanitizeAuditMetadata({
      action: "appointment.status_changed",
      password: "SuperSecret1!",
      accessToken: "abc123",
      apiKey: "key-123",
      storageKey: "private/key",
      content: "medical details",
      nested: { not: "scalar" },
      count: 2,
      safe: "token=hidden",
      missing: undefined,
    });
    expect(metadata).toEqual({
      action: "appointment.status_changed",
      password: AUDIT_REDACTED_PLACEHOLDER,
      accessToken: AUDIT_REDACTED_PLACEHOLDER,
      apiKey: AUDIT_REDACTED_PLACEHOLDER,
      storageKey: AUDIT_REDACTED_PLACEHOLDER,
      content: AUDIT_REDACTED_PLACEHOLDER,
      count: 2,
      safe: expect.stringContaining(AUDIT_REDACTED_PLACEHOLDER),
    });

    const summary = buildAuditSummary("Synthetic event", {
      safe: "visible",
      password: "Secret1!",
      content: "sensitive notes",
    });
    expect(summary).toContain("safe=visible");
    expect(summary).not.toContain("Secret1!");
    expect(summary).not.toContain("sensitive notes");
    expect(summary.length).toBeLessThanOrEqual(1900);
    expect(buildAuditSummary("x".repeat(3000)).length).toBe(1900);
    expect(hashRequestPayload({ a: 1 })).toMatch(/^[a-f0-9]{64}$/);
    expect(hashRequestPayload({ a: 1 })).not.toBe(hashRequestPayload({ a: 2 }));
  });
});

describe("append-only AuditLogService", () => {
  it("appends sanitized events, redacts raw secrets defensively, and exposes no mutation operations", async () => {
    const repository = new InMemoryAuditLogRepository(makeClock());
    const service = new AuditLogService({ repository });
    const created = await appendAuditEvent(repository, {
      actorType: "user",
      actorId: ADMIN_ID,
      actorRole: "admin",
      action: "account.suspended",
      entityType: "User",
      entityId: ENTITY_A,
      redactedSummary:
        "Account suspended; password=SuperSecret1!; token=plain-token; content=private note",
    });
    expect(created.summary).not.toContain("SuperSecret1!");
    expect(created.summary).not.toContain("plain-token");
    expect(created.summary).not.toContain("private note");
    expect(created.summary).toContain(AUDIT_REDACTED_PLACEHOLDER);
    expect(created).toMatchObject({
      actorType: "user",
      actorId: ADMIN_ID,
      actorRole: "admin",
      action: "account.suspended",
      entityType: "User",
      entityId: ENTITY_A,
    });

    for (const method of [
      "updateAuditLog",
      "deleteAuditLog",
      "removeAuditLog",
      "replaceAuditLog",
    ]) {
      expect((service as unknown as Record<string, unknown>)[method]).toBeUndefined();
    }
    for (const method of ["append", "findById", "list"]) {
      expect(
        typeof (repository as unknown as Record<string, unknown>)[method],
      ).toBe("function");
    }
    for (const method of ["update", "delete", "remove", "replace"]) {
      expect(
        (repository as unknown as Record<string, unknown>)[method],
      ).toBeUndefined();
    }
    const second = await service.appendCorrection(
      { actorId: ADMIN_ID, actorRole: "admin" },
      created.id,
      { reason: "Corrected summary; access_token=abc123; content=secret" },
    );
    expect(second.action).toBe("audit.correction_recorded");
    expect(second.entityType).toBe("AuditLog");
    expect(second.entityId).toBe(created.id);
    expect(second.summary).not.toContain("abc123");
    expect(second.summary).not.toContain("content=secret");
    expect(second.id).not.toBe(created.id);
    const original = await service.getAuditLog(created.id);
    expect(original).toEqual(created);
    expect(await repository.findById(created.id)).toMatchObject({
      redactedSummary: created.summary,
    });
  });

  it("filters, orders, and paginates audit logs with validated query inputs", async () => {
    let tick = 0;
    const repository = new InMemoryAuditLogRepository(
      () => new Date(BASE.getTime() + tick++ * 1000),
    );
    const service = new AuditLogService({ repository });
    await appendAuditEvent(repository, {
      actorType: "user",
      actorId: ADMIN_ID,
      actorRole: "admin",
      action: "account.suspended",
      entityType: "User",
      entityId: ENTITY_A,
      redactedSummary: "First",
    });
    await appendAuditEvent(repository, {
      actorType: "user",
      actorId: ADMIN_ID,
      actorRole: "admin",
      action: "account.reactivated",
      entityType: "User",
      entityId: ENTITY_A,
      redactedSummary: "Second",
    });
    await appendAuditEvent(repository, {
      actorType: "user",
      actorId: PATIENT_ID,
      actorRole: "patient",
      action: "account.suspended",
      entityType: "User",
      entityId: ENTITY_B,
      redactedSummary: "Third",
    });

    const all = await service.listAuditLogs({ page: "1", limit: "2" });
    expect(all.items).toHaveLength(2);
    expect(all.items[0]?.summary).toBe("Third");
    expect(all.pagination).toEqual({
      page: 1,
      limit: 2,
      totalItems: 3,
      totalPages: 2,
      hasNextPage: true,
      hasPreviousPage: false,
    });
    const filtered = await service.listAuditLogs({
      action: "account.suspended",
      actorId: ADMIN_ID,
      entityId: ENTITY_A.toUpperCase(),
      page: "1",
      limit: "10",
    });
    expect(filtered.items).toHaveLength(1);
    expect(filtered.items[0]).toMatchObject({
      summary: "First",
      entityType: "User",
      entityId: ENTITY_A,
    });
    const byType = await service.listAuditLogs({
      entityType: "User",
      page: "2",
      limit: "2",
    });
    expect(byType.items.map((item) => item.summary)).toEqual(["First"]);
    expect(byType.pagination.hasPreviousPage).toBe(true);

    await expectAppError(
      service.listAuditLogs({ page: "0" }),
      400,
      "VALIDATION_ERROR",
    );
    await expectAppError(
      service.listAuditLogs({ entityId: "bad-id" }),
      400,
      "VALIDATION_ERROR",
    );
    await expectAppError(
      service.listAuditLogs({ unexpected: "field" }),
      400,
      "VALIDATION_ERROR",
    );
    await expectAppError(
      service.getAuditLog("64d000000000000000000099"),
      404,
      "RESOURCE_NOT_FOUND",
    );
    await expectAppError(
      service.getAuditLog("not-an-id"),
      400,
      "VALIDATION_ERROR",
    );
    await expectAppError(
      service.appendCorrection(
        { actorId: ADMIN_ID, actorRole: "admin" },
        "64d000000000000000000099",
        { reason: "Missing target" },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );
    await expectAppError(
      service.appendCorrection(
        { actorId: ADMIN_ID, actorRole: "admin" },
        all.items[0]!.id,
        { reason: "   " },
      ),
      400,
      "VALIDATION_ERROR",
    );
    await expectAppError(
      service.appendCorrection(
        { actorId: ADMIN_ID, actorRole: "admin" },
        all.items[0]!.id,
        { reason: "Valid", extra: true },
      ),
      400,
      "VALIDATION_ERROR",
    );
    expect(repository.records).toHaveLength(3);
  });
});
