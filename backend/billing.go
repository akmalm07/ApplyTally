package main

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"
)

// Pricing. Amounts are US cents.
type Pricing struct {
	FreeApplications int `json:"freeApplications"`
	AutofillCents    int `json:"autofillCents"`
	TailoredCents    int `json:"tailoredCents"`
	MonthlyCapCents  int `json:"monthlyCapCents"`
}

var defaultPricing = Pricing{FreeApplications: 30, AutofillCents: 5, TailoredCents: 15, MonthlyCapCents: 2000}

var errPaymentRequired = errors.New("Your free applications are used. Buy credits or add a card for monthly billing in your ApplyTally account to keep applying.")
var errPastDue = errors.New("Your last monthly bill was not paid. Update your card or buy credits in your ApplyTally account to keep applying.")

const (
	tierAutofill = "autofill"
	tierTailored = "tailored"
)

func (p Pricing) cents(tier string) int {
	if tier == tierTailored {
		return p.TailoredCents
	}
	return p.AutofillCents
}

// Application is one job the applicant applied to. One document exists per
// lookup key (the canonical URL and, when known, the employer+title+location),
// so the same job reached through two URLs is still one application.
type Application struct {
	UserID       string `json:"userId"`
	Primary      bool   `json:"primary"`
	ID           string `json:"id"`
	Title        string `json:"title"`
	Organization string `json:"organization"`
	Location     string `json:"location"`
	URL          string `json:"url"`
	Tier         string `json:"tier"`
	Free         bool   `json:"free"`
	ChargedCents int    `json:"chargedCents"`
	ListCents    int    `json:"listCents"`
	Created      int64  `json:"created"`
	Updated      int64  `json:"updated"`
}

type MonthUsage struct {
	UserID string `json:"userId"`
	Month  string `json:"month"`
	// Cents is billed to the card at month end; CreditCents was paid from
	// prepaid credits. Both count toward the monthly cap.
	Cents       int    `json:"cents"`
	CreditCents int    `json:"creditCents"`
	Count       int    `json:"count"`
	Invoiced    bool   `json:"invoiced"`
	InvoiceID   string `json:"invoiceId"`
	// StripeCustomer is set only when the account was deleted before this
	// month was invoiced.
	StripeCustomer string `json:"stripeCustomer,omitempty"`
}

type ApplicationInput struct {
	URL          string `json:"url"`
	Title        string `json:"title"`
	Organization string `json:"organization"`
	Location     string `json:"location"`
	Tier         string `json:"tier"`
}

type ChargeResult struct {
	ApplicationID string `json:"applicationId"`
	Tier          string `json:"tier"`
	Duplicate     bool   `json:"duplicate"`
	Free          bool   `json:"free"`
	ChargedCents  int    `json:"chargedCents"`
	// PaidWith is "credits" or "card" when ChargedCents > 0.
	PaidWith string  `json:"paidWith,omitempty"`
	Account  Account `json:"account"`
}

type Account struct {
	Email         string `json:"email"`
	Google        bool   `json:"google"`
	Applications  int    `json:"applications"`
	FreeLimit     int    `json:"freeLimit"`
	FreeRemaining int    `json:"freeRemaining"`
	FreeResetsAt  int64  `json:"freeResetsAt"`
	Month         string `json:"month"`
	// MonthCents is everything charged this month, from credits and card.
	MonthCents       int    `json:"monthCents"`
	MonthCreditCents int    `json:"monthCreditCents"`
	MonthCount       int    `json:"monthCount"`
	PaymentReady     bool   `json:"paymentReady"`
	PastDue          bool   `json:"pastDue"`
	CreditCents      int    `json:"creditCents"`
	CardBrand        string `json:"cardBrand,omitempty"`
	CardLast4        string `json:"cardLast4,omitempty"`
	// PayFirst is "credits" or "card": which one a charge uses when the
	// account has both.
	PayFirst        string  `json:"payFirst"`
	Promo           string  `json:"promo"`
	UnlimitedAccess bool    `json:"unlimitedAccess"`
	Pricing         Pricing `json:"pricing"`
}

