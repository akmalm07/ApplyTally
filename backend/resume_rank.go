package main

import (
	"errors"
	"math"
	"slices"
	"strings"
)

const maxResumeVersions = 12
const maxVersionEntries = 20
const maxTailoredEntries = 8
const resumeCoverageThreshold = 0.70

type ResumeCandidate struct {
	ID       string     `json:"id"`
	Evidence []Evidence `json:"evidence"`
}

type ResumeRecommendation struct {
	BestID         string     `json:"bestId"`
	Coverage       int        `json:"coverage"`
	NeedsTailoring bool       `json:"needsTailoring"`
	Tailored       []Evidence `json:"tailored,omitempty"`
}

func validateResumeCandidates(versions []ResumeCandidate) error {
	if len(versions) > maxResumeVersions {
		return errors.New("Compare up to 12 saved résumés.")
	}
	seen := map[string]bool{}
	for _, version := range versions {
		if !validID.MatchString(version.ID) || seen[version.ID] || len(version.Evidence) > maxVersionEntries ||
			validateEvidence(version.Evidence) != nil {
			return errors.New("A saved résumé contains invalid or duplicate entries.")
		}
		seen[version.ID] = true
	}
	return nil
}

func (r ResumeCandidate) text() string {
	// Give every entry room in the embedding input even with long résumés.
	entries := make([]string, len(r.Evidence))
	for i, item := range r.Evidence {
		entries[i] = clip(item.text(), 7200/len(entries))
	}
	return strings.Join(entries, "\n")
}

func recommendResume(job Job, candidates []ResumeCandidate, texts []string, vectors, queries [][]float64, profileMatches []Evidence) *ResumeRecommendation {
	c := newTextCorpus(texts)
	best := 0
	bestScore, bestCoverage := -1.0, 0.0
	for i, vector := range vectors {
		var score, covered, weightSum float64
		for j, requirement := range job.Requirements {
			query := terms(requirement.Text)
			weight := 1.0
			if requirement.Importance == "required" {
				weight = 2
			}
			weightSum += weight
			lexical := c.bm25(query, i)
			semantic := math.Max(0, cosine(vector, queries[j]))
			score += weight * (0.55*lexical/(1+lexical) + 0.45*semantic)
			if lexicalCoverage(query, c.counts[i]) >= 0.5 || semantic >= 0.68 {
				covered += weight
			}
		}
		coverage := covered / weightSum
		// Availability of required qualifications influences the selection as well as raw rank.
		score = score/weightSum + 0.20*coverage
		if score > bestScore {
			best, bestScore, bestCoverage = i, score, coverage
		}
	}
	result := &ResumeRecommendation{
		BestID: candidates[best].ID, Coverage: int(math.Round(bestCoverage * 100)),
		NeedsTailoring: bestCoverage < resumeCoverageThreshold,
	}
	if result.NeedsTailoring {
		result.Tailored = tailorVersion(job, candidates[best].Evidence, profileMatches)
	}
	return result
}

func lexicalCoverage(query []string, document map[string]int) float64 {
	unique := map[string]bool{}
	matched := 0
	for _, term := range query {
		if unique[term] {
			continue
		}
		unique[term] = true
		if document[term] > 0 {
			matched++
		}
	}
	return float64(matched) / float64(max(1, len(unique)))
}

func tailorVersion(job Job, base, profileMatches []Evidence) []Evidence {
	c := newCorpus(base)
	var baseMatches []hit
	for i := range base {
		score := 0.0
		for _, req := range job.Requirements {
			score += c.bm25(terms(req.Text), i)
		}
		if score > 0 {
			baseMatches = append(baseMatches, hit{i, score})
		}
	}
	orderHits(baseMatches)
	out := make([]Evidence, 0, maxTailoredEntries)
	seenID, seenEntry := map[string]bool{}, map[string]bool{}
	add := func(item Evidence) {
		key := strings.ToLower(strings.Join([]string{item.Kind, item.Title, item.Organization, item.Dates}, "\x00"))
		if len(out) < maxTailoredEntries && !seenID[item.ID] && !seenEntry[key] {
			out = append(out, item)
			seenID[item.ID], seenEntry[key] = true, true
		}
	}
	for _, item := range profileMatches {
		add(item)
	}
	for _, item := range baseMatches {
		add(base[item.index])
	}
	if len(out) == 0 || slices.Equal(out, base) {
		return nil
	}
	return out
}
