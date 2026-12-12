package main

import (
	"strings"
	"testing"
	"time"
)

var syntheticEducation = []Evidence{
	{ID: "c", Kind: "education", Title: "B.S. in Computer Science", Organization: "Example College", Dates: "Expected Jun 2029",
		Detail: "Location: Springfield, IL\nGPA: 3.7/4.0\nRelevant coursework: Data Structures, Discrete Mathematics, Databases\nHonors: Dean's List (Fall 2025); Hackathon finalist"},
	{ID: "h", Kind: "education", Title: "High School Diploma", Organization: "Springfield High School", Dates: "Jun 2025", Detail: "Level: High school\nGPA: 3.9"},
	{ID: "p", Kind: "project", Title: "Queue worker", Detail: "Built a Go service."},
}

func TestEducationFields(t *testing.T) {
	e := educationOf(syntheticEducation[0])
	if e.HighSchool || e.GPA != "3.7/4.0" || e.Location != "Springfield, IL" || len(e.Coursework) != 3 || len(e.Honors) != 2 || e.Honors[0] != "Dean's List (Fall 2025)" {
		t.Fatalf("%+v", e)
	}
	if !educationOf(syntheticEducation[1]).HighSchool {
		t.Fatal("high school not recognized")
	}
	if educationOf(Evidence{Kind: "education", Title: "Diploma in Nursing", Organization: "Example University"}).HighSchool {
		t.Fatal("a university diploma is not high school")
	}
	now := time.Date(2026, 12, 11, 0, 0, 0, 0, time.UTC)
	for dates, want := range map[string]string{"Expected Jun 2029": "2029-06 true", "Aug 2021 – May 2025": "2025-05 false", "Augest 2026 - 2030": "2030-06 true", "05/2027": "2027-05 true", "Fall 2024": "2024-12 false"} {
		when, expected, ok := graduation(dates, now)
		if got := when.Format("2006-01") + " " + map[bool]string{true: "true", false: "false"}[expected]; !ok || got != want {
			t.Errorf("%q: %s", dates, got)
		}
	}
	if _, _, ok := graduation("Sep 2025 - Present", now); ok {
		t.Error("a current role has no graduation")
	}
}

func TestApplicantFacts(t *testing.T) {
	facts := strings.Join(applicantFacts(syntheticEducation, time.Date(2026, 12, 11, 0, 0, 0, 0, time.UTC)), "\n")
	for _, want := range []string{
		"current student working toward B.S. in Computer Science at Example College, expected to graduate in June 2029 (class of 2029), about 2 years and 6 months from now; the degree is not yet completed.",
		"Current year in school: likely sophomore (inferred from the graduation date).",
		"Summers available for internships before graduating: 2027, 2028.",
		"College GPA: 3.7/4.0.",
		"College coursework: Data Structures, Discrete Mathematics, Databases.",
		"College honors and awards: Dean's List (Fall 2025); Hackathon finalist.",
		"Graduated from high school (Springfield High School) in June 2025.",
		"High school GPA: 3.9.",
	} {
		if !strings.Contains(facts, want) {
			t.Errorf("missing %q in\n%s", want, facts)
		}
	}
	stated := syntheticEducation[0]
	stated.Detail += "\nYear: Freshman"
	if facts := strings.Join(applicantFacts([]Evidence{stated}, time.Date(2026, 12, 11, 0, 0, 0, 0, time.UTC)), "\n"); !strings.Contains(facts, "Current year in school: freshman (stated).") || strings.Contains(facts, "likely") {
		t.Errorf("a stated year wins: %s", facts)
	}
	if facts := applicantFacts(syntheticEducation[2:], time.Now()); len(facts) != 0 {
		t.Errorf("no education, no facts: %v", facts)
	}
}

func TestResumeEducationBlock(t *testing.T) {
	d := draftFromEvidence(syntheticEducation)
	if len(d.Education) != 1 || d.Education[0].Organization != "Example College" || d.Education[0].Stack != "GPA: 3.7/4.0" || d.Education[0].Location != "Springfield, IL" ||
		strings.Join(d.Education[0].Bullets, "|") != "Relevant Coursework: Data Structures, Discrete Mathematics, Databases|Honors: Dean's List (Fall 2025); Hackathon finalist" {
		t.Fatalf("high school is left off when there is college: %+v", d.Education)
	}
	data, _, err := buildResume(Contact{Name: "Avery Example", Email: "avery@example.test"}, d, "pdf")
	if err != nil {
		t.Fatal(err)
	}
	text, err := extractPDF(data)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"Example College | Springfield, IL | Expected Jun 2029", "B.S. in Computer Science | GPA: 3.7/4.0", "Relevant Coursework: Data Structures"} {
		if !strings.Contains(text, want) {
			t.Errorf("PDF lacks %q:\n%s", want, text)
		}
	}
	if only := draftFromEvidence(syntheticEducation[1:]); len(only.Education) != 1 || only.Education[0].Organization != "Springfield High School" {
		t.Fatalf("high school shows without college: %+v", only.Education)
	}
	// The model picks the job's courses; unknown courses are dropped.
	var output draftOutput
	output.Entries = append(output.Entries, struct {
		EvidenceID string   `json:"evidenceId"`
		Section    string   `json:"section"`
		Stack      []string `json:"stack"`
		Coursework []string `json:"coursework"`
		Bullets    []string `json:"bullets"`
	}{EvidenceID: "c", Section: "education", Coursework: []string{"databases", "Quantum Computing"}, Bullets: []string{"Top of the class."}})
	draft, _, _ := groundDraft(output, syntheticEducation, nil)
	if len(draft.Education) != 1 || draft.Education[0].Bullets[0] != "Relevant Coursework: Databases" || len(draft.Education[0].Bullets) != 2 {
		t.Fatalf("%+v", draft.Education)
	}
}