type billingService struct {
	store   Store
	pricing Pricing
	promo   promoSource
	now     func() time.Time
}

// requestError marks problems with the caller's input (HTTP 400).
type requestError struct{ message string }

func (e requestError) Error() string { return e.message }

func monthOf(t time.Time) string { return t.UTC().Format("2006-01") }

var trackedQuery = []string{"gh_jid", "jk", "currentjobid", "jobid", "job_id", "jid", "id", "req", "requisitionid", "postingid"}

// canonicalJobURL drops fragments, tracking parameters and trailing slashes so
// reloads and shared links map to the same application.
func canonicalJobURL(raw string) (string, error) {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (parsed.Scheme != "https" && parsed.Scheme != "http") || parsed.Hostname() == "" || len(raw) > 2048 || parsed.User != nil {
		return "", requestError{"Open the job posting in a web tab and try again."}
	}
	host := strings.TrimPrefix(strings.ToLower(parsed.Hostname()), "www.")
	path := strings.TrimRight(parsed.EscapedPath(), "/")
	query := parsed.Query()
	kept := url.Values{}
	for key, values := range query {
		for _, tracked := range trackedQuery {
			if strings.ToLower(key) == tracked && len(values) > 0 {
				kept.Set(strings.ToLower(key), values[0])
			}
		}
	}
	canonical := host + path
	if encoded := kept.Encode(); encoded != "" {
		canonical += "?" + encoded
	}
	return canonical, nil
}

func normalizeWords(value string) string {
	return strings.Join(strings.FieldsFunc(strings.ToLower(value), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsNumber(r)
	}), " ")
}

func hashKey(parts ...string) string {
	digest := sha256.Sum256([]byte(strings.Join(parts, "\x00")))
	return hex.EncodeToString(digest[:12])
}

func applicationKeys(userID string, input ApplicationInput) ([]string, error) {
	canonical, err := canonicalJobURL(input.URL)
	if err != nil {
		return nil, err
	}
	keys := []string{userID + "_" + hashKey("url", canonical)}
	title, org := normalizeWords(input.Title), normalizeWords(input.Organization)
	if title != "" && org != "" {
		keys = append(keys, userID+"_"+hashKey("job", org, title, normalizeWords(input.Location)))
	}
	return keys, nil
}

func validateApplication(input ApplicationInput) error {
	if input.Tier != tierAutofill && input.Tier != tierTailored {
		return requestError{"Choose a supported application type."}
	}
	if !validText(input.Title, 700) || !validText(input.Organization, 500) || !validText(input.Location, 500) {
		return requestError{"Invalid job details."}
	}
	return nil
}

