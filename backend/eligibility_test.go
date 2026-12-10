package main

import (
	"archive/zip"
	"bytes"
	"io"
	"strings"
	"testing"
)

func TestEligibilityCapsFitAndKeepsQuotesGrounded(t *testing.T) {
	app, _ := fixtureApp(t)
	index := decodeTest[Index](t, post(t, app, "/v1/index", map[string]any{"evidence": sampleEvidence}, 200))
	analyze := func(eligibility map[string]string) Analysis {
		return decodeTest[Analysis](t, post(t, app, "/v1/analyze", map[string]any{
			"page": samplePage, "evidence": sampleEvidence, "index": index, "eligibility": eligibility,
		}, 200))
	}
	result := analyze(map[string]string{"location": "Boston, MA", "flexibleLocation": "no", "workAuthorization": "yes", "needsSponsorship": "no"})
	w := result.Job.Workplace
	if w.Arrangement != "hybrid" || w.Sponsorship != "not_offered" || w.Authorization != "unspecified" || w.AuthorizationQuote != "" {
		t.Fatalf("workplace not grounded: %+v", w)
	}
	if result.FitScore != 80 || result.QualificationScore != 80 || len(result.Eligibility) != 3 {
		t.Fatalf("eligible applicant: %+v", result)
	}
	for _, check := range result.Eligibility {
		if check.Status != "fit" {
			t.Fatalf("expected every check to fit: %+v", result.Eligibility)
		}
	}
	result = analyze(map[string]string{"location": "Denver", "flexibleLocation": "no", "workAuthorization": "no", "needsSponsorship": "yes"})
	if result.FitScore != eligibilityCap || result.QualificationScore != 80 {
		t.Fatalf("conflicts must cap the fit score: %+v", result)
	}
	statuses := map[string]string{}
	for _, check := range result.Eligibility {
		statuses[check.Topic] = check.Status
	}
	if statuses["location"] != "conflict" || statuses["sponsorship"] != "conflict" || statuses["authorization"] != "unknown" {
		t.Fatalf("unexpected checks: %+v", result.Eligibility)
	}
	if result := analyze(map[string]string{}); result.FitScore != 80 || result.Eligibility[0].Status != "unknown" {
		t.Fatalf("unanswered questions must not change the score: %+v", result)
	}
	post(t, app, "/v1/analyze", map[string]any{"page": samplePage, "evidence": sampleEvidence, "index": index, "eligibility": map[string]string{"needsSponsorship": "maybe"}}, 400)
}

func TestEligibilityRules(t *testing.T) {
	if !sameCity("Boston, MA · Remote", "boston") || sameCity("New Boston Road, Denver", "Bost") || sameCity("Austin", "") {
		t.Fatal("city comparison must match whole words")
	}
	remote := Job{Location: "Berlin", Workplace: Workplace{Arrangement: "remote", Sponsorship: "offered", Authorization: "unspecified"}}
	checks := checkEligibility(remote, Eligibility{Location: "Lagos", FlexibleLocation: "no", WorkAuthorization: "no", NeedsSponsorship: "yes"})
	for _, check := range checks {
		if check.Status != "fit" {
			t.Fatalf("remote role with sponsorship should suit: %+v", checks)
		}
	}
	unclear := Job{Location: "Berlin", Workplace: Workplace{Arrangement: "unspecified", Sponsorship: "unspecified", Authorization: "unspecified"}}
	if eligibilityConflict(checkEligibility(unclear, Eligibility{Location: "Lagos", FlexibleLocation: "no", WorkAuthorization: "no", NeedsSponsorship: "yes"})) {
		t.Fatal("a posting that says nothing must not be treated as a conflict")
	}
	w := groundWorkplace("Remote within Canada.", Workplace{Arrangement: "remote", ArrangementQuote: "Remote  within canada.", Sponsorship: "offered", SponsorshipQuote: "We sponsor visas.", Authorization: "bogus", AuthorizationQuote: "Remote within Canada."})
	if w.Arrangement != "remote" || w.Sponsorship != "unspecified" || w.Authorization != "unspecified" {
		t.Fatalf("grounding failed: %+v", w)
	}
}

func TestCoverLetterDraftAndDocument(t *testing.T) {
	app, upstream := fixtureApp(t)
	job := map[string]any{"title": "Backend Engineer", "organization": "Northstar", "requirements": []Requirement{{Text: "Go and PostgreSQL", Importance: "required"}}}
	letter := decodeTest[LetterResult](t, post(t, app, "/v1/cover-letter", map[string]any{"job": job, "evidence": sampleEvidence[:2]}, 200))
	if len(letter.Paragraphs) != 2 || letter.Paragraphs[1] != "At North & Oak I built Go systems with PostgreSQL." {
		t.Fatalf("unexpected letter: %+v", letter.Paragraphs)
	}
	if letter.StyleScore != -1 {
		t.Fatal("a letter without a writing sample has no style score")
	}
	calls := upstream.calls.Load()
	edited := append(letter.Paragraphs, "I would welcome a conversation.")
	document := post(t, app, "/v1/cover-letter/document", map[string]any{"contact": sampleContact, "job": job, "paragraphs": edited}, 200)
	if upstream.calls.Load() != calls {
		t.Fatal("the letter document must be built offline")
	}
	archive, err := zip.NewReader(bytes.NewReader(document), int64(len(document)))
	if err != nil {
		t.Fatal(err)
	}
	var body string
	for _, file := range archive.File {
		if file.Name == "word/document.xml" {
			part, _ := file.Open()
			data, _ := io.ReadAll(part)
			body = string(data)
		}
	}
	for _, text := range []string{"Zoë Example", "Dear Northstar Hiring Team,", "North &amp; Oak", "I would welcome a conversation.", "Sincerely,"} {
		if !strings.Contains(body, text) {
			t.Fatalf("cover letter is missing %q", text)
		}
	}
	tooLong := []string{strings.Repeat("a", maxLetterParagraph+1)}
	post(t, app, "/v1/cover-letter/document", map[string]any{"contact": sampleContact, "job": job, "paragraphs": tooLong}, 400)
	post(t, app, "/v1/cover-letter/document", map[string]any{"contact": sampleContact, "job": job, "paragraphs": []string{" "}}, 400)
	post(t, app, "/v1/cover-letter", map[string]any{"job": map[string]any{"title": ""}, "evidence": sampleEvidence}, 400)
}
