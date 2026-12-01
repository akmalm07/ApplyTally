package main

import (
	"slices"
	"testing"
)

func TestAnalyzeRanksSavedResumesAndLooksForBetterEvidence(t *testing.T) {
	app, fixture := fixtureApp(t)
	index := decodeTest[Index](t, post(t, app, "/v1/index", map[string]any{"evidence": sampleEvidence}, 200))
	versions := []ResumeCandidate{
		{ID: "analytics", Evidence: []Evidence{{ID: "sql", Kind: "skill", Source: "manual", Title: "SQL"}}},
		{ID: "systems", Evidence: []Evidence{{ID: "events", Kind: "project", Source: "resume", Title: "Event-driven architecture"}}},
	}
	input := map[string]any{"page": samplePage, "evidence": sampleEvidence, "index": index, "resumes": versions}
	result := decodeTest[Analysis](t, post(t, app, "/v1/analyze", input, 200))
	best := result.Resume
	if best == nil || best.BestID != "systems" || best.Coverage != 40 || !best.NeedsTailoring {
		t.Fatalf("unexpected recommendation: %+v", best)
	}
	if !slices.Contains(best.Tailored, sampleEvidence[0]) || !slices.Contains(best.Tailored, versions[1].Evidence[0]) ||
		slices.Contains(best.Tailored, sampleEvidence[2]) {
		t.Fatalf("unexpected tailored evidence: %+v", best.Tailored)
	}
	if fixture.calls.Load() != 4 {
		t.Fatal("version ranking should share the existing embedding batch")
	}

	versions = append(versions, ResumeCandidate{ID: "strong", Evidence: best.Tailored})
	input["resumes"] = versions
	result = decodeTest[Analysis](t, post(t, app, "/v1/analyze", input, 200))
	if result.Resume.BestID != "strong" || result.Resume.Coverage < 70 || result.Resume.NeedsTailoring || len(result.Resume.Tailored) != 0 {
		t.Fatalf("strong existing version should be reused: %+v", result.Resume)
	}
}

func TestResumeSimilarityWithoutExactWords(t *testing.T) {
	job := Job{Requirements: []Requirement{{Text: "event-driven architecture", Importance: "required"}}}
	items := []ResumeCandidate{
		{ID: "one", Evidence: []Evidence{{ID: "one", Title: "Piano"}}},
		{ID: "two", Evidence: []Evidence{{ID: "two", Title: "Asynchronous message processing"}}},
	}
	texts := []string{items[0].text(), items[1].text()}
	result := recommendResume(job, items, texts, [][]float64{vec(3), vec(1)}, [][]float64{vec(1)}, nil)
	if result.BestID != "two" || result.NeedsTailoring {
		t.Fatalf("expected semantic match: %+v", result)
	}
}

func TestResumeComparisonRejectsInvalidLibraryAndEmptyRewrites(t *testing.T) {
	app, fixture := fixtureApp(t)
	index := decodeTest[Index](t, post(t, app, "/v1/index", map[string]any{"evidence": sampleEvidence}, 200))
	version := ResumeCandidate{ID: "duplicate", Evidence: sampleEvidence}
	post(t, app, "/v1/analyze", map[string]any{"page": samplePage, "evidence": sampleEvidence, "index": index, "resumes": []ResumeCandidate{version, version}}, 400)
	if fixture.calls.Load() != 1 {
		t.Fatal("invalid library reached provider")
	}
	result := tailorVersion(Job{Requirements: []Requirement{{Text: "Kubernetes"}}}, sampleEvidence, nil)
	if len(result) != 0 {
		t.Fatal("must not create an empty or unrelated tailored copy")
	}
}
