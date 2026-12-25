package main

import (
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

var ongoingPattern = regexp.MustCompile(`(?i)\b(present|current|now|today)\s*$`)

// tokenDate reads one dateToken match. A bare year has no month.
func tokenDate(m []string) (year int, month time.Month, exact bool) {
	switch {
	case m[1] != "":
		year, _ = strconv.Atoi(m[2])
		return year, monthNames[strings.ToLower(m[1])], true
	case m[3] != "":
		year, _ = strconv.Atoi(m[4])
		if n, _ := strconv.Atoi(m[3]); n >= 1 && n <= 12 {
			return year, time.Month(n), true
		}
		return year, 0, false
	default:
		year, _ = strconv.Atoi(m[5])
		return year, 0, false
	}
}

// graduationLabel prints a graduation date no more precisely than the entry
// does: a bare year never gains a month.
func graduationLabel(dates string, when time.Time) string {
	matches := dateToken.FindAllStringSubmatch(dates, -1)
	if len(matches) > 0 {
		if _, _, exact := tokenDate(matches[len(matches)-1]); exact {
			return when.Format("January 2006")
		}
	}
	return when.Format("2006")
}

// period is the span an entry's dates cover, in months since year 0.
type period struct {
	start, end int
	ongoing    bool
}

// workPeriod reads "Mar 2022 - Present", "2016 - 2019" and the like. A single
// date gives an end but no length.
func workPeriod(dates string, now time.Time) (period, bool) {
	matches := dateToken.FindAllStringSubmatch(dates, -1)
	ongoing := ongoingPattern.MatchString(strings.TrimSpace(dates))
	if len(matches) == 0 {
		return period{}, false
	}
	at := func(m []string) int {
		year, month, exact := tokenDate(m)
		if !exact {
			month = time.January
		}
		return year*12 + int(month) - 1
	}
	today := now.Year()*12 + int(now.Month()) - 1
	p := period{start: at(matches[0]), end: at(matches[len(matches)-1]), ongoing: ongoing}
	if ongoing {
		p.end = today
	}
	p.end = min(p.end, today)
	if p.start > p.end {
		return period{}, false
	}
	return p, true
}

// newestFirst orders roles as résumés list them: current roles, then by end
// and start date. Entries without readable dates keep their order at the end.
func newestFirst(entries []DraftEntry, now time.Time) {
	slices.SortStableFunc(entries, func(a, b DraftEntry) int {
		pa, oka := workPeriod(a.Dates, now)
		pb, okb := workPeriod(b.Dates, now)
		switch {
		case oka != okb:
			if oka {
				return -1
			}
			return 1
		case !oka:
			return 0
		case pa.ongoing != pb.ongoing:
			if pa.ongoing {
				return -1
			}
			return 1
		case pa.end != pb.end:
			return pb.end - pa.end
		}
		return pb.start - pa.start
	})
}

// experienceFacts states how long each role lasted and how much paid work
// history the roles add up to, so requirements such as "3+ years" can be
// judged from dates instead of guessed.
func experienceFacts(items []Evidence, now time.Time) []string {
	var facts []string
	var work []period
	for _, item := range items {
		if item.Kind != "experience" || len(facts) >= 12 {
			continue
		}
		p, ok := workPeriod(item.Dates, now)
		if !ok || p.end == p.start {
			continue
		}
		role := item.Title
		if item.Organization != "" {
			role += " at " + item.Organization
		}
		if isActivity(item) {
			role += " (activity or volunteering)"
		} else {
			work = append(work, p)
		}
		state := "lasted"
		if p.ongoing {
			state = "current role, so far"
		}
		facts = append(facts, fmt.Sprintf("%s: %s, %s about %s.", role, item.Dates, state, duration(p.end-p.start)))
	}
	if len(work) > 1 {
		slices.SortFunc(work, func(a, b period) int { return a.start - b.start })
		total, reached := 0, 0
		for _, p := range work {
			if p.end > reached {
				total += p.end - max(p.start, reached)
				reached = p.end
			}
		}
		facts = append(facts, fmt.Sprintf("All paid roles together cover about %s, counting overlaps once; only relevant roles count toward a requirement.", duration(total)))
	}
	return facts
}

// fitExcerpt shortens an entry for scoring. Instead of cutting a long entry
// at its start, it keeps the lines that speak to the job's requirements.
func fitExcerpt(item Evidence, wanted map[string]bool, max int) string {
	head := joinNonempty(" · ", item.Title, item.Organization, item.Dates)
	full := joinNonempty("\n", head, item.Detail)
	if len(full) <= max {
		return full
	}
	var lines []string
	for _, line := range detailLines(item.Detail) {
		lines = append(lines, splitSentences(line)...)
	}
	order := make([]hit, len(lines))
	for i, line := range lines {
		order[i].index = i
		seen := map[string]bool{}
		for _, term := range terms(line) {
			if wanted[term] && !seen[term] {
				seen[term] = true
				order[i].score++
			}
		}
	}
	orderHits(order)
	used := len(clip(head, max))
	keep := map[int]bool{}
	for _, item := range order {
		if size := len(lines[item.index]) + 1; used+size <= max {
			used += size
			keep[item.index] = true
		}
	}
	if len(keep) == 0 {
		return clip(full, max)
	}
	out := []string{clip(head, max)}
	for i, line := range lines {
		if keep[i] {
			out = append(out, line)
		}
	}
	return strings.Join(out, "\n")
}

var irregularPast = map[string]string{
	"teach": "taught", "lead": "led", "run": "ran", "write": "wrote", "build": "built", "hold": "held", "keep": "kept",
	"make": "made", "give": "gave", "drive": "drove", "oversee": "oversaw", "sell": "sold", "buy": "bought", "meet": "met",
	"bring": "brought", "take": "took", "speak": "spoke", "send": "sent", "find": "found", "set": "set", "cut": "cut",
}

func pastTense(verb string) []string {
	if past, ok := irregularPast[verb]; ok {
		return []string{past}
	}
	switch last := verb[len(verb)-1]; {
	case last == 'e':
		return []string{verb + "d"}
	case last == 'y' && len(verb) > 2 && !strings.ContainsRune("aeiou", rune(verb[len(verb)-2])):
		return []string{verb[:len(verb)-1] + "ied"}
	default:
		// "plan" doubles its last letter and "mentor" does not.
		return []string{verb + "ed", verb + string(last) + "ed"}
	}
}

// keepPresentTense restores the applicant's present tense when a bullet for a
// current role turns "Teach" into "Taught", which reads as a job they left.
// It looks at each verb that opens the bullet or follows a comma or "and",
// and restores only verbs the entry itself writes in the present.
func keepPresentTense(bullet, detail string) string {
	own := map[string]bool{}
	for _, word := range wordPattern.FindAllString(strings.ToLower(detail), -1) {
		own[word] = true
	}
	present := map[string]string{}
	for word := range own {
		if len(word) > 2 {
			for _, past := range pastTense(word) {
				present[past] = word
			}
		}
	}
	fields := strings.Fields(bullet)
	for i, field := range fields {
		if i > 0 && fields[i-1] != "and" && fields[i-1] != "then" && !strings.HasSuffix(fields[i-1], ",") && !strings.HasSuffix(fields[i-1], ";") {
			continue
		}
		written := strings.ToLower(field)
		verb, known := present[written]
		if !known || own[written] {
			continue
		}
		if i == 0 {
			initial, size := utf8.DecodeRuneInString(verb)
			verb = string(unicode.ToUpper(initial)) + verb[size:]
		}
		fields[i] = verb
	}
	return strings.Join(fields, " ")
}
