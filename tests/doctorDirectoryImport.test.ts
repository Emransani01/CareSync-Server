import { describe, expect, it } from "vitest";
import { parseDoctorCsv } from "../src/doctorDirectoryImport/doctorDirectoryImport.js";

const header = "full_name,bmdc_registration_number,qualifications,specialties,hospital_or_clinic,division,district,city,upazila,address,contact,data_source,source_reference,bmdc_evidence_references,last_verified_date";
const row = "Doctor A,12345,MBBS|FCPS,Medicine,Clinic,dhaka,dhaka,Dhaka,Gazipur Sadar,Address,,Authorized source,https://example.org/doctor,https://bmdc.example.org/record,2026-01-02";

describe("doctor directory CSV validation", () => {
  it("parses valid rows as source-attributed candidates", () => {
    const [doctor] = parseDoctorCsv(`${header}\n${row}`);
    expect(doctor?.errors).toEqual([]);
    expect(doctor?.qualifications).toEqual(["MBBS", "FCPS"]);
    expect(doctor?.bmdcRegistrationNumber).toBe("12345");
    expect(doctor?.bmdcEvidenceReferences).toEqual(["https://bmdc.example.org/record"]);
  });

  it("marks duplicate BM&DC numbers and incomplete/unsafe fields", () => {
    const rows = parseDoctorCsv(`${header}\n${row}\n${row.replace("Doctor A", "=1+1").replace("https://example.org/doctor", "http://untrusted.test")}`);
    expect(rows[1]?.errors).toContain("Duplicate BM&DC registration number in this file.");
    expect(rows[1]?.errors).toContain("Source reference must be an HTTPS URL without embedded credentials.");
    expect(rows[1]?.errors).toContain("Spreadsheet formula-like values are not accepted.");
  });

  it("flags unknown and mismatched canonical import locations without assigning replacements", () => {
    const mismatch = row.replace(",dhaka,dhaka,", ",dhaka,khulna,");
    const [doctor] = parseDoctorCsv(`${header}\n${mismatch}`);
    expect(doctor?.division).toBe("dhaka");
    expect(doctor?.district).toBe("khulna");
    expect(doctor?.errors).toContain("District does not belong to the supplied division.");
    const unknown = parseDoctorCsv(`${header}\n${row.replace(",dhaka,dhaka,", ",unknown,not-a-district,")}`);
    expect(unknown[0]?.errors).toContain("Division must be a canonical Bangladesh division slug.");
    expect(unknown[0]?.errors).toContain("District must be a canonical Bangladesh district slug.");
  });

  it("rejects malformed quotes, invalid headers, and oversized input", () => {
    expect(() => parseDoctorCsv(`${header}\n"unfinished`)).toThrow(/unterminated/);
    expect(() => parseDoctorCsv("name,bmdc\nDoctor,1")).toThrow(/headers/);
    expect(() => parseDoctorCsv("x".repeat(1_048_577))).toThrow(/1 MiB/);
  });
});
