package main

import (
	"strings"
	"testing"
)

const sampleResume = "Avery Example\nresume@fixture.test\nData Analyst\nRiver Works\n2023–2025\nSkills: SQL, Google Sheets."

func TestResumeImportGroundsAndDeduplicatesSuggestions(t *testing.T) {
	app, fixture := fixtureApp(t)
	suggestions := decodeTest[resumeSuggestions](t, post(t, app, "/v1/import/resume", map[string]string{"text": sampleResume}, 200))
	if suggestions.Name != "Avery Example" || suggestions.Email != "resume@fixture.test" || len(suggestions.Evidence) != 2 {
		t.Fatalf("unexpected suggestions: %+v", suggestions)
	}
	if role := suggestions.Evidence[0]; role.Source != "resume" || role.Title != "Data Analyst" || role.Organization != "River Works" || role.Dates != "2023–2025" || role.Detail != "" {
		t.Fatalf("unsupported work claims reached the draft: %+v", role)
	}
	if suggestions.Evidence[1].Title != "SQL" {
		t.Fatal("unsupported skill or duplicate reached the draft")
	}
	if fixture.calls.Load() != 1 {
		t.Fatal("expected exactly one model call")
	}
}

func TestResumeImportsWordAndRejectsBadInput(t *testing.T) {
	app, fixture := fixtureApp(t)
	for _, request := range []map[string]any{
		{"text": ""},
		{"text": strings.Repeat("a", maxResumeText+1)},
		{"document": []byte("invalid zip")},
		{"text": sampleResume, "document": []byte("invalid zip")},
	} {
		post(t, app, "/v1/import/resume", request, 400)
	}
	if fixture.calls.Load() != 0 {
		t.Fatal("invalid input reached provider")
	}
	contact := Contact{Name: "Avery Example", Email: "resume@fixture.test"}
	items := []Evidence{{Title: "Data Analyst", Kind: "experience", Organization: "River Works", Dates: "2023–2025"}, {Title: "SQL", Kind: "skill"}}
	document, _, err := buildResume(contact, draftFromEvidence(items), "docx")
	if err != nil {
		t.Fatal(err)
	}
	response := decodeTest[resumeSuggestions](t, post(t, app, "/v1/import/resume", map[string][]byte{"document": document}, 200))
	if response.Name != contact.Name || response.Email != contact.Email || len(response.Evidence) != 2 {
		t.Fatalf("could not round trip Word résumé: %+v", response)
	}
	fixture.mode.Store(3)
	post(t, app, "/v1/import/resume", map[string]string{"text": sampleResume}, 502)
}
