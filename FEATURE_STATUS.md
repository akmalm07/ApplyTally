# Feature status

Verified locally on **2026-11-30** against application revision `f8ca767` with the Go and Chromium fixtures in this repository.

| ID | Status | Implementation and evidence | Remaining scope |
| --- | --- | --- | --- |
| PROFILE-01 | Implemented | [Onboarding](extension/src/profile.ts), [imports](backend/imports.go). Chromium verified manual entries, public GitHub repositories, LinkedIn Education CSV, reviewable sources, draft recovery, saved state and clearing. Go verified multiline and invalid exports and excluded private, forked and archived repositories. | Live GitHub and real LinkedIn export variants still need acceptance testing. LinkedIn import uses applicant-supplied CSVs. |
| PROFILE-02 | Implemented and locally verified | [Profile controls](extension/src/profile.ts), [résumé review](extension/src/resume-import.ts), [Go extraction](backend/resume_import.go). Direct Edit profile, Add experience, and Add skill buttons. AI suggestions from pasted text, TXT, or DOCX require selection and preserve existing contact fields. | Paste relevant text from PDF résumés. No browser-store deployment. |
| RESUME-01 | Implemented and locally verified | [Library](extension/src/resume-library.ts), [ranking and tailoring](backend/resume_rank.go), [browser tests](tests/browser.test.mjs). Stores original and tailored versions separately, ranks by BM25 and OpenAI embeddings, and saves a reusable tailored copy below 70% estimated coverage when supported evidence is available. | Up to 12 browser-local versions. PDF content requires pasted text. |
| FIT-01 | Implemented | [Tab capture](extension/src/capture.ts), [OpenAI/Jev](backend/providers.go), [BM25 and vector retrieval](backend/retrieval.go). Chromium verified visible text, structured JobPosting, rating, unmatched requirements and missing text. Go verified lexical-only and vector-only matches, stale indices, and provider output failures. | Fresh server credentials are needed for live model and quality validation. |
| APPLY-01 | Implemented | [Review](extension/src/job.ts), [DOCX renderer](backend/resume.go), [autofill](extension/src/fill.ts). Chromium verified selection, download, approval, attachment, preserved fields, cancellation, changed forms and changed tabs. Go verified DOCX XML and omitted entries. | Autofill supports standard same-page fields and recognized DOCX uploads. Custom forms and separate application URLs need manual entry. |
| QA-01 | Verified locally | [Go suite](backend/service_test.go), [Chromium suite](tests/browser.test.mjs), and [manual test job](tests/fixtures/job.html). Loopback health and live synthetic provider smoke passed. | Browser store release and production deployment remain pending. |

- `npm run typecheck` and `npm run format:check` passed.
- `npm test` passed the extension build and all six Chromium scenarios with synthetic upstreams.
- `go test -race -cover ./...` passed with 85.2% statement coverage. `go vet ./...` passed.
- Inspected captured job review at 452 px and onboarding at 320 px for layout and legibility.

The legacy application and its local Git metadata are archived separately. This checkout has a new root commit and no configured remote.

On **2026-12-01**, verified PROFILE-01 and PROFILE-02 with all seven Chromium scenarios, TypeScript and formatting checks, `go vet ./...`, and `go test -race -cover ./...` at 85.7% statement coverage. Inspected the branded panel at 320 px and the résumé review at 452 px. The running local Go service returned HTTP 200 and three suggestions on a synthetic résumé using live OpenAI. Existing application autofill passed its approval and stale-form regressions.

On **2026-12-01**, verified RESUME-01 with eight Chromium scenarios, including original-file download, version selection, and duplicate prevention. The Go race suite passed in Linux Docker with 87.1% statement coverage after Windows Application Control blocked the native unit-test binary. TypeScript, formatting, extension build, and Go vet passed. Synthetic live indexing and analysis returned HTTP 200, selected the expected saved version, and returned two tailored entries. The updated backend is running locally.

On **2026-12-01**, pre-release QA for APPLY-01, FIT-01, RESUME-01, and QA-01 reproduced autofill on unrelated contact forms and moved controls. The fixes bind approval to the form and destination, discard cached reviews after a same-URL document reload, and route Enter in the version name field to saving that version. All nine Chromium scenarios, extension build, formatting, and Go vet passed. The Go race suite passed in Linux Docker with 87.1% coverage. Live synthetic indexing, fit, and DOCX requests returned HTTP 200. Opened the updated extension and a loopback test job in a visible Chrome for Testing window. No production deployment.
