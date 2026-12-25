package main

import (
	"errors"
	"regexp"
	"strings"
	"time"
	"unicode"
)

// ResumeDraft is a résumé ready to render: written by the model from the
// applicant's evidence, built directly from evidence, or edited by them.
type ResumeDraft struct {
	Summary        string       `json:"summary"`
	Education      []DraftEntry `json:"education"`
	Skills         []SkillGroup `json:"skills"`
	Experience     []DraftEntry `json:"experience"`
	Projects       []DraftEntry `json:"projects"`
	Leadership     []DraftEntry `json:"leadership"`
	Certifications []DraftEntry `json:"certifications"`
}

type DraftEntry struct {
	// EvidenceID names the profile entry this came from, for provenance.
	EvidenceID   string   `json:"evidenceId"`
	Title        string   `json:"title"`
	Organization string   `json:"organization"`
	Location     string   `json:"location"`
	Dates        string   `json:"dates"`
	Stack        string   `json:"stack"`
	URL          string   `json:"url"`
	Bullets      []string `json:"bullets"`
}

type SkillGroup struct {
	Label string `json:"label"`
	Items string `json:"items"`
}

const maxDraftEntries = 8
const maxDraftBullets = 4

var errDraft = errors.New("Check the résumé: keep entries, bullets and skills short and in plain text.")

func cleanLine(value string, max int) (string, bool) {
	if !validText(value, max*2) {
		return "", false
	}
	value = strings.Join(strings.Fields(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, value)), " ")
	return value, len(value) <= max
}

// validateDraft bounds a draft from any source and normalizes its spacing.
func validateDraft(d *ResumeDraft) error {
	var ok bool
	if d.Summary, ok = cleanLine(d.Summary, 900); !ok {
		return errDraft
	}
	if len(d.Skills) > 8 {
		return errDraft
	}
	skills := d.Skills[:0]
	for _, group := range d.Skills {
		label, ok1 := cleanLine(group.Label, 60)
		items, ok2 := cleanLine(group.Items, 400)
		if !ok1 || !ok2 {
			return errDraft
		}
		if items != "" {
			skills = append(skills, SkillGroup{label, items})
		}
	}
	d.Skills = skills
	for _, section := range []*[]DraftEntry{&d.Education, &d.Experience, &d.Projects, &d.Leadership, &d.Certifications} {
		if len(*section) > maxDraftEntries {
			return errDraft
		}
		kept := (*section)[:0]
		for _, entry := range *section {
			fields := []*string{&entry.Title, &entry.Organization, &entry.Location, &entry.Dates, &entry.Stack}
			limits := []int{200, 200, 120, 80, 300}
			for i, field := range fields {
				if *field, ok = cleanLine(*field, limits[i]); !ok {
					return errDraft
				}
			}
			if !validLink(entry.URL) || (entry.EvidenceID != "" && !validID.MatchString(entry.EvidenceID)) || len(entry.Bullets) > maxDraftBullets {
				return errDraft
			}
			bullets := entry.Bullets[:0]
			for _, bullet := range entry.Bullets {
				if bullet, ok = cleanLine(strings.TrimLeft(bullet, "•-*· "), 400); !ok {
					return errDraft
				}
				if bullet != "" {
					bullets = append(bullets, bullet)
				}
			}
			entry.Bullets = bullets
			if entry.Title != "" || entry.Organization != "" {
				kept = append(kept, entry)
			}
		}
		*section = kept
	}
	// Lists are never null in JSON, so clients can read them directly.
	if d.Skills == nil {
		d.Skills = []SkillGroup{}
	}
	for _, section := range []*[]DraftEntry{&d.Education, &d.Experience, &d.Projects, &d.Leadership, &d.Certifications} {
		if *section == nil {
			*section = []DraftEntry{}
		}
		for i := range *section {
			if (*section)[i].Bullets == nil {
				(*section)[i].Bullets = []string{}
			}
		}
	}
	if d.Summary == "" && len(d.Skills) == 0 && len(d.Education)+len(d.Experience)+len(d.Projects)+len(d.Leadership)+len(d.Certifications) == 0 {
		return errors.New("The résumé is empty. Select entries to include.")
	}
	return nil
}

