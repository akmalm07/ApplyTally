---
name: ApplyTally
description: Job applications you approve, box by box.
colors:
  sheet: "#fbf9f1"
  canary: "#f6d84a"
  canary-soft: "#fbf0b8"
  pink: "#f2b8c6"
  navy: "#1c2a6b"
  navy-deep: "#141f52"
  navy-soft: "#4d5a93"
  desk-print: "#c6cbe6"
  rule: "#9aa3c7"
  hair: "#c9cee3"
  ink: "#2140b8"
  pencil: "#5d6690"
  red: "#c4312a"
  red-soft: "#fbe9e6"
  entry-white: "#ffffff"
typography:
  display:
    fontFamily: "Barlow Condensed, Arial Narrow, sans-serif"
    fontSize: "clamp(3rem, 7.2vw, 6rem)"
    fontWeight: 700
    lineHeight: 0.9
    letterSpacing: "-0.02em"
  headline:
    fontFamily: "Barlow Condensed, Arial Narrow, sans-serif"
    fontSize: "clamp(2rem, 3.6vw, 3.1rem)"
    fontWeight: 700
    lineHeight: 1
    letterSpacing: "-0.01em"
  panel-title:
    fontFamily: "Barlow Condensed, Arial Narrow, sans-serif"
    fontSize: "2.3rem"
    fontWeight: 700
    lineHeight: 0.98
    letterSpacing: "-0.01em"
  title:
    fontFamily: "Barlow Condensed, Arial Narrow, sans-serif"
    fontSize: "1.6rem"
    fontWeight: 700
    lineHeight: 1.05
  panel-section:
    fontFamily: "Barlow Condensed, Arial Narrow, sans-serif"
    fontSize: "1.3rem"
    fontWeight: 700
    lineHeight: 1.1
  body:
    fontFamily: "Barlow, Segoe UI, sans-serif"
    fontSize: "17px"
    fontWeight: 400
    lineHeight: 1.5
  panel-body:
    fontFamily: "Barlow, Segoe UI, system-ui, sans-serif"
    fontSize: "14.5px"
    fontWeight: 400
    lineHeight: 1.45
  label:
    fontFamily: "Barlow Condensed, Arial Narrow, sans-serif"
    fontSize: "0.92rem"
    fontWeight: 500
    letterSpacing: "0.06em"
  typed:
    fontFamily: "Courier Prime, Courier New, monospace"
    fontSize: "clamp(1.05rem, 1.6vw, 1.32rem)"
    fontWeight: 400
    fontFeature: "tnum"
rounded:
  none: "0px"
  mark-header: "6px"
  mark-masthead: "7px"
spacing:
  feed: "clamp(18px, 3.2vw, 46px)"
  gutter: "clamp(18px, 3.4vw, 56px)"
  part: "clamp(44px, 6vw, 84px)"
  field: "8px 12px 10px"
  panel-main: "22px 20px 28px"
  panel-row: "9px"
components:
  button-ink:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.sheet}"
    typography: "{typography.label}"
    rounded: "{rounded.none}"
    padding: "11px 20px"
  button-ink-hover:
    backgroundColor: "{colors.sheet}"
    textColor: "{colors.ink}"
  button-primary:
    backgroundColor: "{colors.navy}"
    textColor: "{colors.sheet}"
    rounded: "{rounded.none}"
    padding: "7px 14px"
    height: "38px"
  button-primary-hover:
    backgroundColor: "{colors.ink}"
  button-secondary:
    backgroundColor: "{colors.sheet}"
    textColor: "{colors.navy}"
    rounded: "{rounded.none}"
    padding: "7px 14px"
    height: "38px"
  stamp:
    backgroundColor: "{colors.navy}"
    textColor: "{colors.sheet}"
    rounded: "{rounded.none}"
    padding: "14px 16px"
  stamp-hover:
    backgroundColor: "{colors.ink}"
  stamp-link:
    backgroundColor: "{colors.navy}"
    textColor: "{colors.canary}"
    rounded: "{rounded.none}"
    padding: "6px 14px"
  field-input:
    backgroundColor: "{colors.entry-white}"
    textColor: "{colors.ink}"
    typography: "{typography.typed}"
    rounded: "{rounded.none}"
    padding: "7px 9px"
    height: "38px"
  panel-strip:
    backgroundColor: "{colors.navy}"
    textColor: "{colors.sheet}"
    padding: "9px 18px 9px 16px"
  tab:
    backgroundColor: "{colors.navy}"
    textColor: "{colors.desk-print}"
    padding: "5px 9px"
    height: "32px"
  tab-current:
    textColor: "{colors.canary}"
  status:
    backgroundColor: "{colors.canary-soft}"
    textColor: "{colors.navy-deep}"
    padding: "8px 12px"
  status-error:
    backgroundColor: "{colors.red-soft}"
    textColor: "{colors.red}"
