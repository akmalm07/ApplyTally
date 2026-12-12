package main

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Education entries keep their structured details as labelled lines in the
// entry's detail, so they are indexed, matched and edited like any entry:
//
//	Level: High school
//	Location: Brooklyn, NY
//	Year: Sophomore
//	GPA: 3.7/4.0
//	Relevant coursework: Data Structures, Discrete Mathematics
//	Honors: Dean's List (Fall 2025); Hackathon finalist
//
// The entry's dates hold the graduation date, "Expected" when it is ahead.
type Education struct {
	HighSchool bool
	School     string
	Degree     string
	Location   string
	Dates      string
	Year       string
	GPA        string
	Coursework []string
	Honors     []string
	// Notes are the entry's other lines.
	Notes []string
}

var educationLabels = map[string]string{
	"level": "level", "location": "location", "year": "year", "class year": "year", "current year": "year",
	"gpa": "gpa", "relevant coursework": "coursework", "coursework": "coursework",
	"honors": "honors", "awards": "honors", "honors and awards": "honors", "honors & awards": "honors",
}

// labelled splits "Label: value" for the labels education entries use.
func labelled(line string) (string, string, bool) {
	label, value, ok := strings.Cut(line, ":")
	if !ok {
		return "", "", false
	}
	key, known := educationLabels[strings.ToLower(strings.TrimSpace(label))]
	value = strings.TrimSpace(value)
	if !known || value == "" {
		return "", "", false
	}
	return key, value, true
}

var highSchoolPattern = regexp.MustCompile(`(?i)\b(high school|secondary school|secondary education|diploma|ged|a-levels?|baccalaureate)\b`)

func educationOf(item Evidence) Education {
	e := Education{School: item.Organization, Degree: item.Title, Dates: item.Dates}
	split := func(value, sep string) []string {
		var out []string
		for _, part := range strings.Split(value, sep) {
			if part = strings.TrimSpace(part); part != "" {
				out = append(out, part)
			}
		}
		return out
	}
	for _, line := range detailLines(item.Detail) {
		key, value, ok := labelled(line)
		switch {
		case !ok:
			if _, stack := stackLine(line); !stack {
				e.Notes = append(e.Notes, line)
			}
		case key == "level":
			e.HighSchool = highSchoolPattern.MatchString(value) || strings.EqualFold(value, "high school")
		case key == "location":
			e.Location = value
		case key == "year":
			e.Year = value
		case key == "gpa":
			e.GPA = value
		case key == "coursework":
			e.Coursework = split(value, ",")
		case key == "honors":
			e.Honors = split(value, ";")
		}
	}
	if !e.HighSchool && highSchoolPattern.MatchString(item.Title+" "+item.Organization) &&
		!regexp.MustCompile(`(?i)\b(college|university|bachelor|b\.?s\.?|b\.?a\.?|master|associate)\b`).MatchString(item.Title+" "+item.Organization) {
		e.HighSchool = true
	}
	return e
}

var monthNames = map[string]time.Month{
	"jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6, "jul": 7, "aug": 8, "sep": 9, "oct": 10, "nov": 11, "dec": 12,
	"spring": 5, "summer": 8, "fall": 12, "autumn": 12, "winter": 12,
}

var dateToken = regexp.MustCompile(`(?i)\b(?:(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|spring|summer|fall|autumn|winter)[a-z]*\.?\s+((?:19|20)\d\d)|(\d{1,2})/((?:19|20)\d\d)|((?:19|20)\d\d))\b`)

// graduation reads the last date in an education entry's dates. It is
// expected when the dates say so or when it is still ahead.
func graduation(dates string, now time.Time) (when time.Time, expected, ok bool) {
	matches := dateToken.FindAllStringSubmatch(dates, -1)
	if len(matches) == 0 || regexp.MustCompile(`(?i)\b(present|current|now)\s*$`).MatchString(strings.TrimSpace(dates)) {
		return time.Time{}, false, false
	}
	m := matches[len(matches)-1]
	month, year := time.June, 0
	switch {
	case m[1] != "":
		month = monthNames[strings.ToLower(m[1])]
		year, _ = strconv.Atoi(m[2])
	case m[3] != "":
		n, _ := strconv.Atoi(m[3])
		if n >= 1 && n <= 12 {
			month = time.Month(n)
		}
		year, _ = strconv.Atoi(m[4])
	default:
		year, _ = strconv.Atoi(m[5])
	}
	when = time.Date(year, month, 1, 0, 0, 0, 0, time.UTC)
	expected = strings.Contains(strings.ToLower(dates), "expected") || when.After(now)
	return when, expected, true
}

// standing estimates a four-year bachelor's student's class year from the
// months left before graduation in May or June.
func standing(left int) string {
	switch {
	case left > 36:
		return "freshman"
	case left > 24:
		return "sophomore"
	case left > 12:
		return "junior"
	default:
		return "senior"
	}
}

func monthsBetween(from, to time.Time) int {
	return (to.Year()-from.Year())*12 + int(to.Month()) - int(from.Month())
}

