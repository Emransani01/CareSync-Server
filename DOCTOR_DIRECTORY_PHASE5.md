# CareSync Phase 5 — Doctor Directory Architecture

**Status:** Implemented locally; no real records imported. No production database, migration, index creation, deployment, or Git operation was performed.

## Architecture findings

- `OperatorProfile` is the doctor directory record linked to `User`. It previously had one required `departmentId`, public visibility based on verified profile + active operator + verified clinic associations, and private BM&DC evidence review.
- `User.name` contains the displayed account name. It is not a professional title. CareSync verification and BM&DC authoritative evidence decisions are already separate workflows.
- The discovery repository is the public read boundary and DTO mappers are allowlists. Booking/scheduling continues to use the primary `departmentId`.
- Synthetic server fixtures and the homepage illustrative sample doctors already had separate demo meanings. They are preserved and unchanged.
- Phase 4 staging remains local-only validation; it was not connected to the new persistence/API workflow and still cannot import or publish records.

## Phase 5 decisions

### Directory classification and visibility

`OperatorProfile.directoryRecordType` is `demo` or `real`; it defaults to `demo`. Any legacy MongoDB record missing that field is treated as `demo` in discovery and DTO projection. Records cannot become `real` through operator self-service or an import path.

`directoryReviewStatus` is `not_required`, `pending`, `approved`, or `rejected`. Approved real listings also persist `directoryApprovalExpiresAt`, calculated from the oldest freshness deadline among the current accepted claim sources. Public discovery requires this deadline to still be in the future; an approved listing automatically disappears when its provenance becomes stale and requires a fresh manual review to return. Demo records remain `not_required`; a real record must be pending/rejected/approved. Only the authenticated admin directory-review route changes a record to `real`. Approval requires the existing CareSync operator credential review to be `verified`, adequate current and accepted provenance for each current public claim, no unresolved source conflicts, and review of any possible duplicate candidates. Rejection always requires a reason. Every directory decision stores reviewer, timestamp, reason, and append-only history.

A real profile is discoverable only when it is both `verificationStatus: verified` and `directoryReviewStatus: approved`; demo profiles retain existing verification-based behavior but public API responses/cards explicitly identify them as illustrative. Updating a sourced public claim, adding/removing a clinic association, or adding a provenance reference invalidates a real directory approval to `pending`, without deleting decision history. An unapproved or rejected real record is indistinguishable from missing in public discovery/detail lookup.

### Field-level provenance

`OperatorProfile.profileProvenance` stores an append-only set of claim/source references. Each reference records:

- Claim field and exact claim key/value it supports.
- Source type, HTTPS URL (credentials disallowed), source-check date, and page locator.
- Current review state (`pending`, `accepted`, `rejected`, `conflict`, or `stale`).
- Reviewer, review timestamp, optional internal reason, and append-only decision history.

Submitting a URL only creates a pending source reference; it does not verify the claim. An admin must explicitly review each reference. The freshness window is 365 days from `checkedAt`; older accepted sources are reported stale and cannot support approval. A current accepted source is required for name, primary department, each qualification, and every optional public title/bio/experience/additional specialty/clinic affiliation claim that is present. If multiple sources conflict, an admin marks the conflict and approval remains blocked until resolved; adding a fresh accepted source does not erase conflict history.

Operators can submit source references only for claims currently on their own profile. They cannot set a review status, reviewer, approval state, source classification, or BM&DC decision. Admin review routes are admin-role protected. Source URLs, source details, reviewer identity, internal reasons, and review history are present only in own/admin DTOs, not public cards, public profile DTOs, booking DTOs, or discovery search results.

### Titles and specialties

- `professionalTitle` is a separate optional field; CareSync does not infer a title from a name or qualification.
- `departmentId` remains the required primary Department for backward compatibility and all existing booking/scheduling references.
- `specialtyDepartmentIds` stores only additional specialties. Duplicates are rejected, and the primary department may not be repeated.
- Self-service updates validate every changed primary/additional Department reference against an existing active Department. Existing legacy associations are not rewritten.
- Public DTOs include the primary department plus unique available specialty summaries. Filtering by `departmentId` matches either the primary department or an additional specialty.

### Independent review lifecycles

The existing admin `verification` workflow still reviews credential documents and sets CareSync `verificationStatus`; it does not change `directoryRecordType` or directory review history. The directory-review workflow reviews public claims and does not change BM&DC fields. The BM&DC confirmation route and its authoritative-evidence requirements are unchanged. Directory approval cannot mark BM&DC evidence confirmed.

## API additions/changes

- `POST /api/v1/operators/me/provenance` — authenticated operator submits one HTTPS, field-specific source reference for an existing profile claim.
- `PATCH /api/v1/admin/operators/:operatorId/provenance/:sourceId` — admin accepts, rejects, marks conflict, or marks stale; required reasons apply to non-acceptance decisions.
- `PATCH /api/v1/admin/operators/:operatorId/directory-review` — admin approves/rejects the real directory listing with a reason; approval checks credential verification, provenance freshness/completeness/conflicts, and duplicate-review attestation.
- Own/admin profile DTOs include classification, directory review state/history, source metadata, and computed freshness. Public operator DTOs include only safe title/specialty/record-classification fields plus the existing verified-clinic, available-fee, booking, and BM&DC evidence boolean behavior.
- Public discovery filters, pagination, sorting, fees, clinic associations, availability, and booking IDs remain compatible. Department filters now include additional specialties.

## Persistence and indexes

No separate source collection or importer was added. Provenance, source history, directory state, and directory history are embedded in `operator_profiles`. The model defaults preserve old records as demo at read time and on newly validated profile creation. Sensitive source/history fields are `select: false` and removed from Mongoose JSON/plain serialization; management repositories explicitly select them when needed.

Phase 5 declares two additive, non-unique indexes:

- `idx_operator_profiles_directory_visibility` — `{ directoryRecordType: 1, directoryReviewStatus: 1, verificationStatus: 1, directoryApprovalExpiresAt: 1 }`
- `idx_operator_profiles_specialties_visibility` — `{ specialtyDepartmentIds: 1, verificationStatus: 1, directoryReviewStatus: 1 }`

The full inventory and safe operations policy are in `INDEX_MIGRATION_RUNBOOK.md`. Tests inspect the schema/index plan locally; no production index plan/apply, backfill, migration, or schema mutation ran. A future deployment requires the usual reviewed `indexes:plan` / `indexes:apply` / `indexes:verify` process by an authorized operator.

## Limitations and future handling

- This phase creates no real doctor records, does not import Phase 4 staging batches, does not scrape websites, and does not provide a bulk import/publication path.
- Provenance review is a manual CareSync assessment, not an external source's endorsement or an official BM&DC decision.
- The 365-day staleness window is an application policy, not a regulatory standard. Admins can mark a source stale sooner. New evidence is added as a new record; prior history is retained.
- Possible duplicate detection is a conservative same-name query narrowed by shared clinic when available. It is a warning requiring manual review, not an identity proof or merge.
- Demo records remain discoverable according to existing verified-profile visibility but are explicitly labelled “Illustrative demo”; they are never represented as real listings.
- Existing Synthetic seed and client homepage demo data were not modified. No real records were created or imported.
