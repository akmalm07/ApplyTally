# Alorun extension

The applicant enters contact details and experience, education, skills, and projects. They can import public repositories from their GitHub account and import their own LinkedIn export. Profile entries stay editable and carry source labels.

On save, the Go service builds an OpenAI vector index for the supplied evidence. The extension stores the profile and the index locally. On demand from an open job page, capture job content without uploading input values, normalize it into structured JSON, and validate extracted requirements against the original text. Run BM25 and vector similarity, fuse the ranked hits, and send only shortlisted evidence and requirements to Jev for the fit score. Show matches and gaps as evidence for review.

After accepting the match, the applicant can select relevant evidence and download a tailored DOCX using their original profile facts. Fill compatible blank contact fields and attach the approved résumé on the same page only after explicit approval. No automated application submission, credentials, demographic answers, or consent fields. Prove happy paths and failure cases against synthetic upstream services and local browser fixtures.