// record charges an application at most once per job. Upgrading an autofill
// application to a tailored one charges only the difference. Free
// applications stay free when upgraded, and charges stop at the monthly cap.
func (b *billingService) record(ctx context.Context, userID string, input ApplicationInput) (ChargeResult, error) {
	if err := validateApplication(input); err != nil {
		return ChargeResult{}, err
	}
	keys, err := applicationKeys(userID, input)
	if err != nil {
		return ChargeResult{}, err
	}
	var result ChargeResult
	err = b.store.Tx(ctx, func(tx Tx) error {
		result = ChargeResult{}
		var user User
		found, err := tx.Get("users", userID, &user)
		if err != nil {
			return err
		}
		if !found {
			return errUnauthorized
		}
		now := b.now()
		month := monthOf(now)
		freeResetsAt, allowanceChanged, err := b.prepareAllowance(ctx, tx, &user, now)
		if err != nil {
			return err
		}
		var existing *Application
		for _, key := range keys {
			var app Application
			ok, err := tx.Get("applications", key, &app)
			if err != nil {
				return err
			}
			if ok && (existing == nil || b.pricing.cents(app.Tier) > b.pricing.cents(existing.Tier)) {
				match := app
				existing = &match
			}
		}
		var usage MonthUsage
		usageID := userID + "_" + month
		if _, err := tx.Get("usage", usageID, &usage); err != nil {
			return err
		}
		usage.UserID, usage.Month = userID, month

		app := Application{
			UserID: userID, ID: keys[0], Title: clip(input.Title, 300), Organization: clip(input.Organization, 200),
			Location: clip(input.Location, 200), URL: clip(input.URL, 2048), Created: now.Unix(),
		}
		previous := 0
		if existing != nil {
			app = *existing
			previous = b.pricing.cents(existing.Tier)
			if b.pricing.cents(input.Tier) <= previous {
				result = ChargeResult{ApplicationID: app.ID, Tier: app.Tier, Duplicate: true, Free: app.Free, Account: b.account(user, usage, month, freeResetsAt)}
				if allowanceChanged {
					return tx.Set("users", userID, user)
				}
				return nil
			}
		} else {
			app.Free = user.Promo != "" || user.Allowance.use(b.pricing.FreeApplications)
			user.Applications++
		}
		price := b.pricing.cents(input.Tier)
		delta := price - previous
		charge := 0
		// A promo also covers an upgrade to a previously paid job. Keep the
		// original charge on that application and on its existing bill.
		if !app.Free && user.Promo == "" {
			charge = min(delta, max(0, b.pricing.MonthlyCapCents-usage.Cents-usage.CreditCents))
		}
		// Prepaid credits are spent first unless the account chose its card
		// first; otherwise the charge goes on the monthly bill for the card.
		paidWith := ""
		switch {
		case charge == 0:
		case user.PayFirst == "card" && user.PaymentReady && !user.PastDue:
			paidWith = "card"
		case user.CreditCents >= charge:
			paidWith = "credits"
		case user.PastDue:
			return errPastDue
		case user.PaymentReady:
			paidWith = "card"
		default:
			return errPaymentRequired
		}
		app.Tier, app.ListCents, app.Updated = input.Tier, price, now.Unix()
		app.ChargedCents += charge
		if input.Title != "" {
			app.Title, app.Organization, app.Location = clip(input.Title, 300), clip(input.Organization, 200), clip(input.Location, 200)
		}
		if paidWith == "credits" {
			user.CreditCents -= charge
			usage.CreditCents += charge
		} else {
			usage.Cents += charge
		}
		if existing == nil {
			usage.Count++
		}
		for _, key := range keys {
			doc := app
			doc.Primary = key == app.ID
			if err := tx.Set("applications", key, doc); err != nil {
				return err
			}
		}
		if err := tx.Set("usage", usageID, usage); err != nil {
			return err
		}
		if err := tx.Set("users", userID, user); err != nil {
			return err
		}
		result = ChargeResult{ApplicationID: app.ID, Tier: app.Tier, Free: app.Free, ChargedCents: charge, PaidWith: paidWith, Account: b.account(user, usage, month, freeResetsAt)}
		return nil
	})
	return result, err
}

func (b *billingService) account(user User, usage MonthUsage, month string, freeResetsAt int64) Account {
	base := b.pricing.FreeApplications
	allowance := user.Allowance
	return Account{
		Email: user.Email, Google: user.Google, Applications: user.Applications,
		FreeLimit:     base,
		FreeRemaining: max(0, base-allowance.Used),
		FreeResetsAt:  freeResetsAt,
		Month:         month, MonthCents: usage.Cents + usage.CreditCents, MonthCreditCents: usage.CreditCents, MonthCount: usage.Count,
		PaymentReady: user.PaymentReady, PastDue: user.PastDue, CreditCents: user.CreditCents,
		CardBrand: user.CardBrand, CardLast4: user.CardLast4, PayFirst: payFirst(user), Promo: user.Promo, UnlimitedAccess: user.Promo != "", Pricing: b.pricing,
	}
}

