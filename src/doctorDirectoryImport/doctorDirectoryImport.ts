import { createHash } from "node:crypto";
import mongoose, { Schema } from "mongoose";
import { COLLECTION_NAMES } from "../models/shared/collectionNames.js";
import { OperatorProfile } from "../models/OperatorProfile.model.js";
import {
  isValidNormalizedBmdcRegistrationNumber,
  normalizeBmdcRegistrationNumber,
} from "../operators/bmdcRegistration.js";
import {
  districtBelongsToDivision,
  isDistrictSlug,
  isDivisionSlug,
} from "../locations/bangladeshLocations.js";
import { AppError } from "../utils/appError.js";

const MAX_BYTES = 1_048_576;
const MAX_ROWS = 500;
const HEADERS = [
  "full_name", "bmdc_registration_number", "qualifications", "specialties",
  "hospital_or_clinic", "division", "district", "city", "upazila", "address", "contact",
  "data_source", "source_reference", "bmdc_evidence_references", "last_verified_date",
] as const;

function isSafeHttpsReference(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export interface DirectoryCsvRow {
  rowNumber: number;
  fullName: string;
  bmdcRegistrationNumber: string;
  bmdcRegistrationNumberOriginal: string;
  qualifications: string[];
  specialties: string[];
  hospitalOrClinic: string;
  division: string;
  district: string;
  city: string;
  upazila: string;
  address: string;
  contact?: string;
  dataSource: string;
  sourceReference: string;
  bmdcEvidenceReferences: string[];
  lastVerifiedDate: string;
  errors: string[];
}

// A deliberately small RFC-4180-compatible parser. Quoted fields and doubled
// quotes are supported; malformed quoting and inconsistent columns are rejected.
export function parseDoctorCsv(csv: string): DirectoryCsvRow[] {
  if (Buffer.byteLength(csv, "utf8") > MAX_BYTES) {
    throw new AppError(413, "CSV_TOO_LARGE", "CSV must be 1 MiB or smaller.");
  }
  if (csv.includes("\0")) throw new AppError(400, "CSV_MALFORMED", "CSV contains invalid bytes.");
  const records: string[][] = [];
  let row: string[] = [], field = "", quoted = false;
  for (let i = 0; i < csv.length; i += 1) {
    const char = csv[i]!;
    if (quoted) {
      if (char === '"' && csv[i + 1] === '"') { field += '"'; i += 1; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && field.length === 0) quoted = true;
    else if (char === ",") { row.push(field); field = ""; }
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && csv[i + 1] === "\n") i += 1;
      row.push(field); field = "";
      if (row.some((cell) => cell.length > 0)) records.push(row);
      row = [];
    } else field += char;
  }
  if (quoted) throw new AppError(400, "CSV_MALFORMED", "CSV has an unterminated quoted field.");
  row.push(field);
  if (row.some((cell) => cell.length > 0)) records.push(row);
  if (!records.length || records.length > MAX_ROWS + 1) {
    throw new AppError(400, "CSV_ROW_COUNT", `CSV must contain a header and at most ${MAX_ROWS} records.`);
  }
  const header = records.shift()!.map((cell, index) =>
    (index === 0 ? cell.replace(/^\uFEFF/, "") : cell).trim().toLowerCase(),
  );
  if (header.length !== HEADERS.length || HEADERS.some((name, i) => header[i] !== name)) {
    throw new AppError(400, "CSV_HEADERS", `CSV headers must be: ${HEADERS.join(",")}`);
  }
  const seen = new Set<string>();
  return records.map((cells, index) => {
    const errors: string[] = [];
    if (cells.length !== HEADERS.length) errors.push("Column count does not match header.");
    const values = HEADERS.map((_, i) => (cells[i] ?? "").trim());
    const [fullName, rawNumber, rawQualifications, rawSpecialties, hospitalOrClinic, division, district, city, upazila, address, contact, dataSource, sourceReference, rawEvidenceReferences, lastVerifiedDate] = values;
    const number = normalizeBmdcRegistrationNumber(rawNumber!);
    if (!fullName || fullName!.length > 160) errors.push("Full name is required (maximum 160 characters).");
    if (!number || number.length > 64) errors.push("BM&DC registration number is required (maximum 64 characters).");
    else if (!isValidNormalizedBmdcRegistrationNumber(number)) errors.push("BM&DC registration number contains unsupported characters.");
    if (!dataSource || !sourceReference) errors.push("Data source and source reference are required.");
    if (division && !isDivisionSlug(division)) errors.push("Division must be a canonical Bangladesh division slug.");
    if (district && !isDistrictSlug(district)) errors.push("District must be a canonical Bangladesh district slug.");
    if (division && district && isDivisionSlug(division) && isDistrictSlug(district) && !districtBelongsToDivision(district, division)) {
      errors.push("District does not belong to the supplied division.");
    }
    if (sourceReference && !isSafeHttpsReference(sourceReference)) errors.push("Source reference must be an HTTPS URL without embedded credentials.");
    const bmdcEvidenceReferences = rawEvidenceReferences!.split("|").map((value) => value.trim()).filter(Boolean);
    if (bmdcEvidenceReferences.some((value) => !isSafeHttpsReference(value))) errors.push("Each BM&DC evidence reference must be an HTTPS URL without embedded credentials.");
    if (!isCalendarDate(lastVerifiedDate!)) errors.push("Last verified date must be a valid YYYY-MM-DD calendar date.");
    if (cells.length === HEADERS.length && values.some((value) => /^[\s]*[=+\-@\t\r]/.test(value))) errors.push("Spreadsheet formula-like values are not accepted.");
    if (number && seen.has(number)) errors.push("Duplicate BM&DC registration number in this file.");
    seen.add(number);
    return {
      rowNumber: index + 2, fullName: fullName!, bmdcRegistrationNumber: number,
      bmdcRegistrationNumberOriginal: rawNumber!,
      qualifications: rawQualifications!.split("|").map((x) => x.trim()).filter(Boolean),
      specialties: rawSpecialties!.split("|").map((x) => x.trim()).filter(Boolean),
      hospitalOrClinic: hospitalOrClinic!, division: division!, district: district!,
      city: city!, upazila: upazila!, address: address!,
      ...(contact ? { contact } : {}), dataSource: dataSource!, sourceReference: sourceReference!,
      bmdcEvidenceReferences,
      lastVerifiedDate: lastVerifiedDate!, errors,
    };
  });
}