---

# Design System: ApplyTally

## Overview

**Creative North Star: "The Carbon-Copy Application Form"**

ApplyTally looks like Form AT-1, a continuous-feed triplicate carbonless set. A white top sheet sits on a navy desk, with offset canary and pink copies showing at its edges. Printed matter (rules, numbered boxes, condensed labels) is navy form ink. Whatever the applicant supplies is typed in ballpoint blue. Form red marks only gaps, errors and the office-use-only box. The metaphor carries the product's promise: every box filled is one the applicant approved.

The website is a Persuade surface. It is the form itself: pin-feed margins, perforated parts lettered B to D, a filled demo application with one field left blank, a fee schedule set as the office-use-only column, and the three copies explaining where data goes. The extension panel is an Operate surface in the same world. It is the top sheet in compact form: a navy strip with a canary rule, printed labels, typed entries and square boxes, dense enough for a 452 px popup and still usable at 320 px.

Corners are square, rules are hairlines or dashed perforations, and the only depth is the paper offset of the copies beneath. Fonts are self-hosted (Barlow, Barlow Condensed and Courier Prime, all OFL, from @fontsource). There are no remote assets. Both surfaces run under a CSP that forbids inline script and style. Firebase Hosting serves `style-src 'self'; script-src 'self'` and the MV3 extension uses its default policy. All styling lives in `site/site.css` and `extension/static/panel.css`.

**Key Characteristics:**
- Printed navy, typed blue, red only for gaps and errors.
- Square boxes with numbered labels, hairline and double rules, dashed perforations.
- Canary and pink copies show as offset edges, never as fills for body content on the top sheet.
- Condensed printed labels in uppercase with tracking; entries in a typewriter face.
- Preview before write: queued values are pencilled, then inked.

## Colors

The palette is NCR paper and form inks: one paper, two copy tints, navy print, blue entry ink and a reserved red.

### Primary
- **Form Navy** (navy): printed ink for headings, labels, rules and box borders. It is also the desk behind the site sheet, the panel strip and the solid stamp buttons.
- **Ballpoint Blue** (ink): applicant entries, typed values, amounts, scores, meter fills, links and focus rings on paper. Hover state for navy buttons.

### Secondary
- **Canary Copy** (canary): the middle copy's edge, the panel strip's 3 px rule, the current tab, the outline install link on the desk, text selection and focus rings on navy.
- **Pink Copy** (pink): the bottom copy's edge and the billing copy. It never carries text-heavy UI on its own.
- **Canary Wash** (canary-soft): panel status messages and the résumé import drawer.

### Tertiary
- **Form Red** (red): gaps ("Not in your profile"), unmet requirements, errors, danger actions, the office-use-only box and plan box, and the "Approved by applicant" rubber stamp.
- **Red Wash** (red-soft): background for error status and plan notices.

### Neutral
- **Top Sheet** (sheet): the paper. It is the page background inside the feed and the panel background.
- **Entry White** (entry-white): panel inputs, editors and generated documents, so typed boxes read as boxes on the sheet.
- **Navy Deep** (navy-deep): text on canary (selection, skip link, status).
- **Navy Soft** (navy-soft, named `--muted` in panel.css): secondary prose, notes and fine print.
- **Desk Print** (desk-print): small printed text on the navy desk: the form ID, colophon and inactive tabs.
- **Perforation** (rule): dashed perforations between parts and sections, and the pin-feed tear lines.
- **Hairline** (hair): row separators in lists, fee lines and the schedule.
- **Pencil** (pencil): queued, not-yet-approved values in the site demo.

