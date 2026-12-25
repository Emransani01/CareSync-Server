# Bangladesh administrative location reference

`src/locations/bangladeshLocations.ts` is the single source of truth for the application's eight divisions and 64 districts. It uses stable division and district identifiers based on the ISO 3166-2:BD subdivision codes, with lowercase slugs for API/database values and English labels for display. The code comments identify the specific post-2018 English spelling convention. District names repeat across divisions where applicable; the stable district code and `divisionSlug` disambiguate them.

Source of record for identifiers and English subdivision names: [ISO Online Browsing Platform — Bangladesh (ISO 3166-2:BD)](https://www.iso.org/obp/ui/#iso:code:3166:BD). Recheck the current ISO entry and cross-check current administrative membership with an official Bangladesh government source before updating the list; do not assume ISO spellings or membership are immune to administrative change.

The reference is geography metadata only; it contains no doctor/provider claims. Bengali labels are intentionally omitted because the application does not currently have an established Bengali localization convention.

## Update procedure

1. Check the current ISO 3166-2:BD entry and cross-check division/district names and membership with a current official Bangladesh government administrative reference before changing this file.
2. Keep existing slugs stable when spelling changes; avoid changing stored identifiers without a separately planned migration.
3. Update the ISO codes, English labels, and `divisionSlug` relationship together. Do not infer a district's division from a city or free-text address.
4. Run `server/tests/bangladeshLocations.test.ts`, discovery validation/HTTP tests, and the relevant clinic/import tests. Add a documented test if an official administrative reorganization changes counts or membership.
5. No data migration is needed: the clinic `upazila` field is optional and legacy clinics remain valid. A compound district/status index was added for district-only search alongside the existing division/district/status index. Review it through the repository's existing index plan/verify workflow before any operational index application; no production index command was run here.

The existing schema represents a doctor's places of practice through associated clinic records (`OperatorProfile.clinicIds`): clinic `division`/`district` use these slugs, `city` and detailed `address` are retained, and optional `upazila` is free text (not a canonical district identifier). Public doctor location filters match verified associated clinics only. Operators do not self-assign clinic locations; admins manage clinic records and associations.