const importSchema = new Schema({
  key: { type: String, required: true, unique: true },
  createdBy: { type: Schema.Types.ObjectId, required: true, ref: "User" },
  status: { type: String, enum: ["preview", "completed", "partial", "failed"], required: true },
  rows: [{
    rowNumber: Number, fullName: String, bmdcRegistrationNumber: String,
    bmdcRegistrationNumberOriginal: String,
    qualifications: [String], specialties: [String], hospitalOrClinic: String,
    division: String, district: String, city: String, upazila: String, address: String, contact: String,
    dataSource: String, sourceReference: String, lastVerifiedDate: String,
    bmdcEvidenceReferences: [String],
    validationErrors: [String], result: String,
  }],
  createdAt: { type: Date, default: Date.now },
  completedAt: Date,
}, {
  collection: COLLECTION_NAMES.doctorDirectoryImports,
  versionKey: false,
  suppressReservedKeysWarning: true,
});
export const DoctorDirectoryImport =
  mongoose.models.DoctorDirectoryImport ??
  mongoose.model("DoctorDirectoryImport", importSchema);
const ImportBatch = DoctorDirectoryImport;

const candidateSchema = new Schema({
  sourceKey: { type: String, required: true, unique: true },
  importId: { type: Schema.Types.ObjectId, required: true },
  rowNumber: { type: Number, required: true },
  fullName: { type: String, required: true },
  bmdcRegistrationNumber: { type: String, required: true },
  bmdcRegistrationNumberOriginal: { type: String, required: true },
  qualifications: [String], specialties: [String], hospitalOrClinic: String,
  division: String, district: String, city: String, upazila: String, address: String, contact: String,
  dataSource: { type: String, required: true }, sourceReference: { type: String, required: true },
  bmdcEvidenceReferences: { type: [String], default: [] },
  lastVerifiedDate: { type: Date, required: true },
  verificationStatus: { type: String, enum: ["pending", "verified", "rejected"], default: "pending", required: true },
  reviewStatus: { type: String, enum: ["pending", "approved", "rejected"], default: "pending", required: true },
  reviewHistory: [{
    decision: { type: String, enum: ["approved", "rejected"], required: true },
    reason: { type: String, required: true, maxlength: 500 },
    decidedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    decidedAt: { type: Date, required: true },
  }],
  createdAt: { type: Date, default: Date.now },
}, { collection: COLLECTION_NAMES.doctorDirectoryCandidates, versionKey: false });
export const DoctorDirectoryCandidate =
  mongoose.models.DoctorDirectoryCandidate ??
  mongoose.model("DoctorDirectoryCandidate", candidateSchema);
const Candidate = DoctorDirectoryCandidate;
Candidate.schema.index({ bmdcRegistrationNumber: 1 }, { unique: true, name: "uniq_directory_candidate_bmdc" });

