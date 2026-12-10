package main

import (
	"bytes"
	"compress/zlib"
	"fmt"
	"strings"
	"testing"
	"time"
)

var draftContact = Contact{Name: "Zoë Example", Email: "applicant@example.test", Phone: "+1 555 123 4567", Location: "Boston, MA", GitHub: "https://github.com/example"}

func fullDraft(entries, bullets int) ResumeDraft {
	d := ResumeDraft{
		Summary:   "Backend engineer who builds Go services and data pipelines on PostgreSQL.",
		Education: []DraftEntry{{Title: "B.S. in Computer Science", Organization: "Example University", Dates: "2022"}},
		Skills:    []SkillGroup{{"Languages", "Go, Python, SQL"}, {"Tools", "Docker, Git"}},
	}
	for i := 0; i < entries; i++ {
		var lines []string
		for j := 0; j < bullets; j++ {
			lines = append(lines, fmt.Sprintf("Built service %d.%d that moves events between queues and keeps an audit trail for every change made.", i, j))
		}
		d.Experience = append(d.Experience, DraftEntry{Title: fmt.Sprintf("Engineer %d", i), Organization: "North & Oak", Dates: "2020 – 2024", Bullets: lines})
		d.Projects = append(d.Projects, DraftEntry{Title: fmt.Sprintf("Project %d", i), Stack: "Go, Redis", URL: "https://github.com/example/p", Bullets: lines})
	}
	return d
}

func TestResumePDFRoundTripsAndFitsOnePage(t *testing.T) {
	d := fullDraft(2, 2)
	if err := validateDraft(&d); err != nil {
		t.Fatal(err)
	}
	data, fitted, err := buildResume(draftContact, d, "pdf")
	if err != nil {
		t.Fatal(err)
	}
	if len(fitted.Experience) != 2 || len(fitted.Experience[0].Bullets) != 2 {
		t.Fatal("a short résumé must not be trimmed")
	}
	text, err := extractPDF(data)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"Zoë Example", "Boston, MA | applicant@example.test", "SUMMARY & EDUCATION", "Engineer 0 | North & Oak | 2020 – 2024", "Project 1 | Go, Redis", "• Built service 1.1 that moves events"} {
		if !strings.Contains(text, want) {
			t.Fatalf("PDF text lacks %q:\n%s", want, text)
		}
	}
	long := fullDraft(8, 4)
	if err := validateDraft(&long); err != nil {
		t.Fatal(err)
	}
	layout, fitted := fitResume(draftContact, long)
	if !layout.fits || len(fitted.Experience)+len(fitted.Projects) >= 16 || len(fitted.Experience[0].Bullets) < 2 || len(fitted.Education) != 1 {
		t.Fatalf("an overlong résumé must be trimmed to one page, keeping education: fits=%v entries=%d", layout.fits, len(fitted.Experience))
	}
	if document, _, err := buildResume(draftContact, long, "docx"); err != nil || !bytes.HasPrefix(document, []byte("PK")) {
		t.Fatal("Word résumé not built")
	}
	bad := fullDraft(1, 1)
	bad.Experience[0].Bullets = []string{strings.Repeat("x", 500)}
	if validateDraft(&bad) == nil {
		t.Fatal("an overlong bullet must be refused")
	}
	bad = fullDraft(9, 1)
	if validateDraft(&bad) == nil {
		t.Fatal("too many entries must be refused")
	}
}

