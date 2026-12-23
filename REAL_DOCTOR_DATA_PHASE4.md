# Phase 4 — Real Bangladesh Doctor Data: Sources, Standard, and Safe Staging

**Status:** Source assessment and local-only validation workflow. No real doctor data has been collected or imported. This document and validator were prepared on 2026-12-23. Source availability and permissions must be rechecked before any future use.

## 1. Existing project state and constraints

### Current records and workflow

- `User` stores account identity fields such as name, email, phone, and bio. It does not distinguish real, demo, or imported users and has no provenance fields.
- `OperatorProfile` belongs to a `User`; it stores one department, qualifications, experience, multiple clinic IDs, CareSync verification state, and private BM&DC registration/review state. BM&DC confirmation already requires a separate admin evidence decision. A registration number alone does not confirm it.
- `Clinic` stores a name, address, free-text city, required GeoJSON point, departments, verification state, and optional structured division/district. The model requires division and district together and checks that the district belongs to the division. It does not store field-level source provenance.
- `Department` is the platform's controlled department/specialty catalog. Admins can manage it; the server also has an insert-only, read-only-plan-first bootstrap. A doctor profile currently has only one department field and no distinct multi-specialty field.
- Admins have separate workflows for clinic creation/review, department management, operator credential review, and BM&DC evidence review. Public discovery exposes only verified operators and verified clinic associations; it does not expose BM&DC registration numbers or reviewer metadata.
- Existing seed data is explicitly synthetic, has `.example` email addresses and `SYNTHETIC-LIC-` identifiers, and is guarded against production execution. Homepage sample doctors are also explicitly labelled illustrative/demo. **Keep these records and labels unchanged.** No real data is being added to seeds or fixtures.

### Gap assessment

Phase 4 intentionally created no real-doctor import workflow. Directly importing source pages into `User`/`OperatorProfile` would lose field-level provenance, incorrectly create accounts without doctor participation, and bypass admin review. Phase 5 has since added persistent provenance, an explicit backward-compatible demo/real classification, titles, additional specialties, and manual directory approval. Those additions do not connect this staging validator to MongoDB: staged records still remain outside the database, and no real data or import path was added.

## 2. Source assessment

No source has been approved for automated collection. URLs below are starting points for a human reviewer; this is not permission to copy, scrape, republish, or rely on stale data. The check date for this assessment is 2026-12-23.

