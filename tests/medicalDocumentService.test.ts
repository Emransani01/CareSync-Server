import { describe, expect, it } from "vitest";

import type { AppointmentRepository, AppointmentRecord } from "../src/appointments/appointmentRepository.js";
import { MockPrivateStorageProvider } from "../src/documents/mockPrivateStorageProvider.js";
import { MedicalDocumentService } from "../src/documents/medicalDocumentService.js";
import { AppError } from "../src/utils/appError.js";
import { InMemoryMedicalDocumentRepository } from "./helpers/inMemoryMedicalDocumentRepository.js";

const NOW = new Date("2026-09-01T08:00:00.000Z");
const PATIENT_ID = "64b000000000000000000001";
const OTHER_PATIENT_ID = "64b000000000000000000002";
const OPERATOR_ID = "64b000000000000000000003";
const OTHER_OPERATOR_ID = "64b000000000000000000004";
const APPOINTMENT_ID = "64b000000000000000000010";

const PDF_BYTES = Buffer.from("%PDF-1.4\nSynthetic private medical document\n%%EOF", "ascii");

function appointmentRecord(overrides: Partial<AppointmentRecord> = {}): AppointmentRecord {
  return {
    id: APPOINTMENT_ID,
    patientId: PATIENT_ID,
    operatorId: OPERATOR_ID,
    clinicId: "64b000000000000000000020",
    departmentId: "64b000000000000000000021",
    slotId: "64b000000000000000000022",
    mode: "online",
    status: "confirmed",
    attendance: "not_marked",
    startsAt: NOW,
    endsAt: new Date(NOW.getTime() + 30 * 60_000),
    consultationFeePoisha: 100_000,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function uploadInput(overrides: Record<string, unknown> = {}) {
  return {
    documentType: "lab_report",
    title: "Synthetic lab report",
    description: "Synthetic description",
    fileName: "report.pdf",
    mimeType: "application/pdf",
    contentBase64: PDF_BYTES.toString("base64"),
    ...overrides,
  };
}

function makeService(options: {
  appointments?: AppointmentRecord[];
  storage?: MockPrivateStorageProvider;
  now?: () => Date;
} = {}) {
  const repository = new InMemoryMedicalDocumentRepository();
  const storage = options.storage ?? new MockPrivateStorageProvider();
  const appointments = options.appointments ?? [appointmentRecord()];
  let currentNow = options.now ?? (() => NOW);
  const service = new MedicalDocumentService({
    repository,
    storage,
    appointments: {
      findAppointmentById: async (appointmentId: string) =>
        appointments.find((entry) => entry.id === appointmentId) ?? null,
    } as Pick<AppointmentRepository, "findAppointmentById">,
    now: () => currentNow(),
  });
  return { service, repository, storage, setNow: (next: () => Date) => { currentNow = next; } };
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

describe("MedicalDocumentService private document handling", () => {
  it("stores bytes privately, returns safe metadata without storage references, and soft-deletes", async () => {
    const { service, repository, storage } = makeService();
    const uploaded = await service.uploadDocument(PATIENT_ID, uploadInput());

    expect(uploaded).toMatchObject({
      patientId: PATIENT_ID,
      uploadedBy: PATIENT_ID,
      documentType: "lab_report",
      title: "Synthetic lab report",
      mimeType: "application/pdf",
      sizeBytes: PDF_BYTES.length,
      fileName: "report.pdf",
    });
    expect(uploaded.checksumSha256).toMatch(/^[a-f0-9]{64}$/);
    const serialized = JSON.stringify(uploaded);
    expect(serialized).not.toContain("storageKey");
    expect(serialized).not.toContain("storageProvider");
    expect(serialized).not.toContain("mock-private/");
    expect(serialized).not.toContain("http://");
    expect(serialized).not.toContain("https://");
    expect(storage.objectCount()).toBe(1);
    expect(repository.records[0]?.storageKey).toMatch(/^mock-private\//);

    const download = await service.downloadDocumentForActor(
      PATIENT_ID,
      "patient",
      uploaded.id,
    );
    expect(download.bytes.equals(PDF_BYTES)).toBe(true);
    expect(download.mimeType).toBe("application/pdf");
    expect(download.fileName).toBe("report.pdf");
    expect(repository.audits.map((entry) => entry.action)).toEqual([
      "medical_document.uploaded",
      "medical_document.downloaded",
    ]);

    const listed = await service.listMyDocuments(PATIENT_ID, {});
    expect(listed.items.map((item) => item.id)).toEqual([uploaded.id]);
    expect(listed.pagination).toMatchObject({ page: 1, limit: 10, totalItems: 1 });

    const deleted = await service.deleteMyDocument(PATIENT_ID, uploaded.id);
    expect(deleted.id).toBe(uploaded.id);
    expect((await service.listMyDocuments(PATIENT_ID, {})).items).toEqual([]);
    await expectAppError(
      service.downloadDocumentForActor(PATIENT_ID, "patient", uploaded.id),
      404,
      "RESOURCE_NOT_FOUND",
    );
    await expectAppError(
      service.deleteMyDocument(PATIENT_ID, uploaded.id),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expect(repository.audits.map((entry) => entry.action)).toEqual([
      "medical_document.uploaded",
      "medical_document.downloaded",
      "medical_document.deleted",
    ]);
  });

  it("audits only safe metadata and never file content", async () => {
    const { service, repository } = makeService();
    await service.uploadDocument(PATIENT_ID, uploadInput());
    await service.downloadDocumentForActor(OPERATOR_ID, "operator", "64b000000000000000000011").catch(() => undefined);
    const uploaded = repository.records[0]!;
    await service.downloadDocumentForActor(OPERATOR_ID, "operator", uploaded.id).catch(() => undefined);
    const linked = await service.uploadDocument(
      PATIENT_ID,
      uploadInput({ appointmentId: APPOINTMENT_ID, title: "Linked report" }),
    );
    await service.downloadDocumentForActor(OPERATOR_ID, "operator", linked.id);
    const serializedAudits = JSON.stringify(repository.audits);
    expect(serializedAudits).not.toContain(PDF_BYTES.toString("base64"));
    expect(serializedAudits).not.toContain("Synthetic private medical document");
    expect(serializedAudits).not.toContain("mock-private/");
    expect(serializedAudits).not.toContain("report.pdf");
  });

  it("enforces ownership and hides documents from unrelated patients and operators", async () => {
    const { service } = makeService();
    const linked = await service.uploadDocument(
      PATIENT_ID,
      uploadInput({ appointmentId: APPOINTMENT_ID }),
    );
    const unlinked = await service.uploadDocument(PATIENT_ID, uploadInput());

    expect((await service.getDocumentForActor(PATIENT_ID, "patient", linked.id)).id).toBe(linked.id);
    expect((await service.getDocumentForActor(OPERATOR_ID, "operator", linked.id)).id).toBe(linked.id);
    await expectAppError(
      service.getDocumentForActor(OTHER_OPERATOR_ID, "operator", linked.id),
      404,
      "RESOURCE_NOT_FOUND",
    );
    await expectAppError(
      service.getDocumentForActor(OTHER_PATIENT_ID, "patient", linked.id),
      404,
      "RESOURCE_NOT_FOUND",
    );
    await expectAppError(
      service.getDocumentForActor(OPERATOR_ID, "operator", unlinked.id),
      404,
      "RESOURCE_NOT_FOUND",
    );
    await expectAppError(
      service.deleteMyDocument(OTHER_PATIENT_ID, linked.id),
      404,
      "RESOURCE_NOT_FOUND",
    );
    await expectAppError(
      service.uploadDocument(PATIENT_ID, uploadInput({ appointmentId: "64b000000000000000000099" })),
      404,
      "RESOURCE_NOT_FOUND",
    );
  });

  it("rejects spoofed content, disallowed MIME types, malformed base64, and oversized uploads", async () => {
    const { service, repository, storage } = makeService();
    await expectAppError(
      service.uploadDocument(PATIENT_ID, uploadInput({ mimeType: "application/pdf", contentBase64: Buffer.from("\x89PNG\r\n\x1a\n").toString("base64") })),
      400,
      "VALIDATION_ERROR",
    );
    await expectAppError(
      service.uploadDocument(PATIENT_ID, uploadInput({ mimeType: "text/html" })),
      400,
      "VALIDATION_ERROR",
    );
    await expectAppError(
      service.uploadDocument(PATIENT_ID, uploadInput({ contentBase64: "not base64!" })),
      400,
      "VALIDATION_ERROR",
    );
    const oversized = Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(2 * 1024 * 1024, 0x41)]);
    await expectAppError(
      service.uploadDocument(PATIENT_ID, uploadInput({ contentBase64: oversized.toString("base64") })),
      400,
      "VALIDATION_ERROR",
    );
    await expectAppError(
      service.uploadDocument(PATIENT_ID, uploadInput({ fileName: "bad/name.pdf" })),
      400,
      "VALIDATION_ERROR",
    );
    expect(repository.records).toHaveLength(0);
    expect(storage.objectCount()).toBe(0);
  });

  it("accepts each allowlisted MIME type only with matching file signatures", async () => {
    const { service } = makeService();
    const fixtures = [
      { mimeType: "application/pdf", bytes: PDF_BYTES, fileName: "a.pdf" },
      { mimeType: "image/jpeg", bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00]), fileName: "a.jpg" },
      { mimeType: "image/png", bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), fileName: "a.png" },
      { mimeType: "image/webp", bytes: Buffer.from("RIFF\x00\x00\x00\x00WEBP", "latin1"), fileName: "a.webp" },
    ];
    for (const fixture of fixtures) {
      const uploaded = await service.uploadDocument(
        PATIENT_ID,
        uploadInput({
          mimeType: fixture.mimeType,
          fileName: fixture.fileName,
          contentBase64: fixture.bytes.toString("base64"),
        }),
      );
      expect(uploaded.mimeType).toBe(fixture.mimeType);
    }
  });

  it("fails safely when storage is unavailable and cleans up orphaned bytes on persistence failure", async () => {
    const failingStorage = new MockPrivateStorageProvider();
    failingStorage.putObject = async () => {
      throw new Error("Synthetic storage outage");
    };
    const first = makeService({ storage: failingStorage });
    await expectAppError(
      first.service.uploadDocument(PATIENT_ID, uploadInput()),
      502,
      "MEDICAL_DOCUMENT_STORAGE_UNAVAILABLE",
    );
    expect(first.repository.records).toHaveLength(0);

    const second = makeService();
    second.repository.failNextCreate = true;
    await expect(second.service.uploadDocument(PATIENT_ID, uploadInput())).rejects.toThrow(
      "Synthetic medical document persistence failure.",
    );
    expect(second.storage.objectCount()).toBe(0);
    expect(second.repository.records).toHaveLength(0);
  });

  it("paginates owned non-deleted documents and reports missing download objects safely", async () => {
    let tick = 0;
    const { service, repository, storage } = makeService({
      now: () => new Date(NOW.getTime() + tick++ * 1000),
    });
    const first = await service.uploadDocument(PATIENT_ID, uploadInput({ title: "First" }));
    await service.uploadDocument(PATIENT_ID, uploadInput({ title: "Second" }));
    await service.uploadDocument(PATIENT_ID, uploadInput({ title: "Third" }));
    await service.uploadDocument(OTHER_PATIENT_ID, uploadInput({ title: "Other" }));
    await service.deleteMyDocument(PATIENT_ID, first.id);

    const page1 = await service.listMyDocuments(PATIENT_ID, { page: "1", limit: "2" });
    expect(page1.items.map((item) => item.title)).toEqual(["Third", "Second"]);
    expect(page1.pagination).toEqual({
      page: 1,
      limit: 2,
      totalItems: 2,
      totalPages: 1,
      hasNextPage: false,
      hasPreviousPage: false,
    });
    await expectAppError(
      service.listMyDocuments(PATIENT_ID, { page: "0" }),
      400,
      "VALIDATION_ERROR",
    );

    const linked = page1.items[0]!;
    const key = repository.records.find((entry) => entry.id === linked.id)!.storageKey;
    await storage.deleteObject(key);
    await expectAppError(
      service.downloadDocumentForActor(PATIENT_ID, "patient", linked.id),
      502,
      "MEDICAL_DOCUMENT_STORAGE_UNAVAILABLE",
    );
    expect(repository.audits.filter((entry) => entry.action === "medical_document.downloaded")).toHaveLength(0);
  });
});