func (b *billingService) summary(ctx context.Context, userID string) (Account, []Application, error) {
	var account Account
	err := b.store.Tx(ctx, func(tx Tx) error {
		var user User
		var usage MonthUsage
		found, err := tx.Get("users", userID, &user)
		if err != nil || !found {
			return errors.Join(err, errUnauthorized)
		}
		now := b.now()
		month := monthOf(now)
		if _, err := tx.Get("usage", userID+"_"+month, &usage); err != nil {
			return err
		}
		freeResetsAt, changed, err := b.prepareAllowance(ctx, tx, &user, now)
		if err != nil {
			return err
		}
		account = b.account(user, usage, month, freeResetsAt)
		if changed {
			return tx.Set("users", userID, user)
		}
		return nil
	})
	if err != nil {
		return account, nil, err
	}
	apps := []Application{}
	err = b.store.Query(ctx, Query{Collection: "applications", Equal: map[string]any{"userId": userID, "primary": true}, OrderBy: "updated", Descending: true, Limit: 50},
		func(_ string, data []byte) error {
			var app Application
			if err := json.Unmarshal(data, &app); err != nil {
				return err
			}
			apps = append(apps, app)
			return nil
		})
	sort.SliceStable(apps, func(i, j int) bool { return apps[i].Updated > apps[j].Updated })
	return account, apps, err
}

// Promo codes grant unlimited free usage to their first N redeemers.
// The code and its limit come from a cloud secret.
type PromoConfig struct {
	Code  string `json:"code"`
	Limit int    `json:"limit"`
}

type promoSource interface {
	current(ctx context.Context) (PromoConfig, error)
}

type promoCounter struct {
	Redeemed int `json:"redeemed"`
}

var errPromoInvalid = errors.New("That promo code is not valid.")
var errPromoExhausted = errors.New("That promo code has already been claimed by its maximum number of people.")
var errPromoUsed = errors.New("You have already redeemed a promo code.")

func (b *billingService) redeem(ctx context.Context, userID, code string) (Account, error) {
	code = strings.ToUpper(strings.TrimSpace(code))
	if code == "" || len(code) > 64 {
		return Account{}, errPromoInvalid
	}
	config, err := b.promo.current(ctx)
	if err != nil {
		return Account{}, errors.New("Promo codes are unavailable right now. Try again later.")
	}
	expected := strings.ToUpper(strings.TrimSpace(config.Code))
	if expected == "" || config.Limit <= 0 ||
		subtle.ConstantTimeCompare([]byte(expected), []byte(code)) != 1 {
		return Account{}, errPromoInvalid
	}
	var account Account
	err = b.store.Tx(ctx, func(tx Tx) error {
		var user User
		var counter promoCounter
		var usage MonthUsage
		found, err := tx.Get("users", userID, &user)
		if err != nil || !found {
			return errors.Join(err, errUnauthorized)
		}
		counterID := hashKey("promo", expected)
		if _, err := tx.Get("promos", counterID, &counter); err != nil {
			return err
		}
		now := b.now()
		month := monthOf(now)
		if _, err := tx.Get("usage", userID+"_"+month, &usage); err != nil {
			return err
		}
		if user.Promo != "" {
			return errPromoUsed
		}
		if counter.Redeemed >= config.Limit {
			return errPromoExhausted
		}
		freeResetsAt, _, err := b.prepareAllowance(ctx, tx, &user, now)
		if err != nil {
			return err
		}
		counter.Redeemed++
		user.Promo = expected
		if err := tx.Set("promos", counterID, counter); err != nil {
			return err
		}
		if err := tx.Set("users", userID, user); err != nil {
			return err
		}
		account = b.account(user, usage, month, freeResetsAt)
		return nil
	})
	return account, err
}

// cachedPromo refreshes the promo configuration at most once a minute.
type cachedPromo struct {
	load func(context.Context) (PromoConfig, error)
	ttl  time.Duration
	now  func() time.Time

	mu      sync.Mutex
	value   PromoConfig
	fetched time.Time
}

func (c *cachedPromo) current(ctx context.Context) (PromoConfig, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.fetched.IsZero() && c.now().Sub(c.fetched) < c.ttl {
		return c.value, nil
	}
	value, err := c.load(ctx)
	if err != nil {
		if !c.fetched.IsZero() {
			return c.value, nil
		}
		return PromoConfig{}, err
	}
	c.value, c.fetched = value, c.now()
	return value, nil
}

type staticPromo struct{ config PromoConfig }

func (s staticPromo) current(context.Context) (PromoConfig, error) { return s.config, nil }

func payFirst(user User) string {
	if user.PayFirst == "card" {
		return "card"
	}
	return "credits"
}