// draftFromEvidence lays out profile entries as written, without a model.
func draftFromEvidence(evidence []Evidence) ResumeDraft {
	var d ResumeDraft
	var loose []string
	for _, item := range resumeEducation(evidence) {
		d.Education = appendEntry(d.Education, educationEntry(item, nil))
	}
	for _, item := range evidence {
		lines := detailLines(item.Detail)
		entry := DraftEntry{EvidenceID: item.ID, Title: item.Title, Organization: item.Organization, Dates: item.Dates, URL: item.URL}
		entry.Location = entryLocation(item.Detail)
		for _, line := range lines {
			if _, ok := locationLine(line); ok {
				continue
			}
			if stack, ok := stackLine(line); ok && entry.Stack == "" {
				entry.Stack = stack
				continue
			}
			if len(entry.Bullets) < maxDraftBullets {
				entry.Bullets = append(entry.Bullets, clip(line, 400))
			}
		}
		switch item.Kind {
		case "skill":
			if item.Detail != "" && len(d.Skills) < 8 {
				d.Skills = append(d.Skills, SkillGroup{clip(item.Title, 60), clip(strings.Join(lines, ", "), 400)})
			} else {
				loose = append(loose, item.Title)
			}
		case "experience":
			if isActivity(item) {
				d.Leadership = appendEntry(d.Leadership, entry)
			} else {
				d.Experience = appendEntry(d.Experience, entry)
			}
		case "project":
			d.Projects = appendEntry(d.Projects, entry)
		case "certification":
			entry.Bullets = nil
			d.Certifications = appendEntry(d.Certifications, entry)
		}
	}
	if len(loose) > 0 && len(d.Skills) < 8 {
		d.Skills = append(d.Skills, SkillGroup{"Skills", clip(strings.Join(loose, ", "), 400)})
	}
	newestFirst(d.Experience, time.Now())
	newestFirst(d.Leadership, time.Now())
	return d
}

func appendEntry(entries []DraftEntry, entry DraftEntry) []DraftEntry {
	if len(entries) >= maxDraftEntries {
		return entries
	}
	return append(entries, entry)
}

// detailLines splits entry details into lines without bullet glyphs.
func detailLines(detail string) []string {
	var out []string
	for _, line := range strings.Split(detail, "\n") {
		line = strings.TrimSpace(strings.TrimLeft(strings.TrimSpace(line), "•-*·▪●◦"))
		if line != "" {
			out = append(out, line)
		}
	}
	return out
}

// stackLine recognizes a "Technologies: …" line from imports.
func stackLine(line string) (string, bool) {
	for _, prefix := range []string{"Technologies:", "Tech stack:", "Stack:", "Language:", "Languages:", "Built with:"} {
		if len(line) > len(prefix) && strings.EqualFold(line[:len(prefix)], prefix) {
			return clip(strings.TrimSpace(line[len(prefix):]), 300), true
		}
	}
	return "", false
}

// ---- Document model shared by the PDF and Word renderers ----

type span struct {
	text      string
	bold      bool
	link      string
	underline bool
	blue      bool
}

type blockKind int

const (
	blockName blockKind = iota
	blockContact
	blockHeading
	blockParagraph
	blockEntry
	blockSubline
	blockBullet
	blockGap
)

type block struct {
	kind  blockKind
	spans []span
	right string
	// gap is extra space before the block, in points at body size 10.
	gap float64
}

func displayLink(link string) string {
	link = strings.TrimPrefix(strings.TrimPrefix(link, "https://"), "http://")
	return strings.TrimSuffix(strings.TrimPrefix(link, "www."), "/")
}

func contactBlocks(c Contact) []block {
	var items []span
	add := func(text, link string, email bool) {
		if text = strings.TrimSpace(text); text == "" {
			return
		}
		if len(items) > 0 {
			items = append(items, span{text: " | "})
		}
		items = append(items, span{text: text, link: link, blue: email, underline: email})
	}
	add(c.Location, "", false)
	add(c.Email, "mailto:"+c.Email, true)
	add(c.Phone, "", false)
	for _, link := range []string{c.GitHub, c.LinkedIn, c.Website} {
		if link != "" {
			add(displayLink(link), link, false)
		}
	}
	out := []block{{kind: blockName, spans: []span{{text: c.Name, bold: true}}}}
	if len(items) > 0 {
		out = append(out, block{kind: blockContact, spans: items})
	}
	return out
}

