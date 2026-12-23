# CareSync BM&DC Evidence Review Runbook

## Purpose and limits

This runbook describes CareSync's manual, evidence-based review workflow for a doctor's submitted BM&DC registration number. CareSync is **not** the Bangladesh Medical & Dental Council (BM&DC), does not issue registrations, and does not provide an official BM&DC verification result. A CareSync confirmation records that an authorized CareSync reviewer inspected authoritative BM&DC evidence; it must never be represented as a status issued or guaranteed by BM&DC.

There is no automated BM&DC portal access, scraping, browser automation, or background verification. Reviewers must not use scripts or external automation to query BM&DC. If authoritative evidence cannot be obtained and inspected, do not record official confirmation.

## Status meanings

- **Not submitted** — no registration number was submitted.
- **Pending** — a doctor submitted or corrected a number; no BM&DC evidence decision has been recorded for that submission.
- **Internally reviewed** — CareSync recorded an internal document review. This is not official BM&DC confirmation and must not be presented as such.
- **Authoritative evidence confirmed** (`officially_confirmed`) — an authorized CareSync admin recorded a human review of authoritative BM&DC evidence. This still is not an official BM&DC-issued verification status.
- **Rejected** — the selected BM&DC evidence was rejected with a reason. The reason is available only in authorized private/admin views.

A registration number by itself, a doctor's assertion, a generic medical license, or an operator-uploaded scan without authoritative provenance never establishes authoritative BM&DC confirmation.

## Manual operating procedure

1. **Doctor submission**
   - The doctor signs in to their own operator account and submits or corrects their BM&DC registration number in the operator application status panel.
   - CareSync normalizes the number for duplicate-claim checks, preserves the submitted form for the authorized private review, and sets the status to pending. This action does not verify the number.
   - Do not ask for or collect unrelated identity data such as national ID, date of birth, passwords, or one-time codes.

2. **Private document handling**
   - The doctor can submit evidence using the existing private verification-document upload flow. Documents are available only in authorized operator/admin views; never copy them into public profiles, tickets, logs, or this runbook.
   - Treat all submitted files as untrusted until manually inspected. Confirm the document is legible, relevant to the submitted registration, and appears to be issued by BM&DC or a manually obtained official BM&DC portal record.
   - Do not download, store, or retain evidence outside the authorized CareSync document workflow. Do not include registration numbers, file contents, storage keys, or personal data in audit notes.

3. **CareSync account verification**
   - Complete the separate CareSync operator credential review first. Official BM&DC evidence confirmation is available only after the CareSync operator profile has been verified.
   - CareSync verification and BM&DC evidence review are distinct decisions. Approval for CareSync access is not BM&DC confirmation.

4. **Admin evidence review**
   - An authorized admin opens the operator's private admin review page, selects the specific private documents inspected, and records the evidence source and evidence type.
   - Use **Record internal review** only when recording a CareSync review that does not meet the authoritative evidence requirements. It must remain distinct from official confirmation.
   - To record authoritative evidence confirmation, select at least one BM&DC registration certificate, BM&DC verification letter, or BM&DC official portal record; select a matching authoritative source and evidence type; inspect the evidence; and explicitly attest to that inspection.
   - Reject evidence only with a concise, factual reason. Do not include sensitive numbers or unnecessary personal details in the reason.
   - If the source, identity/registration match, authenticity, legibility, or current validity is uncertain, do not confirm. Keep the case pending or reject it with a suitable reason and request an appropriate resubmission through the normal workflow.

5. **Correction, rejection, and revocation**
   - A doctor correcting their number returns BM&DC status to pending and clears the current confirmation metadata. Prior review history remains available to authorized reviewers for audit purposes.
   - If previously accepted evidence is later found invalid or withdrawn, an admin records a rejection with a reason. The public confirmation indicator is then removed; do not delete the audit history.
   - Do not manually edit the database to change a status or erase review history.

6. **Public communication**
   - Public discovery may show only that CareSync-reviewed authoritative evidence was recorded, and only while the operator profile itself is verified and the confirmation is current.
   - Public responses must not expose the registration number, original submission, evidence file or storage identifier, evidence source/type details, reviewer identity, review history, or private reason.
   - Use wording such as “BM&DC evidence reviewed by CareSync; this is not an official BM&DC verification.” Do not use an unqualified “BM&DC verified” claim or imply that BM&DC endorsed CareSync.

## Application endpoints (for maintainers)

These are application routes, not instructions to bypass the UI's role checks:

- Doctor self-submission: `PUT /api/v1/operators/me/bmdc/registration`.
- Existing private document flow: operator-scoped verification-document routes under `/api/v1/operators/me/verification-documents`.
- Admin decision: `PATCH /api/v1/admin/operators/:operatorId/bmdc/confirmation`.
- Public confirmation DTO: `GET /api/v1/operators/:id/bmdc-confirmation`; it returns only `officially_confirmed` or `not_officially_confirmed`.
- Public discovery list/detail DTOs expose only a true evidence-confirmed flag when the server's authoritative conditions are satisfied; they omit private registration and reviewer data.

The server enforces strict request schemas, role boundaries, valid status transitions, document ownership/activity, evidence-source/type requirements, and explicit reviewer attestation. UI checks are supplemental; server validation is authoritative.

## Operational safety

- Never scrape, automate, or repeatedly query the BM&DC portal. Obtain evidence only through a permitted human process and follow applicable privacy and retention requirements.
- Never fabricate, infer, or alter registration numbers, documents, issuer identity, or review evidence.
- Never publish private documents or metadata. Do not paste sensitive data into issue reports, test fixtures, screenshots, telemetry, or logs.
- Do not use production credentials or perform production database writes as part of this procedure.
- This runbook does not authorize migrations, index creation, seed execution, deployment, or direct database changes.

## Maintainer verification

Run tests from the relevant package directory using its existing scripts:

- Server focused workflow and validation coverage (from `server/`): `npm test -- tests/bmdcRegistration.test.ts tests/bmdcVerificationHttp.test.ts` (or `npm test` for the full Server suite).
- Client focused UI coverage (from `client/`): `npm test -- tests/bmdc-public-badges.test.tsx tests/admin-operators.test.tsx tests/admin-operator-detail.test.tsx tests/operator-application-status.test.tsx` (or `npm test` for the full Client suite).
- Run package typecheck, lint, and build before release. Do not treat a green UI test as proof that any real doctor's registration is authentic.
