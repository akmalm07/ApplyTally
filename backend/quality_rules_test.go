package main

import (
	"archive/zip"
	"bytes"
	"io"
	"strings"
	"testing"
	"time"
)

var rulesNow = time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC)

func TestFactCheckMatchesWholeNumbersAndNames(t *testing.T) {
	for _, c := range []struct {
		term, source string
		want         bool
	}{
		{"5", "a team of 15", false}, {"5", "5 engineers", true}, {"20", "2022 - Present", false}, {"200", "1,200 stars", false}, {"200", "served 200, then more", true},
		{"1,200", "1,200 GitHub stars", true}, {"5", "2.5 million", false}, {"2.5", "2.5 million", true}, {"30", "cut costs 30%", true}, {"300", "300+ users", true},
		{"C", "C++, C# and Go", false}, {"C", "C, C++", true}, {"C++", "C++, C#", true}, {"C#", "C# and .NET", true}, {"Go", "Go, SQL", true}, {"40", "in 40.", true},
	} {
		if got := containsWord(c.source, c.term); got != c.want {
			t.Errorf("%q in %q = %v", c.term, c.source, got)
		}
	}
	if got := unsupportedTerms("PostgreSQL tuning for payments.", "Tuned payments."); len(got) != 1 {
		t.Errorf("a technology that opens a sentence must be checked: %v", got)
	}
	if got := unsupportedTerms("Tuned queries.", "queries"); len(got) != 0 {
		t.Errorf("an ordinary first word is not a claim: %v", got)
	}
}

func TestDatesAndTenureFacts(t *testing.T) {
	items := []Evidence{
		{ID: "a", Kind: "experience", Title: "ICU Nurse", Organization: "Sample Hospital", Dates: "2019 - Present"},
		{ID: "b", Kind: "experience", Title: "Nurse", Organization: "Mock Clinic", Dates: "Jan 2016 - Jan 2020"},
		{ID: "c", Kind: "experience", Title: "Volunteer Medic", Organization: "Marathon", Dates: "2010 - 2014"},
		{ID: "d", Kind: "experience", Title: "Speaker", Dates: "2020"},
		{ID: "e", Kind: "education", Title: "BSN", Organization: "Example College", Dates: "2012 - 2016"},
	}
	facts := strings.Join(applicantFacts(items, rulesNow), "\n")
	for _, want := range []string{"Completed BSN at Example College in 2016.", "ICU Nurse at Sample Hospital: 2019 - Present, current role, so far about 7 years and 11 months.",
		"Nurse at Mock Clinic: Jan 2016 - Jan 2020, lasted about 4 years.", "Volunteer Medic at Marathon (activity or volunteering)", "All paid roles together cover about 10 years and 11 months"} {
		if !strings.Contains(facts, want) {
			t.Errorf("missing %q in\n%s", want, facts)
		}
	}
	if strings.Contains(facts, "June") || strings.Contains(facts, "Speaker") {
		t.Errorf("facts claim more than the dates say:\n%s", facts)
	}
	entries := []DraftEntry{{Title: "old", Dates: "2010 - 2012"}, {Title: "undated"}, {Title: "now", Dates: "Mar 2021 – Present"}, {Title: "recent", Dates: "2013–2020"}}
	newestFirst(entries, rulesNow)
	if entries[0].Title != "now" || entries[1].Title != "recent" || entries[2].Title != "old" || entries[3].Title != "undated" {
		t.Errorf("order: %+v", entries)
	}
}

func TestFitExcerptKeepsRelevantLines(t *testing.T) {
	item := Evidence{Title: "Engineer", Organization: "Example", Dates: "2020 - 2024", Detail: strings.Repeat("Attended meetings and wrote notes for the wider office group.\n", 12) + "Ran Kubernetes clusters in production."}
	got := fitExcerpt(item, map[string]bool{"kubernete": true, "production": true}, 400)
	if len(got) > 400 || !strings.Contains(got, "Ran Kubernetes") || !strings.HasPrefix(got, "Engineer · Example · 2020 - 2024") {
		t.Fatalf("%d %q", len(got), got)
	}
	if got := fitExcerpt(Evidence{Title: "T", Detail: strings.Repeat("x", 900)}, nil, 400); len(got) > 400 || len(got) < 300 {
		t.Fatalf("one long line must still be clipped: %d", len(got))
	}
}

