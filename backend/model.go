package main

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"math"
	"net/mail"
	"net/url"
	"regexp"
	"strings"
	"unicode/utf8"
)

const maxEvidence = 80
const vectorSize = 128
const resumeMIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"

type Evidence struct {
	ID           string `json:"id"`
	Kind         string `json:"kind"`
	Source       string `json:"source"`
	Title        string `json:"title"`
	Organization string `json:"organization"`
	Dates        string `json:"dates"`
	Detail       string `json:"detail"`
	URL          string `json:"url"`
}

func (e Evidence) text() string {
	return strings.Join([]string{e.Title, e.Organization, e.Detail}, " ")
}

type Contact struct {
	Name     string `json:"name"`
	Email    string `json:"email"`
	Phone    string `json:"phone"`
	Location string `json:"location"`
	GitHub   string `json:"github"`
	LinkedIn string `json:"linkedin"`
	Website  string `json:"website"`
}

type Index struct {
	Model   string      `json:"model"`
	Digest  string      `json:"digest"`
	Vectors [][]float64 `json:"vectors"`
}

type Page struct {
	Title        string `json:"title"`
	Organization string `json:"organization"`
	Location     string `json:"location"`
	Text         string `json:"text"`
}

type Requirement struct {
	Text       string `json:"text"`
	Importance string `json:"importance"`
}

type Job struct {
	Title        string        `json:"title"`
	Organization string        `json:"organization"`
	Location     string        `json:"location"`
	Requirements []Requirement `json:"requirements"`
	Workplace    Workplace     `json:"workplace"`
}

type Match struct {
	Requirement Requirement `json:"requirement"`
	EvidenceIDs []string    `json:"evidenceIds"`
}

type Analysis struct {
	Job      Job `json:"job"`
	FitScore int `json:"fitScore"`
	// QualificationScore is the evidence match before eligibility conflicts cap it.
	QualificationScore int                   `json:"qualificationScore"`
	Eligibility        []EligibilityCheck    `json:"eligibility"`
	Matches            []Match               `json:"matches"`
	Ranks              []string              `json:"ranks"`
	Resume             *ResumeRecommendation `json:"resume,omitempty"`
}

var validID = regexp.MustCompile("^[a-zA-Z0-9_-]{1,64}$")

func validText(value string, max int) bool {
	return utf8.ValidString(value) && len(value) <= max && !strings.ContainsRune(value, 0)
}

func validLink(value string) bool {
	if value == "" {
		return true
	}
	parsed, err := url.Parse(value)
	return len(value) <= 500 && err == nil && parsed.Scheme == "https" && parsed.Hostname() != "" && parsed.User == nil
}

func validateContact(c Contact) error {
	address, err := mail.ParseAddress(c.Email)
	if strings.TrimSpace(c.Name) == "" || !validText(c.Name, 160) ||
		err != nil || address.Address != c.Email || !validText(c.Email, 250) ||
		!validText(c.Phone, 80) || !validText(c.Location, 250) ||
		!validLink(c.GitHub) || !validLink(c.LinkedIn) || !validLink(c.Website) {
		return errors.New("Use a name, a valid email and HTTPS profile links.")
	}
	return nil
}

func validateEvidence(items []Evidence) error {
	if len(items) == 0 || len(items) > maxEvidence {
		return fmt.Errorf("Add between 1 and %d profile entries.", maxEvidence)
	}
	seen := map[string]bool{}
	for _, item := range items {
		switch item.Kind {
		case "experience", "education", "project", "skill", "certification":
		default:
			return errors.New("Choose a supported entry type.")
		}
		if item.Source != "manual" && item.Source != "github" && item.Source != "linkedin" && item.Source != "resume" && item.Source != "assistant" {
			return errors.New("Invalid evidence source.")
		}
		if !validID.MatchString(item.ID) || seen[item.ID] || strings.TrimSpace(item.Title) == "" ||
			!validText(item.Title, 250) || !validText(item.Organization, 250) ||
			!validText(item.Dates, 180) || !validText(item.Detail, 2000) || !validLink(item.URL) {
			return errors.New("Check entry titles, lengths, links and duplicate entries.")
		}
		seen[item.ID] = true
	}
	return nil
}

func stableID(kind, source string, fields ...string) string {
	digest := sha256.Sum256([]byte(strings.Join(append([]string{kind, source}, fields...), "\x00")))
	return hex.EncodeToString(digest[:12])
}

func evidenceDigest(items []Evidence) string {
	fields := make([]string, 0, len(items)*8)
	for _, item := range items {
		fields = append(fields, item.ID, item.Kind, item.Source, item.Title, item.Organization, item.Detail, item.Dates, item.URL)
	}
	return stableID("index", "profile", fields...)
}

func validVectors(vectors [][]float64, count int) bool {
	if len(vectors) != count {
		return false
	}
	for _, vector := range vectors {
		if len(vector) != vectorSize {
			return false
		}
		var norm float64
		for _, value := range vector {
			if math.IsNaN(value) || math.IsInf(value, 0) || math.Abs(value) > 2 {
				return false
			}
			norm += value * value
		}
		if norm < 1e-12 {
			return false
		}
	}
	return true
}

func clip(s string, max int) string {
	s = strings.TrimSpace(strings.ReplaceAll(s, "\x00", ""))
	if len(s) <= max {
		return s
	}
	for max > 0 && !utf8.RuneStart(s[max]) {
		max--
	}
	return strings.TrimSpace(s[:max])
}
