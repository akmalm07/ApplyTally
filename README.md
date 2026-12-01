# Alorun

A TypeScript Chromium extension and a local Go service for matching your profile to a job, tailoring a résumé, and filling the application fields you approve.

## Run locally

Requirements are Go 1.25 or later, Node.js 22 or later, and Chromium 126 or later.

1. Run `npm ci` and `npm run build`.
2. Put fresh provider keys in the backend-only `.env` using [.env.example](.env.example) as a template. Set `OPENAI_API_KEY` and the TypeSafe direct API credential in `JEV_API_KEY`. Model names can be overridden in the same file.
3. Run `go run ./backend` from the repository root. The server binds to `127.0.0.1:3210`. Its health endpoint is `http://127.0.0.1:3210/healthz`.
4. Open Chrome's extensions page, turn on **Developer mode**, select **Load unpacked**, and choose `dist/extension`. Pin Alorun if you want it visible in the toolbar.
5. Open Alorun and save your profile. Add entries manually, import your public GitHub repositories, or import `Positions.csv`, `Education.csv`, `Projects.csv`, and `Certifications.csv` from your [LinkedIn export](https://www.linkedin.com/help/linkedin/answer/a1339364/down-your-account-data).

## Apply from a job page

Use **Edit profile** in the Job view to update contact details or add experience and skills manually. **AI résumé autofill** accepts pasted text, TXT, or DOCX and sends résumé text to OpenAI. Select the suggested details you want to add to the draft, edit them as needed, then save.

Open **Résumés → Add résumé version** to import several named versions. Review the extracted entries and choose **Save as résumé version**. The library keeps each original available for download. Job checks compare saved versions with BM25 and embeddings. If the best version covers less than 70% of the weighted requirements and the saved evidence supports an edit, Alorun saves a tailored copy in the library. You can preview or download it before using application autofill.

Open a single job posting and click Alorun in the toolbar. Choose **Check fit**, review the score and related profile evidence, then select **Continue to résumé**. You can filter, add or remove entries, preview the document, and download the editable DOCX.

**Review autofill** previews exactly what will be written. After **Approve & fill**, the extension fills recognized blank contact fields and attaches the résumé if it finds a supported DOCX upload on the same page. You can edit the result and submit it yourself. Custom widgets, embedded or separate application pages, and PDF-only uploads can be completed manually with the downloaded résumé.

## Data handling

Alorun stores the profile and its OpenAI embeddings in the current browser's extension storage. Unsaved profile changes and job analysis stay in the browser session. **Clear profile** deletes the saved profile, draft, and current review. The backend does its work in memory. OpenAI receives evidence for indexing and job text for normalization or query embeddings. TypeSafe Jev receives normalized requirements and shortlisted evidence for scoring. Review provider policies before saving personal information in evidence text.

Autofill is bound to the active tab, URL, document, and reviewed controls. It leaves populated fields, credentials, consent, and unsupported questions to the applicant. Some websites start uploading attachments as soon as the résumé field changes.

## Verify

- `npm run typecheck` and `npm run format:check`
- `go test ./...` and `go vet ./...`
- `npx playwright install chromium` once, then `npm test`
- The browser suite starts its own Go and upstream fixtures on port 3210. Stop a running development backend before running the suite. It uses synthetic data and makes no provider calls.

Provider references are [OpenAI structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs), [OpenAI embeddings](https://platform.openai.com/docs/api-reference/embeddings), [TypeSafe's Jev API](https://api.typesafe.ai/redoc), and [GitHub public repositories](https://docs.github.com/en/rest/repos/repos#list-repositories-for-a-user).