// A PDF laid out the way word processors write it: a Type0 font with a
// ToUnicode map, compressed content and text drawn in kerned pieces.
func TestPDFReadsCompositeFonts(t *testing.T) {
	var content bytes.Buffer
	writer := zlib.NewWriter(&content)
	fmt.Fprint(writer, "BT /F1 11 Tf 1 0 0 1 72 700 Tm [<00010002>-30<0003>]TJ 40 0 Td <0004>Tj ET\nBT /F1 11 Tf 72 680 Td <0003000100020004>Tj ET")
	writer.Close()
	cmap := "/CIDInit /ProcSet findresource begin 12 dict begin begincmap 2 beginbfchar <0001> <0047> <0002> <006F> endbfchar 1 beginbfrange <0003> <0004> <0072> endbfrange endcmap end end"
	objects := []string{
		"<< /Type /Catalog /Pages 2 0 R >>",
		"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
		"<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
		"<< /Type /Font /Subtype /Type0 /BaseFont /Arial /Encoding /Identity-H /DescendantFonts [6 0 R] /ToUnicode 7 0 R >>",
		fmt.Sprintf("<< /Length %d /Filter /FlateDecode >>\nstream\n%s\nendstream", content.Len(), content.String()),
		"<< /Type /Font /Subtype /CIDFontType2 /DW 1000 /W [1 [722 556] 3 4 333] >>",
		fmt.Sprintf("<< /Length %d >>\nstream\n%s\nendstream", len(cmap), cmap),
	}
	var pdf bytes.Buffer
	pdf.WriteString("%PDF-1.7\n")
	for i, object := range objects {
		fmt.Fprintf(&pdf, "%d 0 obj\n%s\nendobj\n", i+1, object)
	}
	pdf.WriteString("trailer\n<< /Root 1 0 R >>\n%%EOF\n")
	f, err := parsePDF(pdf.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	text := joinRuns(f.pageRuns(f.pages()[0]))
	if text != "Gor s\nrGos" {
		t.Fatalf("unexpected text %q", text)
	}
	if _, err := extractPDF([]byte("%PDF-1.4\ntrailer << /Encrypt 3 0 R >>")); err == nil {
		t.Fatal("an encrypted or empty PDF must be refused")
	}
}

func TestResumeImportReadsPDF(t *testing.T) {
	app, _ := fixtureApp(t)
	contact := Contact{Name: "Avery Example", Email: "resume@fixture.test"}
	draft := ResumeDraft{Experience: []DraftEntry{{Title: "Data Analyst", Organization: "River Works", Dates: "2023–2025"}}, Skills: []SkillGroup{{"Skills", "SQL, Google Sheets"}}}
	data, _, err := buildResume(contact, draft, "pdf")
	if err != nil {
		t.Fatal(err)
	}
	result := decodeTest[resumeSuggestions](t, post(t, app, "/v1/import/resume", map[string][]byte{"document": data}, 200))
	if result.Name != "Avery Example" || result.Email != "resume@fixture.test" || !strings.Contains(result.Text, "Data Analyst | River Works") {
		t.Fatalf("PDF résumé not read: %+v", result)
	}
	post(t, app, "/v1/import/resume", map[string][]byte{"document": []byte("%PDF-1.4 nothing here")}, 400)
}

func TestGroundResumeKeepsSeparateDetailSpans(t *testing.T) {
	text := "Jo Doe\njo@example.com | (555) 010-2000 | github.com/jodoe\nWeb Intern | Bridges | Remote Jun 2025 - Sep 2025\n• Fixed issues in a Next.js codebase.\n• Shipped requested\nchanges each week.\nLanguages: Go, SQL"
	var candidate importCandidate
	candidate.Name, candidate.Email, candidate.Phone, candidate.GitHub, candidate.LinkedIn = "Jo Doe", "jo@example.com", "(555) 010-2000", "github.com/jodoe", "linkedin.com/in/someone-else"
	candidate.Evidence = append(candidate.Evidence, struct {
		Kind, Title, Organization, Location, Dates, URL, Stack string
		Details                                                []string
		Detail                                                 string
	}{Kind: "experience", Title: "Web Intern", Organization: "Bridges", Dates: "Remote Jun 2025 - Sep 2025", Details: []string{"• Fixed issues in a Next.js codebase.", "Shipped requested changes each week.", "Led a team of 40."}})
	candidate.Evidence = append(candidate.Evidence, struct {
		Kind, Title, Organization, Location, Dates, URL, Stack string
		Details                                                []string
		Detail                                                 string
	}{Kind: "skill", Title: "Languages", Details: []string{"Go, SQL"}})
	out := groundResume(text, candidate)
	if out.GitHub != "https://github.com/jodoe" || out.LinkedIn != "" || out.Phone != "(555) 010-2000" {
		t.Fatalf("contact: %+v", out)
	}
	if len(out.Evidence) != 2 || out.Evidence[0].Detail != "Location: Remote\nFixed issues in a Next.js codebase.\nShipped requested changes each week." || out.Evidence[0].Dates != "Jun 2025 - Sep 2025" || out.Evidence[1].Detail != "Go, SQL" {
		t.Fatalf("details: %+v", out.Evidence)
	}
}

func TestResumeDraftKeepsOnlySupportedFacts(t *testing.T) {
	app, upstream := fixtureApp(t)
	job := map[string]any{"title": "Backend Engineer", "organization": "Northstar", "requirements": []Requirement{{Text: "Go and PostgreSQL", Importance: "required"}}}
	result := decodeTest[struct {
		Draft ResumeDraft
		Notes []string
	}](t, post(t, app, "/v1/resume/draft", map[string]any{"job": job, "evidence": sampleEvidence, "contact": sampleContact}, 200))
	d := result.Draft
	if upstream.calls.Load() != 2 {
		t.Fatalf("expected a corrected second draft, got %d calls", upstream.calls.Load())
	}
	if len(d.Experience) != 1 || d.Experience[0].Title != "Platform Engineer" || d.Experience[0].Organization != "North & Oak" ||
		d.Experience[0].Stack != "Go, PostgreSQL" || len(d.Experience[0].Bullets) != 1 || d.Experience[0].Bullets[0] != "Built Go services backed by PostgreSQL." {
		t.Fatalf("experience: %+v", d.Experience)
	}
	if len(d.Projects) != 1 || len(d.Education) != 1 || d.Education[0].Title != "Bachelor of Music" || len(d.Skills) != 1 || d.Skills[0].Items != "Go" {
		t.Fatalf("draft: %+v", d)
	}
	pdf := post(t, app, "/v1/resume", map[string]any{"contact": sampleContact, "draft": d, "format": "pdf"}, 200)
	if !bytes.HasPrefix(pdf, []byte("%PDF-")) {
		t.Fatal("PDF résumé not rendered")
	}
	post(t, app, "/v1/resume", map[string]any{"contact": sampleContact, "draft": d, "format": "rtf"}, 400)
}

const styleSample = "To be honest, I like building small tools. I like building small tools. Most of them start because something annoys me. " +
	"I write the first version fast, then I rewrite it once I understand the problem. I don't use big words when small ones work. "

func TestWritingStyleAndLetterReview(t *testing.T) {
	app, upstream := fixtureApp(t)
	post(t, app, "/v1/style", map[string]string{"sample": "Too short to describe."}, 400)
	if upstream.calls.Load() != 0 {
		t.Fatal("a short sample reached the provider")
	}
	sample := strings.Repeat(styleSample, 3)
	style := decodeTest[WritingStyle](t, post(t, app, "/v1/style", map[string]string{"sample": sample}, 200))
	if len(style.Phrases) != 1 || len(style.Excerpts) != 1 || style.Metrics.Words < 100 || style.Metrics.Contractions == 0 || style.Metrics.Dashes != 0 {
		t.Fatalf("style not grounded: %+v", style)
	}
	if issues := styleIssues("I am passionate about queues — and thrilled to apply!", &style); len(issues) < 3 {
		t.Fatalf("machine phrasing not flagged: %v", issues)
	}
	if issues := styleIssues("To be honest, I like building small tools.", &style); len(issues) != 0 {
		t.Fatalf("the author's own words flagged: %v", issues)
	}
	job := map[string]any{"title": "Backend Engineer", "organization": "Northstar", "requirements": []Requirement{}}
	letter := decodeTest[LetterResult](t, post(t, app, "/v1/cover-letter", map[string]any{"job": job, "evidence": sampleEvidence[:2], "style": style}, 200))
	if letter.StyleScore != 82 || len(letter.Paragraphs) != 2 || strings.Contains(strings.Join(letter.Paragraphs, " "), "Google") || len(letter.Notes) == 0 {
		t.Fatalf("letter review: %+v", letter)
	}
	broken := style
	broken.Traits = make([]string, 20)
	post(t, app, "/v1/cover-letter", map[string]any{"job": job, "evidence": sampleEvidence[:2], "style": broken}, 400)
	data, err := buildCoverLetter(sampleContact, LetterJob{Title: "Backend Engineer", Organization: "Northstar"}, letter.Paragraphs, time.Date(2026, 1, 2, 0, 0, 0, 0, time.UTC), "pdf")
	if err != nil {
		t.Fatal(err)
	}
	if text, _ := extractPDF(data); !strings.Contains(text, "Dear Northstar Hiring Team,") || !strings.Contains(text, "January 2, 2026") {
		t.Fatalf("letter PDF: %s", text)
	}
}

func TestGitHubImportReadsReadmes(t *testing.T) {
	app, _ := fixtureApp(t)
	repos := decodeTest[[]Evidence](t, post(t, app, "/v1/import/github", map[string]string{"handle": "example"}, 200))
	if len(repos) != 1 || !strings.Contains(repos[0].Detail, "Redis queue") || !strings.Contains(repos[0].Detail, "Technologies: Go, Redis\n") ||
		strings.Contains(repos[0].Detail, "Rust") || strings.Contains(repos[0].Detail, "10,000") {
		t.Fatalf("README summary not grounded: %q", repos[0].Detail)
	}
}

func TestLinkedInSkillsAreGrouped(t *testing.T) {
	items, err := importLinkedIn("Skills.csv", "Name\nGo\nPostgreSQL\nGo\n")
	if err != nil || len(items) != 1 || items[0].Kind != "skill" || items[0].Detail != "Go, PostgreSQL" {
		t.Fatalf("skills: %+v %v", items, err)
	}
}

func TestSplitDatesAndActivities(t *testing.T) {
	for value, want := range map[string][2]string{
		"Remote Jun 2025 - Sep 2025":               {"Jun 2025 - Sep 2025", "Remote"},
		"| Brooklyn College Augest 2026 - Present": {"Augest 2026 - Present", "Brooklyn College"},
		"2023 – 2025":                              {"2023 – 2025", ""},
		"Expected Jun 2029":                        {"Expected Jun 2029", ""},
	} {
		if dates, place := splitDates(value); dates != want[0] || place != want[1] {
			t.Errorf("%q: %q %q", value, dates, place)
		}
	}
	d := draftFromEvidence([]Evidence{
		{ID: "a", Kind: "experience", Title: "Web Developer", Organization: "Computer Science Club", Detail: "Location: Brooklyn College\nRan weekly problem sessions."},
		{ID: "b", Kind: "experience", Title: "Intern", Organization: "Bridges"},
	})
	if len(d.Leadership) != 1 || d.Leadership[0].Location != "Brooklyn College" || d.Leadership[0].Bullets[0] != "Ran weekly problem sessions." || len(d.Experience) != 1 {
		t.Fatalf("%+v", d)
	}
}