var technical = []string{"language", "framework", "tool", "cloud", "database", "technolog", "librar", "platform", "devops"}

func resumeBlocks(c Contact, d ResumeDraft) []block {
	out := contactBlocks(c)
	heading := func(title string) {
		out = append(out, block{kind: blockHeading, spans: []span{{text: title, bold: true}}, gap: 9})
	}
	entries := func(items []DraftEntry, kind string) {
		for i, entry := range items {
			gap := 2.5
			if i == 0 {
				gap = 0
			}
			var left []span
			right := entry.Dates
			switch kind {
			case "project":
				left = append(left, span{text: entry.Title, bold: true})
				for _, part := range []string{entry.Organization, entry.Stack, entry.Dates} {
					if part != "" {
						left = append(left, span{text: " | " + part})
					}
				}
				right = ""
			case "education":
				left = append(left, span{text: firstNonempty(entry.Organization, entry.Title), bold: true})
				if entry.Location != "" {
					left = append(left, span{text: " | " + entry.Location})
				}
			default:
				left = append(left, span{text: entry.Title, bold: true})
				if entry.Organization != "" {
					left = append(left, span{text: " | " + entry.Organization, bold: true})
				}
				if entry.Location != "" {
					left = append(left, span{text: " | " + entry.Location})
				}
			}
			out = append(out, block{kind: blockEntry, spans: left, right: right, gap: gap})
			switch {
			case kind == "education" && entry.Organization != "" && entry.Title != "":
				sub := []span{{text: entry.Title}}
				if entry.Stack != "" {
					sub = append(sub, span{text: " | " + entry.Stack})
				}
				out = append(out, block{kind: blockSubline, spans: sub})
			case kind == "certification" && entry.Organization == "" && entry.Stack != "":
				out = append(out, block{kind: blockSubline, spans: []span{{text: entry.Stack}}})
			}
			if entry.URL != "" {
				out = append(out, block{kind: blockSubline, spans: []span{{text: displayLink(entry.URL), link: entry.URL}}})
			}
			for _, bullet := range entry.Bullets {
				// Coursework and honors print as labelled lines, as on a
				// student's résumé, rather than as bullets.
				if label, text, ok := labelledBullet(bullet); ok && kind == "education" {
					out = append(out, block{kind: blockSubline, spans: []span{{text: label, bold: true}, {text: text}}})
					continue
				}
				out = append(out, block{kind: blockBullet, spans: []span{{text: bullet}}})
			}
		}
	}
	if d.Summary != "" || len(d.Education) > 0 {
		if d.Summary != "" && len(d.Education) > 0 {
			heading("SUMMARY & EDUCATION")
		} else if d.Summary != "" {
			heading("SUMMARY")
		} else {
			heading("EDUCATION")
		}
		if d.Summary != "" {
			out = append(out, block{kind: blockParagraph, spans: []span{{text: d.Summary}}})
		}
		if len(d.Education) > 0 {
			if d.Summary != "" {
				out = append(out, block{kind: blockGap, gap: 5})
			}
			entries(d.Education, "education")
		}
	}
	if len(d.Skills) > 0 {
		title := "SKILLS"
		for _, group := range d.Skills {
			for _, word := range technical {
				if strings.Contains(strings.ToLower(group.Label), word) {
					title = "TECHNICAL SKILLS"
				}
			}
		}
		heading(title)
		for _, group := range d.Skills {
			var spans []span
			if group.Label != "" {
				spans = append(spans, span{text: group.Label + ": ", bold: true})
			}
			out = append(out, block{kind: blockParagraph, spans: append(spans, span{text: group.Items})})
		}
	}
	// Projects lead for applicants whose work history is short.
	sections := []struct {
		title, kind string
		items       []DraftEntry
	}{{"EXPERIENCE", "experience", d.Experience}, {"PROJECTS", "project", d.Projects}}
	if len(d.Experience) < 2 && len(d.Projects) > len(d.Experience) {
		sections[0], sections[1] = sections[1], sections[0]
	}
	sections = append(sections, struct {
		title, kind string
		items       []DraftEntry
	}{"LEADERSHIP & ACTIVITIES", "experience", d.Leadership}, struct {
		title, kind string
		items       []DraftEntry
	}{"CERTIFICATIONS", "certification", d.Certifications})
	for _, section := range sections {
		if len(section.items) > 0 {
			heading(section.title)
			entries(section.items, section.kind)
		}
	}
	return out
}