func TestLinkedInKeepsJobLocation(t *testing.T) {
	items, err := importLinkedIn("Positions.csv", "Company Name,Title,Description,Location,Started On,Finished On\nAcme,Engineer,Built things,\"Boston, MA\",Jan 2020,\n")
	if err != nil || len(items) != 1 || items[0].Detail != "Location: Boston, MA\nBuilt things" {
		t.Fatalf("%+v %v", items, err)
	}
	if d := draftFromEvidence(items); d.Experience[0].Location != "Boston, MA" || len(d.Experience[0].Bullets) != 1 {
		t.Fatalf("%+v", d.Experience)
	}
}

func TestPluralsMatch(t *testing.T) {
	if got := strings.Join(terms("REST APIs, libraries, nurses, AWS, class, status, C++"), " "); got != "rest api library nurse aws class status c++" {
		t.Fatal(got)
	}
}

func TestSameCityChecksState(t *testing.T) {
	for _, c := range []struct {
		job, applicant string
		want           bool
	}{{"Portland, ME", "Portland, OR", false}, {"New York, NY", "York, PA", false}, {"Austin, TX", "Austin, TX", true}, {"Portland or remote", "Portland, OR", true},
		{"Boston, Massachusetts", "Boston, MA", true}, {"Portland, ME; Portland, OR", "Portland, OR", true}} {
		if got := sameCity(c.job, c.applicant); got != c.want {
			t.Errorf("%q vs %q = %v", c.job, c.applicant, got)
		}
	}
}

func TestDraftSummaryAndSkillsStayOnTopic(t *testing.T) {
	items := []Evidence{
		{ID: "a", Kind: "experience", Title: "Barista", Organization: "Corner Cafe", Dates: "2024 - 2026", Detail: "Made drinks and handled the register."},
		{ID: "e", Kind: "education", Title: "B.S. in Biology", Organization: "Example College", Dates: "2023"},
		{ID: "s", Kind: "skill", Title: "Excel"},
	}
	var out draftOutput
	out.Summary = "Barista with a B.S. in Biology who handled the register at Corner Cafe. Led 40 people at Google. No clinical nursing experience is present in the provided evidence."
	for _, group := range [][]string{{"Experience", "register"}, {"Education", "Biology"}, {"Tools", "Excel", "Barista", "Corner Cafe", "Made drinks and handled the register"}} {
		out.Skills = append(out.Skills, struct {
			Label string   `json:"label"`
			Items []string `json:"items"`
		}{group[0], group[1:]})
	}
	draft, rejected, _ := groundDraft(out, items, nil)
	if draft.Summary != "Barista with a B.S. in Biology who handled the register at Corner Cafe." || len(rejected) == 0 {
		t.Fatalf("summary %q rejected %v", draft.Summary, rejected)
	}
	if len(draft.Skills) != 1 || draft.Skills[0] != (SkillGroup{"Tools", "Excel"}) {
		t.Fatalf("skills %+v", draft.Skills)
	}
	if got := selfReference("Nurse who provided evidence-based care to patients.", "nurse"); len(got) != 0 {
		t.Fatalf("ordinary wording flagged: %v", got)
	}
}

func TestWordUsesTheMeasuredLineHeights(t *testing.T) {
	document, _, err := buildResume(draftContact, fullDraft(2, 2), "docx")
	if err != nil {
		t.Fatal(err)
	}
	archive, err := zip.NewReader(bytes.NewReader(document), int64(len(document)))
	if err != nil {
		t.Fatal(err)
	}
	part, err := archive.Open("word/document.xml")
	if err != nil {
		t.Fatal(err)
	}
	defer part.Close()
	data, _ := io.ReadAll(part)
	text := string(data)
	if strings.Contains(text, `w:lineRule="auto"`) || strings.Count(text, "<w:spacing") != strings.Count(text, `w:lineRule="exact"`) {
		t.Fatal("every Word paragraph needs an exact line height, or a full page spills onto a second")
	}
}

func TestCurrentRolesKeepPresentTense(t *testing.T) {
	detail := "Teach math to 130 students.\nClose the books monthly.\nPlan lessons.\nRaised scores from 52% to 67%."
	for bullet, want := range map[string]string{
		"Taught math to 130 students.": "Teach math to 130 students.", "Closed the books monthly.": "Close the books monthly.", "Planned lessons.": "Plan lessons.",
		"Raised scores from 52% to 67%.": "Raised scores from 52% to 67%.", "Designed lessons.": "Designed lessons.",
		"Planned lessons and closed the books monthly.": "Plan lessons and close the books monthly.",
	} {
		if got := keepPresentTense(bullet, detail); got != want {
			t.Errorf("%q became %q", bullet, got)
		}
	}
}
