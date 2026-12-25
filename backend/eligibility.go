package main

import (
	"errors"
	"fmt"
	"regexp"
	"strings"
)

// A conflict on a stated eligibility answer caps the fit score: a strong
// qualification match does not help if the applicant cannot take the job.
const eligibilityCap = 20

// Workplace holds what a posting says about where and by whom the job can be
// done. Each value is kept only when its quote appears verbatim in the posting.
type Workplace struct {
	Arrangement        string `json:"arrangement"`
	ArrangementQuote   string `json:"arrangementQuote"`
	Sponsorship        string `json:"sponsorship"`
	SponsorshipQuote   string `json:"sponsorshipQuote"`
	Authorization      string `json:"authorization"`
	AuthorizationQuote string `json:"authorizationQuote"`
}

// Eligibility holds the applicant's own answers. ApplyTally uses them only to
// tell the applicant whether a job suits them; they are never autofilled.
type Eligibility struct {
	// Location is the applicant's city from their contact details.
	Location string `json:"location"`
	// FlexibleLocation answers "Can you work outside your city?"
	FlexibleLocation string `json:"flexibleLocation"`
	// WorkAuthorization answers "Are you authorized to work in the job's country?"
	WorkAuthorization string `json:"workAuthorization"`
	// NeedsSponsorship answers "Will you need visa sponsorship?"
	NeedsSponsorship string `json:"needsSponsorship"`
}

type EligibilityCheck struct {
	Topic  string `json:"topic"`
	Status string `json:"status"`
	Detail string `json:"detail"`
	Quote  string `json:"quote,omitempty"`
}

func validateEligibility(e Eligibility) error {
	for _, answer := range []string{e.FlexibleLocation, e.WorkAuthorization, e.NeedsSponsorship} {
		if answer != "" && answer != "yes" && answer != "no" {
			return errors.New("Answer the eligibility questions with yes or no.")
		}
	}
	if !validText(e.Location, 250) {
		return errors.New("Your city is too long.")
	}
	return nil
}

func groundWorkplace(posting string, w Workplace) Workplace {
	fold := func(s string) string { return strings.ToLower(strings.Join(strings.Fields(s), " ")) }
	grounded := func(value, quote string, allowed ...string) (string, string) {
		quote = strings.Join(strings.Fields(quote), " ")
		known := false
		for _, option := range allowed {
			known = known || value == option
		}
		if !known || len(quote) < 3 || !validText(quote, 300) || !strings.Contains(posting, fold(quote)) {
			return "unspecified", ""
		}
		return value, quote
	}
	posting = fold(posting)
	var out Workplace
	out.Arrangement, out.ArrangementQuote = grounded(w.Arrangement, w.ArrangementQuote, "onsite", "hybrid", "remote")
	out.Sponsorship, out.SponsorshipQuote = grounded(w.Sponsorship, w.SponsorshipQuote, "offered", "not_offered")
	out.Authorization, out.AuthorizationQuote = grounded(w.Authorization, w.AuthorizationQuote, "required")
	return out
}

// sameCity reports whether the job location names the applicant's city.
func sameCity(jobLocation, applicant string) bool {
	words := func(s string) string {
		return " " + strings.Join(strings.FieldsFunc(strings.ToLower(s), func(r rune) bool {
			return !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r > 127)
		}), " ") + " "
	}
	city := strings.TrimSpace(strings.Split(applicant, ",")[0])
	if city == "" || !strings.Contains(words(jobLocation), words(city)) {
		return false
	}
	// "Portland, ME" is not "Portland, OR". States are compared only when
	// both places name one as a two-letter code after the city.
	state := statePattern.FindStringSubmatch(applicant)
	named := regexp.MustCompile(`(?i:`+regexp.QuoteMeta(city)+`)(?:,\s*|\s+)([A-Z]{2})\b`).FindAllStringSubmatch(jobLocation, -1)
	if state == nil || len(named) == 0 {
		return true
	}
	for _, place := range named {
		if place[1] == state[1] {
			return true
		}
	}
	return false
}

var statePattern = regexp.MustCompile(`,\s*([A-Z]{2})\b`)

func checkEligibility(job Job, e Eligibility) []EligibilityCheck {
	w := job.Workplace
	unanswered := "Answer this in your profile so ApplyTally can tell whether jobs suit you."
	location := EligibilityCheck{Topic: "location", Status: "unknown", Quote: w.ArrangementQuote}
	switch {
	case w.Arrangement == "remote":
		location.Status, location.Detail = "fit", "The posting says this role is remote."
	case e.FlexibleLocation == "yes":
		location.Status, location.Detail = "fit", "You said you can work outside your city."
	case e.FlexibleLocation == "":
		location.Detail = unanswered
	case job.Location == "" || e.Location == "":
		location.Detail = "Add your city to your profile and open a posting that names its location to compare them."
	case sameCity(job.Location, e.Location):
		location.Status, location.Detail = "fit", fmt.Sprintf("The job is in %s, your city.", job.Location)
	case w.Arrangement == "onsite" || w.Arrangement == "hybrid":
		location.Status, location.Detail = "conflict", fmt.Sprintf("The job is based in %s and you said you can only work in %s.", job.Location, e.Location)
	default:
		location.Detail = fmt.Sprintf("The job lists %s and does not say whether you can work remotely.", job.Location)
	}

	authorization := EligibilityCheck{Topic: "authorization", Status: "unknown"}
	switch {
	case e.WorkAuthorization == "yes":
		authorization.Status, authorization.Detail = "fit", "You said you are authorized to work in this job's country."
	case e.WorkAuthorization == "":
		authorization.Detail = unanswered
	case w.Authorization == "required":
		authorization.Status, authorization.Detail, authorization.Quote = "conflict", "The posting requires existing work authorization.", w.AuthorizationQuote
	case w.Sponsorship == "offered":
		authorization.Status, authorization.Detail, authorization.Quote = "fit", "You need authorization, and the employer offers sponsorship.", w.SponsorshipQuote
	default:
		authorization.Detail = "The posting does not say whether it hires people without existing work authorization."
	}

	sponsorship := EligibilityCheck{Topic: "sponsorship", Status: "unknown", Quote: w.SponsorshipQuote}
	switch {
	case e.NeedsSponsorship == "no":
		sponsorship.Status, sponsorship.Detail, sponsorship.Quote = "fit", "You said you will not need visa sponsorship.", ""
	case e.NeedsSponsorship == "":
		sponsorship.Detail, sponsorship.Quote = unanswered, ""
	case w.Sponsorship == "not_offered":
		sponsorship.Status, sponsorship.Detail = "conflict", "You need visa sponsorship and the posting says it is not offered."
	case w.Sponsorship == "offered":
		sponsorship.Status, sponsorship.Detail = "fit", "You need visa sponsorship and the posting offers it."
	default:
		sponsorship.Detail = "The posting does not say whether it sponsors visas. Ask the employer before you apply."
	}
	return []EligibilityCheck{location, authorization, sponsorship}
}

func eligibilityConflict(checks []EligibilityCheck) bool {
	for _, check := range checks {
		if check.Status == "conflict" {
			return true
		}
	}
	return false
}
