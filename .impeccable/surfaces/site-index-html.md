---
version: 1
slug: "site-index-html"
primary_target: "site/index.html"
related_targets: ["extension/static/panel.html"]
---

# Surface brief: applytally website (site/)

Mode: Persuade. Audience: job seekers sending many applications from Chrome, often in the evening, tired of retyping the same fields and of tools that apply on their behalf. Job: understand that ApplyTally checks a posting against their own evidence, tailors a résumé, and fills only the fields they approve; see the exact price; install the extension. Proof: the mechanism itself, shown with labelled synthetic demonstration data. No customer counts, ratings or testimonials exist, so none are shown. Constraints: no remote assets; self-hosted fonts; CSP-safe (no inline script or style); the extension restyle inherits this world in Operate mode.

## Direction contract

THESIS: The page is the application form itself, a triplicate carbonless set where every box filled is one the applicant approved. It refuses the category arrangement of a split hero with a browser-frame screenshot, three feature cards and a tier table.

OWN-WORLD: NCR paper. The white top sheet (#fbf9f1) sits over offset canary (#f6d84a) and pink (#f2b8c6) copies whose edges show. Navy form ink (#1c2a6b) sets rules, numbered boxes and condensed printed labels (Barlow Condensed). Entries are typed in ballpoint blue (#2140b8, Courier Prime). Form red (#c4312a) is reserved for gaps and "office use only". Corners are square, rules are hairlines, and there are no shadows except the paper offset.

STORY: The visitor reads a filled application, sees one field deliberately left blank as a gap, and understands that ApplyTally drafts and they approve. They read the fee schedule as the office-use-only column and install.

FIRST VIEWPORT: The sheet fills the width under a form-header strip (mark, FORM AT-1, nav). The headline "Every box filled is one you approved." spans the left two-thirds. Numbered fields 1–6 run below it and type in after a queued state. On the right, the office-use-only column holds the fees and the Add to Chrome box. Canary and pink copy edges peek at the bottom right, labelled "Your copy · stays in this browser" and "Billing copy · counted once per job".

FORM: Carbon-copy application form, my top-ranked grounded candidate (IMPECCABLE'S PICK, chosen over the assigned Swiss poster). seed:1b50acb1112e8b3c

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

Signature interaction: preview before write. Each field shows its queued value as a dotted pencil line, then inks in. Reduced motion shows the inked state at once.
Build path: code-led (image generation unavailable: the configured OpenAI key returns 401).