func firstNonempty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

// fitResume trims the draft until it fits one page and returns its layout.
func fitResume(c Contact, d ResumeDraft) (*pageLayout, ResumeDraft) {
	for _, size := range []float64{10.5, 10, 9.5} {
		if layout := layoutBlocks(resumeBlocks(c, d), size); layout.fits {
			return layout, d
		}
	}
	for i := 0; i < 200; i++ {
		if !trimDraft(&d) {
			break
		}
		if layout := layoutBlocks(resumeBlocks(c, d), 9.5); layout.fits {
			return layout, d
		}
	}
	return layoutBlocks(resumeBlocks(c, d), 9.5), d
}

// trimDraft removes the least important remaining content: bullets past
// the second, later entries in long sections, further bullets, then extra
// skill groups and the summary.
func trimDraft(d *ResumeDraft) bool {
	sections := []*[]DraftEntry{&d.Certifications, &d.Leadership, &d.Projects, &d.Experience, &d.Education}
	for _, keep := range []int{2, 1} {
		for _, section := range sections {
			for i := len(*section) - 1; i >= 0; i-- {
				if bullets := (*section)[i].Bullets; len(bullets) > keep {
					(*section)[i].Bullets = bullets[:len(bullets)-1]
					return true
				}
			}
		}
		if keep == 2 {
			for _, section := range sections[:4] {
				if len(*section) > 2 {
					*section = (*section)[:len(*section)-1]
					return true
				}
			}
		}
	}
	for _, section := range sections[:4] {
		if len(*section) > 1 {
			*section = (*section)[:len(*section)-1]
			return true
		}
	}
	if len(d.Skills) > 3 {
		d.Skills = d.Skills[:len(d.Skills)-1]
		return true
	}
	if d.Summary != "" {
		d.Summary = ""
		return true
	}
	for _, section := range sections {
		for i := range *section {
			if len((*section)[i].Bullets) > 0 {
				(*section)[i].Bullets = nil
				return true
			}
		}
	}
	return false
}

func buildResume(c Contact, d ResumeDraft, format string) ([]byte, ResumeDraft, error) {
	layout, fitted := fitResume(c, d)
	if format == "pdf" {
		data, err := renderPDF(layout, c.Name+" résumé", c.Name)
		return data, fitted, err
	}
	data, err := renderDOCX(resumeBlocks(c, fitted), layout.size)
	return data, fitted, err
}

func joinNonempty(sep string, values ...string) string {
	out := make([]string, 0, len(values))
	for _, value := range values {
		if value = strings.TrimSpace(value); value != "" {
			out = append(out, value)
		}
	}
	return strings.Join(out, sep)
}

// locationLine recognizes the "Location: …" line imports write.
func locationLine(line string) (string, bool) {
	const prefix = "Location:"
	if len(line) > len(prefix) && strings.EqualFold(line[:len(prefix)], prefix) {
		return clip(strings.TrimSpace(line[len(prefix):]), 100), true
	}
	return "", false
}

func entryLocation(detail string) string {
	for _, line := range detailLines(detail) {
		if place, ok := locationLine(line); ok {
			return place
		}
	}
	return ""
}

var activityPattern = regexp.MustCompile(`(?i)\b(club|society|association|chapter|council|volunteer(ing)?|student government|fraternity|sorority|mentor(ing)?)\b`)

// isActivity tells clubs and volunteering from paid work, for the
// Leadership & Activities section.
func isActivity(item Evidence) bool {
	return activityPattern.MatchString(item.Organization + " " + item.Title)
}