// applicantFacts states what the profile's education entries mean on a given
// day, as plain sentences the models can reason with: graduation timing,
// class year, summers left, GPA, coursework and honors. Every fact comes from
// an entry or from the date; inferred ones say so.
func applicantFacts(items []Evidence, now time.Time) []string {
	var facts []string
	now = time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)
	for _, item := range items {
		if item.Kind != "education" {
			continue
		}
		e := educationOf(item)
		name := firstNonempty(e.School, e.Degree)
		when, expected, dated := graduation(e.Dates, now)
		gradDate := when.Format("January 2006")
		switch {
		case e.HighSchool && dated && !expected:
			facts = append(facts, fmt.Sprintf("Graduated from high school (%s) in %s.", name, gradDate))
		case e.HighSchool && dated:
			facts = append(facts, fmt.Sprintf("Is a high school student at %s, expected to graduate in %s.", name, gradDate))
		case e.HighSchool:
			facts = append(facts, fmt.Sprintf("Attended high school at %s.", name))
		case dated && expected:
			left := monthsBetween(now, when)
			facts = append(facts, fmt.Sprintf("Is a current student working toward %s at %s, expected to graduate in %s (class of %d), about %s from now; the degree is not yet completed.",
				firstNonempty(e.Degree, "a degree"), firstNonempty(e.School, "college"), gradDate, when.Year(), duration(left)))
			if e.Year != "" {
				facts = append(facts, fmt.Sprintf("Current year in school: %s (stated).", strings.ToLower(e.Year)))
			} else if bachelor(e.Degree) {
				facts = append(facts, fmt.Sprintf("Current year in school: likely %s (inferred from the graduation date).", standing(left)))
			}
			var summers []string
			for year := now.Year(); year <= when.Year(); year++ {
				summer := time.Date(year, time.June, 1, 0, 0, 0, 0, time.UTC)
				if !summer.Before(now) && summer.Before(when) {
					summers = append(summers, strconv.Itoa(year))
				}
			}
			if len(summers) > 0 {
				facts = append(facts, fmt.Sprintf("Summers available for internships before graduating: %s.", strings.Join(summers, ", ")))
			}
		case dated:
			facts = append(facts, fmt.Sprintf("Completed %s at %s in %s.", firstNonempty(e.Degree, "a degree"), firstNonempty(e.School, "college"), gradDate))
		default:
			facts = append(facts, fmt.Sprintf("Studied %s at %s.", firstNonempty(e.Degree, "a degree"), firstNonempty(e.School, "college")))
		}
		if e.GPA != "" {
			facts = append(facts, fmt.Sprintf("%s GPA: %s.", schoolLabel(e), e.GPA))
		}
		if len(e.Coursework) > 0 {
			facts = append(facts, fmt.Sprintf("%s coursework: %s.", schoolLabel(e), strings.Join(e.Coursework, ", ")))
		}
		if len(e.Honors) > 0 {
			facts = append(facts, fmt.Sprintf("%s honors and awards: %s.", schoolLabel(e), strings.Join(e.Honors, "; ")))
		}
		if len(facts) >= 24 {
			break
		}
	}
	return facts
}

func schoolLabel(e Education) string {
	if e.HighSchool {
		return "High school"
	}
	return "College"
}

func bachelor(degree string) bool {
	return regexp.MustCompile(`(?i)\b(b\.?\s?s\.?|b\.?\s?a\.?|b\.?\s?eng\.?|bachelor)`).MatchString(degree)
}

func duration(months int) string {
	switch {
	case months < 1:
		return "less than a month"
	case months < 12:
		return fmt.Sprintf("%d months", months)
	case months%12 == 0:
		return fmt.Sprintf("%d years", months/12)
	default:
		return fmt.Sprintf("%d years and %d months", months/12, months%12)
	}
}

// educationEntry renders an education entry for the résumé: degree with GPA,
// then coursework and honors lines. coursework, when given, is the job's
// most relevant subset, already checked against the entry.
func educationEntry(item Evidence, coursework []string) DraftEntry {
	e := educationOf(item)
	entry := DraftEntry{EvidenceID: item.ID, Title: item.Title, Organization: item.Organization, Location: e.Location, Dates: item.Dates, URL: item.URL, Bullets: []string{}}
	if e.GPA != "" {
		entry.Stack = "GPA: " + e.GPA
	}
	if len(coursework) == 0 {
		coursework = e.Coursework
	}
	if len(coursework) > 0 {
		entry.Bullets = append(entry.Bullets, clip("Relevant Coursework: "+strings.Join(coursework[:min(len(coursework), 8)], ", "), 400))
	}
	if len(e.Honors) > 0 {
		entry.Bullets = append(entry.Bullets, clip("Honors: "+strings.Join(e.Honors, "; "), 400))
	}
	if len(entry.Bullets) == 0 && len(e.Notes) > 0 {
		// Imported text can wrap one sentence over several lines.
		entry.Bullets = append(entry.Bullets, clip(strings.Join(e.Notes, " "), 400))
	}
	return entry
}

// résuméEducation keeps college entries, and high school only when there is
// no college.
func resumeEducation(items []Evidence) []Evidence {
	var college, school []Evidence
	for _, item := range items {
		if item.Kind != "education" {
			continue
		}
		if educationOf(item).HighSchool {
			school = append(school, item)
		} else {
			college = append(college, item)
		}
	}
	if len(college) > 0 {
		return college
	}
	return school
}

// labelledBullet splits a rendered education line such as
// "Relevant Coursework: …" into its bold label and text.
func labelledBullet(line string) (string, string, bool) {
	for _, label := range []string{"Relevant Coursework:", "Honors:"} {
		if strings.HasPrefix(line, label) {
			return label + " ", strings.TrimSpace(line[len(label):]), true
		}
	}
	return "", "", false
}
