# 0001 · Browser extension and local Go service

The product replacement discards the Expo and database architecture. A Manifest V3 action requests temporary access to the active tab. The local Go service imports evidence, builds vectors, normalizes current job data, performs hybrid retrieval, calls Jev, and generates DOCX files. It has no durable database or web frontend. The extension keeps the applicant's profile and vectors in trusted extension storage.

An all-browser implementation would require exposing provider credentials to the browser. A shared hosted service would add account, tenancy and retention requirements. Loopback and a pinned extension origin fit the single-user release. Provider requests are bounded and contain only the data needed per operation. LinkedIn uses a user-provided archive and GitHub uses its public API.

Rollback is a local archived checkout. No legacy data migrations, paid activation, or production service changes are part of this decision.