### Named Rules
**The Two Inks Rule.** Navy is what the form prints. Blue is what the applicant writes. A value that came from the user or their data is typed in blue Courier Prime; a label, heading or rule is navy.

**The Red Pen Rule.** Red marks a gap, an error or the office's own box. It is never decoration and never a call to action.

**The Copies Rule.** Canary and pink appear as copies under the top sheet (offset edges, stacked copy cards, the document offset) or as small marks on navy. They do not become generic accent fills.

## Typography

**Display Font:** Barlow Condensed 500/700 (with Arial Narrow)
**Body Font:** Barlow 400/500 (with Segoe UI)
**Label/Mono Font:** Courier Prime 400/700 (with Courier New) for typed entries

**Character:** Barlow Condensed is the printed form face, tight and official. Barlow carries readable prose. Courier Prime is the typewriter that fills in the boxes.

### Hierarchy
- **Display** (700, clamp(3rem, 7.2vw, 6rem), 0.9): the site headline only, max 11ch. Secondary pages use clamp(2.6rem, 6vw, 4.6rem).
- **Headline** (700, clamp(2rem, 3.6vw, 3.1rem), 1): site part titles, preceded by a boxed part letter.
- **Panel Title** (700, 2.3rem, 0.98): the job title or view heading in the panel; 2rem under 380 px.
- **Title** (700, 1.6rem, 1.05): step and copy titles on the site. In the panel, section titles are 1.3rem and h3 is 1.1rem.
- **Body** (400, 17px site / 14.5px panel, 1.5 / 1.45): prose, 40 to 74ch.
- **Label** (500, 0.82 to 0.92rem, 0.06 to 0.1em, uppercase): field labels, table heads, requirement types, dividers. Box numbers sit in navy squares.
- **Typed** (400, Courier Prime, tabular numerals): entries, amounts, scores, evidence, account email and the ledger.

### Named Rules
**The Printed Label Rule.** Labels are condensed, uppercase and tracked, and they name a box. They sit on the box they label. They are not used as decorative headers above headings.

**The Typewriter Rule.** Courier Prime is used only for values that are or could be typed into a form: entries, money, scores, URLs and evidence. Prose is never set in it.

## Layout

The site is one continuous sheet, max 1340 px, on the navy desk. Pin-feed strips of width `feed` run down both sides with navy holes every 0.5 in (0.4 in and smaller holes under 700 px), separated from the form by dashed tear lines. Content sits inside `feed + gutter`. Parts are padded by `part` and divided by 2 px dashed perforations. Part A is a two-column grid (form, then a 260 to 340 px office column). Fees use 1.6fr against a 260 px minimum. Steps form three ruled columns.

At 1000 px or less, the grids collapse to one column and the steps stack with top rules. At 700 px or less, the root drops to 16px, `feed` and `gutter` become 16 px, demo fields go single-column, the fee table becomes stacked rows, and the copy-edge labels turn horizontal under the sheet.

The panel is 452 px wide, with `max-width: 100vw`, and must fit 320 px. A sticky navy strip holds the mark and tabs and wraps when needed. Main padding is 22/20/28 px, list rows are 9 px, and sections are separated by a dashed perforation with 22 px above and 16 px inside. At 380 px or less, side padding drops to 12 to 14 px and split fields stack.

## Elevation & Depth

The system is flat paper. The only depth is the paper offset: lower copies shifted right and down so their edges show. On the site, the feed's canary and pink layers sit 9 and 18 px behind the sheet, and copy cards overlap by 18 px. In the panel, generated documents carry the same offset as a shadow. The mark gets a 1 px paper hairline ring on navy.

### Shadow Vocabulary
- **Copy offset** (`box-shadow: 5px 5px 0 -1px #f6d84a, 9px 9px 0 -1px #f2b8c6`): generated résumé documents in the panel, the copies beneath.
- **Mark ring** (`box-shadow: 0 0 0 1px rgb(251 249 241 / 0.25)`; 0.3 in the panel): the logo tile on navy.

### Named Rules
**The Carbon Set Rule.** Depth means a copy underneath, and it is always canary then pink, offset down and right. No blurred or ambient shadows.

## Shapes

