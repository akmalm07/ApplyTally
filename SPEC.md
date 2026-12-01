# Alorun extension

The applicant enters contact details and experience, education, skills, and projects. They can import public repositories from their GitHub account and import their own LinkedIn export. Profile entries stay editable and carry source labels.

The Job view exposes a direct Edit profile action. Profile includes manual experience and skill entry points and an AI résumé autofill step for pasted text, TXT, or DOCX. After the applicant requests extraction, OpenAI proposes source-grounded entries and optional name and email values. The applicant selects what enters the editable draft. Existing contact values take precedence. Saving remains the explicit step that indexes and stores the profile.

On save, the Go service builds an OpenAI vector index for the supplied evidence. The extension stores the profile and the index locally. On demand from an open job page, capture job content without uploading input values, normalize it into structured JSON, and validate extracted requirements against the original text. Run BM25 and vector similarity, fuse the ranked hits, and send only shortlisted evidence and requirements to Jev for the fit score. Show matches and gaps as evidence for review.

After accepting the match, the applicant can select relevant evidence and download a tailored DOCX using their original profile facts. Fill compatible blank contact fields and attach the approved résumé on the same page only after explicit approval. No automated application submission, credentials, demographic answers, or consent fields. Prove happy paths and failure cases against synthetic upstream services and local browser fixtures.

An autofill review requires a recognizable application form or résumé upload. Approval is bound to the document, reviewed controls, form owner, and form destination. If any changes, require a fresh review. A page reload invalidates a cached job review even when the URL stays the same.

The résumé library stores up to 12 independently named versions in browser-local storage. Saving an imported version keeps the original and the subset of extracted entries the applicant selected for ranking. Checking a job ranks saved versions with BM25, embeddings, and weighted qualification coverage. Below 70% estimated coverage, save a separate tailored copy when relevant profile or original evidence supports a meaningful edit. Rechecks of the same copy reuse the saved version. Keep the original downloadable and route the selected version through the existing résumé and form approval workflow.
