# Feature status

Verified locally on **2026-11-30** against application revision `f8ca767` with the Go and Chromium fixtures in this repository.

| ID | Status | Implementation and evidence | Remaining scope |
| --- | --- | --- | --- |
| PROFILE-01 | Implemented | [Onboarding](extension/src/profile.ts), [imports](backend/imports.go). Chromium verified manual entries, public GitHub repositories, LinkedIn Education CSV, reviewable sources, draft recovery, saved state and clearing. Go verified multiline and invalid exports and excluded private, forked and archived repositories. | Live GitHub and real LinkedIn export variants still need acceptance testing. LinkedIn import uses applicant-supplied CSVs. |
| FIT-01 | Implemented | [Tab capture](extension/src/capture.ts), [OpenAI/Jev](backend/providers.go), [BM25 and vector retrieval](backend/retrieval.go). Chromium verified visible text, structured JobPosting, rating, unmatched requirements and missing text. Go verified lexical-only and vector-only matches, stale indices, and provider output failures. | Fresh server credentials are needed for live model and quality validation. |
| APPLY-01 | Implemented | [Review](extension/src/job.ts), [DOCX renderer](backend/resume.go), [autofill](extension/src/fill.ts). Chromium verified selection, download, approval, attachment, preserved fields, cancellation, changed forms and changed tabs. Go verified DOCX XML and omitted entries. | Autofill supports standard same-page fields and recognized DOCX uploads. Custom forms and separate application URLs need manual entry. |
| QA-01 | Verified locally | [Go suite](backend/service_test.go) and [Chromium suite](tests/browser.test.mjs). The standalone Go build returned healthy on loopback. | No paid provider smoke, browser store release, or deployment. |

- `npm run typecheck` and `npm run format:check` passed.
- `npm test` passed the extension build and all six Chromium scenarios with synthetic upstreams.
- `go test -race -cover ./...` passed with 85.2% statement coverage. `go vet ./...` passed.
- Inspected captured job review at 452 px and onboarding at 320 px for layout and legibility.

The legacy application and its local Git metadata are archived separately. This checkout has a new root commit and no configured remote.