| Source | Publicly accessible and what it can establish | Limitations and reuse/collection decision |
| --- | --- | --- |
| [Bangladesh Medical & Dental Council (BM&DC)](https://bmdc.org.bd/) | The regulator is the primary authority for its own registration records and BM&DC-issued certificates. A current record or original authoritative evidence can support a separate BM&DC evidence review. | The homepage request from this research environment returned HTTP 403, so the public lookup route and its terms/accessibility were **not confirmed**. Do not retry through alternate protocols, proxies, automation, CAPTCHA workarounds, or restricted endpoints. Use only a normal, permitted human-access route and BM&DC-issued evidence. A hospital page or a submitted number is not BM&DC confirmation. Reuse/automated-collection permissions were not established; no automated access is approved. |
| [Directorate General of Health Services (DGHS)](https://dghs.gov.bd/) and its linked [Organization/Facility Registry](http://facilityregistry.dghs.gov.bd/) | The official DGHS homepage publicly links to the organization registry. A current public facility record may establish a facility's official name and location. | The registry itself could not be fetched in this assessment. The registry link is HTTP, while the staging validator accepts HTTPS source URLs only. Facility information does not establish an individual doctor's employment, qualification, or BM&DC status. Confirm a secure public record and reuse terms before recording it; no automated collection is approved. |
| [Bangladesh Open Data — “Doctor Directory”](https://data.gov.bd/dataset/doctor-directory) | The public catalog lists an XLS resource named “Doctor Directory,” published under the Health group. | Catalog metadata states release date 2016-10-18, modified date 2017-01-18, and **“License Not Specified.”** The catalog's general terms say dataset-specific licensing must be checked. The resource is too old to establish current identity, affiliation, consultation details, or registration and was not downloaded. Do not reuse or bulk-collect it unless the current publisher provides a clear licence/permission and freshness/provenance can be established. It is not BM&DC evidence. |
| [Evercare Hospital Dhaka — public doctor directory](https://www.evercarebd.com/en/dhaka/doctors) | The hospital's own website exposes a “Search Doctors”/“View All Doctors” directory. A current institutional profile can report what the hospital currently claims about a doctor's displayed name, title/qualifications, specialty, and affiliation; appointment or fee details can be recorded only if explicitly shown. | Some directory content is client-rendered. A hospital profile is source-reported information, not independent licensing evidence and not BM&DC confirmation. The site footer identifies copyright and the reviewed pages did not grant a dataset reuse licence. No scraping or bulk reuse; get written permission for republishing/collection at scale. |
| Other official hospital, medical-college, and clinic/provider websites | The institution's own current doctor profile is a useful first-party source for its displayed doctor information and affiliation. | No blanket permission is implied. Assess each site's accessibility, terms, currentness, and source ownership individually. Obtain permission for automated collection or bulk reuse. Such profiles do not establish BM&DC registration unless they link to authoritative evidence that is separately checked. |

**Source-selection rule:** prefer an institution-controlled profile for the institution's own affiliation/appointment claims and BM&DC-issued evidence for BM&DC claims. Record disagreement as a conflict. Do not resolve disagreement by inference or by choosing the more convenient source. Keep a source's URL, relevant page locator, and check date; don't copy page text or private evidence into logs.

## 3. Real-doctor candidate data standard

The local staging format is versioned JSON. Each supplied field is represented as `{ "value": ..., "evidence": [...] }`. Every evidence reference includes a source category, HTTPS URL, ISO-8601 check time with timezone, and a short page locator. The tool does not fetch any URL or determine whether the source is genuine; reviewers do that manually.

| Data field | Evidence required for a candidate | Review rule |
| --- | --- | --- |
| Opaque `candidateKey` | Locally generated `candidate-` key; it must not encode a name, registration number, phone, or other identifying value. | Staging-only key, never a database ID or public identifier. |
| Doctor name | Current first-party institutional profile, BM&DC record/evidence where permitted, or doctor-submitted source; record each source separately. | Source-reported until a human compares the identity against appropriate evidence. Do not infer a title from the name. |
| Professional title | Explicit source statement; separate from name. | Omit and report missing if unsupported. Never infer “Dr.”, specialist, professor, or consultant status. |
| Qualifications | Explicit first-party institutional profile, BM&DC-issued record/document, or doctor-submitted evidence. | Preserve source wording; do not infer equivalence, board status, or completion from abbreviations. |
| Specialization(s) | Explicit doctor/institution profile or other first-party institutional source. | Store as source-reported claims; map to a controlled CareSync department only after manual review. Do not infer from a qualification. |
| Department mapping | The chosen active CareSync department and an explicit source for the underlying specialty claim. | The validator accepts a slug-shaped proposal but does not create or activate a department. Resolve unknown/multiple specialties manually. |
| BM&DC registration number | Source URL, locator, and check time for the reported number; keep the value in the ignored local staging directory. | Source-reported number is not confirmation. The staging output always says `pending_separate_authoritative_review` when a number is present. Only the existing private-document/admin-attestation workflow can record authoritative evidence confirmation. |
| BM&DC evidence/confirmation | Do not put document bytes, storage keys, reviewer identities, or a claimed confirmation status in staging. Use the existing private evidence flow for an actual decision. | Three distinct states: **source-reported**, **CareSync internal review**, and **authoritative BM&DC evidence confirmed by CareSync**. Staging itself can only produce “not reviewed” and “pending separate authoritative review.” |
| Official workplace/clinic affiliation | Each workplace has sourced name, address, city, division, district, and coordinates where available. It also requires a first-party hospital, medical-college, or clinic website reference specifically for the affiliation claim. | The affiliation is still source-reported until manually checked. Do not infer a current job from a biography, old article, search result, or patient review. |
| Division and district | Use canonical CareSync slugs from the Bangladesh location catalog and evidence for the claimed location. | The validator checks the district belongs to the selected division. Do not derive a division from a free-text city. |
| City and address | Current institutional/clinic address source. | Preserve the source wording; no geocoding or address completion by guess. |
| Coordinates | Explicit institution-published coordinates or another permitted, documented source. | Optional in staging, but required by the current Clinic model before a clinic can be created. Missing coordinates block that downstream clinic step; do not guess coordinates or call an unapproved geocoder. |
| Consultation fee, modes, booking URL | Separate source reference for every value, from an official current clinic/hospital/doctor booking page. | All optional. Unknown means omitted, not a default. Do not infer schedule, fee, availability, currency, or consultation mode. |
| Source URL, source type, locator, source-check date | Required for every supplied field. `sourceType` describes the source; it is not a trust or verification status. | Check dates are recorded; the validator rejects future dates but does not pretend an age threshold is official. Reviewer must recheck currentness before approval. |
| CareSync review status | Not supplied by staged records. | Validator output always marks `internalReviewStatus: not_reviewed`. Any internal review requires a separate authorized manual decision. |
| Import/publication status | Not supplied by staged records. | Validator output always has `databaseWrites: 0` and `publishableRecords: 0`. No approval or automatic publication exists in this workflow. |

Do not collect national ID, date of birth, personal contact details, account credentials, or patient information in candidate files. Do not put document scans or medical/personal evidence in the staging JSON. Store only the minimum professional information needed for review and protect the local folder as sensitive data.

## 4. Local-only staging and validation

The validator is deliberately **not an importer**:

- It reads one JSON file by basename from `server/.doctor-staging/`, a directory ignored by the Server `.gitignore` because it may contain professional personal data.
- It makes no HTTP requests, opens no MongoDB connection, and writes no files or database records.
- It strictly rejects unknown fields such as `publish`, `verified`, and `bmdcConfirmationStatus`. It requires source references for every provided value, HTTPS source URLs, an explicit zoned check date, canonical division/district slugs, and per-workplace institutional affiliation evidence.
- It reports missing fields, invalid records, repeated staged registration claims (normalized using the same rule as BM&DC registration submission), possible same-name/same-workplace candidates, and explicitly marked source-claim conflicts. A `sourceConflicts` entry names only a field and the source references to compare; the report never echoes candidate values, registration numbers, URLs, source snippets, or file contents. Duplicate suggestions and source conflicts require human review. The validator cannot detect conflicts with records already in a database.
- A structurally valid record is only “ready for manual review,” never approved or publishable. Missing fields remain incomplete. A BM&DC number remains pending separate authoritative evidence review.

Create `server/.doctor-staging/` locally and place a manually prepared, permission-cleared JSON batch there. Do not commit or share the file. Validate it from `server/`:

```powershell
npm run doctors:staging:validate -- candidate-batch.json
```

Only a filename is accepted; directory paths and traversal are rejected. The maximum file size is 5 MiB. The command prints a sanitized validation report and returns nonzero for invalid or incomplete batches. Do not redirect reports or source data into public logs.

### Duplicate and conflict handling

- Same normalized BM&DC registration number in one batch is a blocking conflict. It does not prove which candidate is correct and is not auto-merged.
- Same normalized name and workplace is a possible-duplicate warning only. Common names and multiple doctors at one institution make this ambiguous; a human must compare source evidence.
- The tool cannot query existing CareSync data. Before any future approval, an authorized reviewer must separately check for an existing account/profile using permitted admin workflows and resolve conflicts without overwriting existing demo, synthetic, or real records.
- Record source disagreements in the candidate's optional `sourceConflicts` list, with the field name and at least two source references. The validator blocks that candidate and reports the field path only; it does not choose a value or expose claim contents. Compare the cited sources manually, retain the conflict until an authorized reviewer resolves it, and do not approve while unresolved.

## 5. Bangladesh coverage and data-model gaps

- The canonical location reference covers all **8 divisions and 64 districts**. It supports filtering and validation for the whole country; it contains no doctor or clinic claims. English names are based on the project's ISO 3166-2:BD reference, and Bengali labels are not currently stored.
- Clinic division/district are optional for backward compatibility. When present they must be paired and consistent. City and street address remain free text. Clinic coordinates are mandatory GeoJSON and are not derived from district/city.
- Operator profiles retain a required primary department for booking/scheduling compatibility and now support additional Department specialties. The catalog remains a platform-level list, not a complete national clinical specialty taxonomy.
- Discovery supports public operator lists/details and division/district/city filters through clinic relationships. It now includes public additional-specialty filters and a real/demo label; unapproved real records remain hidden.
- Phase 5 persists field-level profile provenance, source review history and freshness, directory classification and approval history. No import-batch model or bulk account creation/import service exists. The Phase 4 staging validator still stops at local validation, so staged candidates cannot be promoted by that tool.

## 6. Safe future approval path and restrictions

1. Confirm a source's public access, currentness, and written reuse/automation permission with the source owner. Do not bypass CAPTCHA, authentication, rate limits, or other access controls.
2. Collect only allowed, necessary fields manually or through an explicitly permitted mechanism. Record field-level provenance and leave unknown values missing.
3. Run local validation, then have an authorized reviewer compare each field to its cited source and resolve all conflicts. Validation is not evidence that a source is truthful.
4. Phase 5 has added persistent profile provenance and real/demo review fields, but any future data movement still requires a separately reviewed, explicitly authorized workflow. The Phase 4 utility remains validation-only and has no importer.
5. Prefer the doctor's own CareSync account registration and existing operator review process. The operator may submit field-specific HTTPS source references; authorized admins review them and separately decide real-directory publication. CareSync credential verification and BM&DC authoritative evidence decisions remain separate; BM&DC confirmation requires authoritative evidence and the existing explicit attestation.
6. Publish a real listing only after the admin directory review approves current, accepted evidence for its public claims and resolves possible duplicates. Never bulk-create accounts, set verification flags from source pages, or mark BM&DC evidence confirmed from a number alone.

No production database connection, write, migration, index creation, seed, deployment, or Git operation is part of this workflow. Existing synthetic seed and demo UI data must remain preserved and clearly labelled.