Every box, button, input, meter and card is square (0 radius). Borders do the structural work: a 2 px navy top rule opens a ruled block, 1 px navy lines make box edges, hairlines separate rows, dashed lines mark perforations, and 3 px double rules close totals. The only rounded form is the mark tile (27/128 of its size, shown at 6 to 7 px). The "Approved by applicant" stamp is the one rotated element (-4deg).

**The Logo Rule.** The mark keeps the A-plus-check shape: a paper (sheet) open A stroke and a canary check stroke, both 10.5/128 with round caps, on a navy rounded tile. The shape is never redrawn. It is only recoloured within these three tokens. Source: `extension/static/icons/applytally.svg` and `site/mark.svg`.

## Components

### Buttons
- **Shape:** square (0), 1.5 to 2 px borders, printed label type in uppercase (700, 0.05 to 0.06em).
- **Panel primary:** navy fill, sheet text, 38 px minimum (44 px when wide); hover is ink.
- **Panel secondary:** sheet fill, navy border and text; hover is a pale navy wash.
- **Quiet:** muted, sentence case, underlined with a rule-colour line. Used for small actions like "Check this tab again".
- **Site ink button:** ink fill. Hover inverts to sheet with ink text. Disabled is 0.45 opacity.
- **Stamp:** a solid navy block with a printed title and a canary uppercase subline, used for the install CTA; hover is ink. On the desk, the install link is a 2 px canary outline that fills canary on hover.
- **Focus:** 2 to 3 px ink outline on paper, canary on navy.

### Inputs / Fields
- **Site form box:** ruled cells (navy 2 px top, 1 px sides), a numbered printed label, and a typed blue entry. A blank field gets a red margin note with a short red dash.
- **Panel input:** white box, 1 px navy border, Courier Prime in ink, 38 px minimum. Labels are printed uppercase above. Checkboxes use ink accent.
- **Estimator box:** printed label cell and right-aligned typed number in one bordered row. Focus is a 2 px inset ink outline.

### Navigation
- **Site masthead:** on the navy desk. Mark and "ApplyTally" in condensed 700, "Form AL-n" in desk print, condensed nav links, and the canary outline install link. Under 700 px, only the install link remains.
- **Panel strip:** sticky navy bar with a 3 px canary bottom rule. Tabs are condensed uppercase in desk print. The current tab is canary with a 2 px canary underline.

### Lists and ledgers
Hairline-separated rows (9 px). Each row has a printed type label (Required / Preferred), body text, and typed blue evidence, or red when there is no evidence. The ledger pairs a description with a right-aligned typed amount.

### Office Box
A 2 px red-bordered box headed by a red uppercase tracked title over a red rule. It holds fee lines with typed amounts and a navy-ruled cap line (site), or plan meters and notices (panel Account).

### Fit Summary
A 1 px navy box with a printed "Profile fit" label, a typed ink score (1.5rem, tabular), and a square 8 px meter (ink fill on a pale track; navy for spend).

### Preview Before Write (signature)
Queued values show in pencil with a dotted underline, then ink in one by one (color 260 ms, border 420 ms, cubic-bezier(0.16, 1, 0.3, 1)). The red "Approved by applicant" stamp lands with a 280 ms scale-in. With reduced motion, all transitions are removed and the inked state shows immediately. The panel's fill review uses the same model: a 2 px navy box lists each label and typed value before anything is written.

## Do's and Don'ts

### Do:
- **Do** type every user-supplied value in Courier Prime ink (#2140b8) and print every label in navy Barlow Condensed.
- **Do** keep every box square and build structure from rules: 2 px navy to open, 1 px to box, hairline between rows, dashed to perforate, 3 px double to total.
- **Do** reserve red for gaps, errors, danger and the office-use-only box.
- **Do** show values before writing them (pencil, then ink) and label demo data as synthetic.
- **Do** self-host fonts and keep all style in the stylesheets; the CSP rejects inline style and script.
- **Do** keep the panel at 452 px and check it at 320 px.

### Don't:
- **Don't** add blurred, ambient or lifted shadows; the copy offset (canary then pink) is the only depth.
- **Don't** round corners on boxes, buttons, inputs or meters.
- **Don't** use canary or pink as general accent fills or text colors on the sheet.
- **Don't** redraw the mark or recolour it outside navy, paper and canary.
- **Don't** load remote fonts, images or scripts.
