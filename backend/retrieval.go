package main

import (
	"math"
	"regexp"
	"sort"
	"strings"
	"unicode"
)

var termPattern = regexp.MustCompile(`[\pL\pN]+([.+#-][\pL\pN]+|[+#]+)*`)
var stopTerms = map[string]bool{
	"a": true, "an": true, "and": true, "are": true, "at": true, "be": true, "for": true,
	"in": true, "of": true, "or": true, "the": true, "to": true, "with": true, "you": true,
	"years": true, "year": true, "experience": true, "knowledge": true, "required": true, "preferred": true,
}

func terms(text string) []string {
	words := termPattern.FindAllString(strings.ToLower(text), -1)
	out := make([]string, 0, len(words))
	for _, word := range words {
		if !stopTerms[word] {
			out = append(out, singular(word))
		}
	}
	return out
}

// singular folds simple English plurals so "APIs" meets "API" and "nurses"
// meets "nurse". Both sides of a comparison pass through it, so an odd stem
// such as "kubernete" is harmless.
func singular(word string) string {
	// Names such as "node.js" are not plurals.
	notLetter := func(r rune) bool { return !unicode.IsLetter(r) }
	if len(word) < 4 || strings.IndexFunc(word, notLetter) >= 0 || !strings.HasSuffix(word, "s") || strings.HasSuffix(word, "ss") || strings.HasSuffix(word, "us") {
		return word
	}
	if stem, ok := strings.CutSuffix(word, "ies"); ok && len(stem) > 2 {
		return stem + "y"
	}
	return word[:len(word)-1]
}

type corpus struct {
	counts    []map[string]int
	lengths   []int
	frequency map[string]int
	average   float64
}

func newCorpus(items []Evidence) corpus {
	texts := make([]string, len(items))
	for i, item := range items {
		texts[i] = item.text()
	}
	return newTextCorpus(texts)
}

func newTextCorpus(texts []string) corpus {
	c := corpus{frequency: map[string]int{}}
	total := 0
	for _, text := range texts {
		words := terms(text)
		counts := map[string]int{}
		for _, word := range words {
			counts[word]++
		}
		for word := range counts {
			c.frequency[word]++
		}
		c.counts = append(c.counts, counts)
		c.lengths = append(c.lengths, len(words))
		total += len(words)
	}
	c.average = math.Max(1, float64(total)/float64(len(texts)))
	return c
}

func (c corpus) bm25(query []string, i int) float64 {
	const k1, b = 1.2, 0.75
	n := float64(len(c.counts))
	ratio := k1 * (1 - b + b*float64(c.lengths[i])/c.average)
	score := 0.0
	seen := map[string]bool{}
	for _, word := range query {
		if seen[word] {
			continue
		}
		seen[word] = true
		tf := float64(c.counts[i][word])
		df := float64(c.frequency[word])
		idf := math.Log(1 + (n-df+0.5)/(df+0.5))
		score += idf * (tf * (k1 + 1)) / (tf + ratio)
	}
	return score
}

func cosine(a, b []float64) float64 {
	var dot, normA, normB float64
	for i, value := range a {
		dot += value * b[i]
		normA += value * value
		normB += b[i] * b[i]
	}
	return dot / math.Sqrt(normA*normB)
}

type hit struct {
	index int
	score float64
}

func orderHits(hits []hit) {
	sort.SliceStable(hits, func(i, j int) bool { return hits[i].score > hits[j].score })
}

func retrieve(job Job, evidence []Evidence, embeddings, queries [][]float64) ([]Match, []Evidence) {
	c := newCorpus(evidence)
	matches := make([]Match, 0, len(job.Requirements))
	overall := make([]hit, len(evidence))
	for i := range overall {
		overall[i].index = i
	}
	for reqIndex, requirement := range job.Requirements {
		query := terms(requirement.Text)
		var lexical, semantic []hit
		for i, vector := range embeddings {
			if bm := c.bm25(query, i); bm > 0 {
				lexical = append(lexical, hit{i, bm})
			}
			if similarity := cosine(vector, queries[reqIndex]); similarity >= 0.4 {
				semantic = append(semantic, hit{i, similarity})
			}
		}
		orderHits(lexical)
		orderHits(semantic)
		fused := make([]hit, len(evidence))
		for i := range fused {
			fused[i].index = i
		}
		// Reciprocal rank fusion combines independent rankings without comparing unlike scores.
		for _, list := range [][]hit{lexical, semantic} {
			for rank, item := range list[:min(8, len(list))] {
				fused[item.index].score += 1 / float64(12+rank+1)
			}
		}
		orderHits(fused)
		match := Match{Requirement: requirement, EvidenceIDs: []string{}}
		weight := 1.0
		if requirement.Importance == "required" {
			weight = 2
		}
		for _, item := range fused[:min(3, len(fused))] {
			if item.score == 0 {
				break
			}
			match.EvidenceIDs = append(match.EvidenceIDs, evidence[item.index].ID)
			overall[item.index].score += weight * item.score
		}
		matches = append(matches, match)
	}
	orderHits(overall)
	ranked := make([]Evidence, 0, len(overall))
	for _, item := range overall {
		if item.score == 0 {
			break
		}
		ranked = append(ranked, evidence[item.index])
	}
	return matches, ranked
}