export class DoctorDirectoryImportService {
  async preview(csv: string, actorId: string) {
    const rows = parseDoctorCsv(csv);
    const numbers = rows.map((r) => r.bmdcRegistrationNumber).filter(Boolean);
    const [existingCandidates, existingProfiles] = await Promise.all([
      Candidate.find({ bmdcRegistrationNumber: { $in: numbers } } as never).select("bmdcRegistrationNumber").lean(),
      OperatorProfile.find({ bmdcRegistrationNumber: { $in: numbers } } as never).select("bmdcRegistrationNumber").lean(),
    ]);
    const existingNumbers = new Set([
      ...existingCandidates.map((r) => r.bmdcRegistrationNumber),
      ...existingProfiles.map((r) => r.bmdcRegistrationNumber),
    ]);
    for (const row of rows) if (existingNumbers.has(row.bmdcRegistrationNumber)) row.errors.push("BM&DC registration number already exists in the imported directory.");
    const key = createHash("sha256").update(`${actorId}\0${csv}`).digest("hex");
    const prior = await ImportBatch.findOne({ key } as never).lean();
    if (prior) return {
      importId: String(prior._id),
      rows: prior.rows.map((row: Record<string, unknown>) => ({
        ...row, errors: row.validationErrors ?? [],
      })),
      idempotent: true,
    };
    const batch = await ImportBatch.create({
      key, createdBy: actorId, status: "preview",
      rows: rows.map((row) => ({ ...row, validationErrors: row.errors })),
    });
    if (!batch) throw new AppError(500, "IMPORT_CREATE_FAILED", "Could not save the import preview.");
    return { importId: String(batch._id), rows, idempotent: false };
  }

  async confirm(importId: string, actorId: string) {
    const batch = await ImportBatch.findOne({ _id: importId, createdBy: actorId } as never);
    if (!batch) throw new AppError(404, "IMPORT_NOT_FOUND", "Import preview was not found.");
    if (batch.status === "completed") return this.result(batch);
    let imported = 0, failed = 0;
    for (const row of batch.rows) {
      if ((row.validationErrors?.length ?? 0) > 0) { row.result = "invalid"; continue; }
      if (row.result === "imported") { imported += 1; continue; }
      try {
        await Candidate.updateOne(
          { sourceKey: `${batch.key}:${row.rowNumber}` },
          { $setOnInsert: {
            sourceKey: `${batch.key}:${row.rowNumber}`, importId: batch._id, rowNumber: row.rowNumber,
            fullName: row.fullName, bmdcRegistrationNumber: row.bmdcRegistrationNumber,
            bmdcRegistrationNumberOriginal: row.bmdcRegistrationNumberOriginal,
            qualifications: row.qualifications, specialties: row.specialties,
            hospitalOrClinic: row.hospitalOrClinic, division: row.division, district: row.district,
            city: row.city, upazila: row.upazila,
            address: row.address, contact: row.contact, dataSource: row.dataSource,
            sourceReference: row.sourceReference, lastVerifiedDate: new Date(`${row.lastVerifiedDate}T00:00:00Z`),
            bmdcEvidenceReferences: row.bmdcEvidenceReferences,
            verificationStatus: "pending",
          } }, { upsert: true },
        );
        row.result = "imported"; imported += 1;
      } catch {
        row.result = "failed"; failed += 1;
      }
    }
    batch.status = failed ? (imported ? "partial" : "failed") : "completed";
    batch.completedAt = new Date();
    await batch.save();
    return { ...this.result(batch), imported, failed };
  }

  async history(actorId: string) {
    return ImportBatch.find({ createdBy: actorId } as never).sort({ createdAt: -1 }).limit(50).lean();
  }

  async listCandidates(reviewStatus: "pending" | "approved" | "rejected" = "pending") {
    return Candidate.find({ reviewStatus } as never).sort({ createdAt: 1 }).limit(500).lean();
  }

  async getCandidate(candidateId: string) {
    if (!/^[a-f\d]{24}$/i.test(candidateId)) {
      throw new AppError(400, "CANDIDATE_ID_INVALID", "Candidate id is invalid.");
    }
    const candidate = await Candidate.findOne({ _id: candidateId } as never);
    if (!candidate) throw new AppError(404, "CANDIDATE_NOT_FOUND", "Candidate was not found.");
    return candidate;
  }

  async decideCandidate(
    candidateId: string,
    actorId: string,
    decision: "approved" | "rejected",
    reason: string,
  ) {
    const candidate = await this.getCandidate(candidateId);
    const decidedAt = new Date();
    const updated = await Candidate.findOneAndUpdate(
      { _id: candidate._id, reviewStatus: "pending" } as never,
      {
        $set: { reviewStatus: decision },
        $push: { reviewHistory: { decision, reason, decidedBy: actorId, decidedAt } },
      },
      { returnDocument: "after", runValidators: true } as never,
    );
    if (!updated) {
      throw new AppError(409, "CANDIDATE_ALREADY_REVIEWED", "This candidate already has a review decision.");
    }
    return updated;
  }

  private result(batch: { _id: unknown; status: string; rows: Array<{ result?: string }> }) {
    return { importId: String(batch._id), status: batch.status, rows: batch.rows };
  }
}
