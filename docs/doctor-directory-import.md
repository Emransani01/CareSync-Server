# Authorized doctor directory import and candidate review

This is a CSV workflow, not a claim that CareSync contains every doctor in Bangladesh. Do not submit names or registration numbers unless the data was obtained from an official or otherwise authorized source with permission to use it.

Use `doctor-directory-import-template.csv`. `qualifications`, `specialties`, and optional `bmdc_evidence_references` may contain multiple values separated by `|`. Keep contact blank unless verified and authorized. `data_source`, an HTTPS `source_reference`, and a `last_verified_date` (`YYYY-MM-DD`) are required. BM&DC reference URLs are supporting source references only; they do not establish BM&DC confirmation.

For `division` and `district`, use the canonical lowercase slugs from `bangladesh-locations.md` (for example, `dhaka` / `gazipur`). Either may be supplied alone; if both are supplied, district membership is checked. Unknown slugs and mismatched pairs are row errors and are not normalized or guessed. `city`, `upazila`, and address remain optional source-provided text fields; the import does not infer them.

## Candidate lifecycle and decisions

1. An admin previews a CSV. Rows with validation errors or a BM&DC number already found in an imported candidate or an operator profile are blocked.
2. Confirmation creates a candidate with `reviewStatus: pending` and `verificationStatus: pending`. Import is idempotent for the same admin and exact CSV; retries upsert by the stored import key and row. Partial/failed rows can be retried, while already imported rows are not duplicated.
3. Admins use **Imported candidate review** to inspect source-attributed fields, the original and normalized BM&DC number, general source URL, optional BM&DC evidence reference URLs, and source check date, then approve or reject with a required reason. Only the first decision from pending is accepted. The candidate stores an append-only decision entry with decision, reason, admin id, and timestamp. Import batch history is retained separately.
4. `approved` means the candidate record passed that admin candidate review only. It does **not** transition `verificationStatus` from pending, prove that the BM&DC number is genuine, approve profile provenance, or publish a public listing. Rejected candidates likewise remain candidate records and retain their source/import history.

## BM&DC and operator verification

A CSV registration number and source reference are claims, not BM&DC evidence confirmation. Candidate review can assess the supplied source metadata but cannot set the existing operator profile's BM&DC confirmation. For an authenticated operator, credential verification and BM&DC evidence confirmation still use the existing admin workflows. In particular, official BM&DC confirmation requires the existing authoritative evidence/document and attestation safeguards; a candidate decision cannot substitute for those requirements.

## Accounts and public directory

Imports never create or link a user/operator account. Account claiming/linking is unsupported: the current architecture has no secure identity-claim workflow for a candidate, and matching a name, email, phone, or BM&DC number is not sufficient proof of identity. No new account or authentication mechanism is introduced here.

Public doctor discovery is based on an authenticated operator profile and its existing credential verification, accepted/current profile provenance, and separate real-directory review rules. A candidate—whether pending, approved, or rejected—has no user account/profile and is not eligible for public directory publication. Publishing remains impossible through these candidate endpoints. A future linking design would require separate security review and must use the existing operator verification and directory approval workflows after secure identity verification.

## Audit, retry and limitations

Each import batch retains its creator, normalized per-row validation/result state, status and timestamps. Each candidate retains its import id and row number plus review history. Import history and candidate decisions are admin-only. Retries are safe for the same import; an existing candidate or operator BM&DC number is a duplicate conflict and is not merged or overwritten.

Use only authorized sources and minimum necessary fields. The workflow does not scrape sources, verify source truth, or represent complete national coverage. Contact values should be included only when independently verified and authorized. Do not upload production-sensitive datasets without prior approval.
