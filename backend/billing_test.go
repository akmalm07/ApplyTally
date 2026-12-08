package main

import (
	"context"
	"crypto"
	"crypto/hmac"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type clock struct{ t time.Time }

func (c *clock) now() time.Time { return c.t }

type captureMailer struct {
	mu    sync.Mutex
	codes map[string]string
	sent  []Email
}

func (m *captureMailer) send(_ context.Context, email Email) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.sent = append(m.sent, email)
	return nil
}

func (m *captureMailer) emails() []Email {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]Email(nil), m.sent...)
}

func (m *captureMailer) sendCode(_ context.Context, email, code string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.codes[email] = code
	return nil
}

type billingFixture struct {
	store   *memoryStore
	clock   *clock
	billing *billingService
	auth    *authService
	mail    *captureMailer
}

func newBillingFixture(t *testing.T, promo PromoConfig) billingFixture {
	t.Helper()
	store := newMemoryStore()
	c := &clock{time.Date(2026, 11, 3, 12, 0, 0, 0, time.UTC)}
	mail := &captureMailer{codes: map[string]string{}}
	return billingFixture{
		store: store, clock: c, mail: mail,
		billing: &billingService{store: store, pricing: defaultPricing, promo: staticPromo{promo}, now: c.now},
		auth:    &authService{store: store, key: []byte("synthetic-signing-key-0123456789abcdef"), mailer: mail, now: c.now},
	}
}

func (f billingFixture) user(t *testing.T, email string) User {
	t.Helper()
	user, err := f.auth.upsertUser(context.Background(), email, false)
	if err != nil {
		t.Fatal(err)
	}
	return user
}

func (f billingFixture) setUser(t *testing.T, id string, change func(*User)) {
	t.Helper()
	err := f.store.Tx(context.Background(), func(tx Tx) error {
		var user User
		if _, err := tx.Get("users", id, &user); err != nil {
			return err
		}
		change(&user)
		return tx.Set("users", id, user)
	})
	if err != nil {
		t.Fatal(err)
	}
}

// setUsage edits the account's usage for the fixture's current month.
func (f billingFixture) setUsage(t *testing.T, userID string, change func(*MonthUsage)) {
	t.Helper()
	id := userID + "_" + monthOf(f.clock.now())
	err := f.store.Tx(context.Background(), func(tx Tx) error {
		var usage MonthUsage
		if _, err := tx.Get("usage", id, &usage); err != nil {
			return err
		}
		usage.UserID, usage.Month = userID, monthOf(f.clock.now())
		change(&usage)
		return tx.Set("usage", id, usage)
	})
	if err != nil {
		t.Fatal(err)
	}
}

func job(n int, tier string) ApplicationInput {
	return ApplicationInput{URL: fmt.Sprintf("https://jobs.example.test/role/%d?utm_source=x", n), Title: fmt.Sprintf("Engineer %d", n), Organization: "Northstar", Location: "Boston", Tier: tier}
}

func TestPricingFreeTierCardDedupAndUpgrade(t *testing.T) {
	f := newBillingFixture(t, PromoConfig{})
	ctx := context.Background()
	user := f.user(t, "applicant@example.test")
	for i := 1; i <= 30; i++ {
		result, err := f.billing.record(ctx, user.ID, job(i, tierTailored))
		if err != nil || !result.Free || result.ChargedCents != 0 {
			t.Fatalf("application %d: %+v %v", i, result, err)
		}
	}
	if _, err := f.billing.record(ctx, user.ID, job(31, tierAutofill)); !errors.Is(err, errPaymentRequired) {
		t.Fatalf("31st application without a card: %v", err)
	}
	// A refused charge records nothing.
	account, apps, _ := f.billing.summary(ctx, user.ID)
	if account.Applications != 30 || account.FreeRemaining != 0 || len(apps) != 30 {
		t.Fatalf("after refusal: %+v (%d apps)", account, len(apps))
	}
	// Re-applying to a free job, even upgraded, stays free and needs no card.
	if result, err := f.billing.record(ctx, user.ID, job(3, tierTailored)); err != nil || !result.Duplicate {
		t.Fatalf("duplicate free job: %+v %v", result, err)
	}
	f.setUser(t, user.ID, func(u *User) { u.PaymentReady = true })
	result, err := f.billing.record(ctx, user.ID, job(31, tierAutofill))
	if err != nil || result.ChargedCents != 5 || result.Free {
		t.Fatalf("paid autofill: %+v %v", result, err)
	}
	// Same posting with a different tracking query and trailing slash.
	same := job(31, tierAutofill)
	same.URL = "https://www.jobs.example.test/role/31/?utm_campaign=y#apply"
	if result, err := f.billing.record(ctx, user.ID, same); err != nil || !result.Duplicate || result.ChargedCents != 0 {
		t.Fatalf("same job again: %+v %v", result, err)
	}
	// Tailoring the same application later charges only the difference.
	if result, err := f.billing.record(ctx, user.ID, job(31, tierTailored)); err != nil || result.ChargedCents != 10 || result.Tier != tierTailored {
		t.Fatalf("upgrade: %+v %v", result, err)
	}
	// The same job found on another site (employer, title, location match).
	elsewhere := job(31, tierTailored)
	elsewhere.URL = "https://boards.example.test/northstar/jobs/9911"
	if result, err := f.billing.record(ctx, user.ID, elsewhere); err != nil || !result.Duplicate {
		t.Fatalf("same job on another board: %+v %v", result, err)
	}
	account, apps, _ = f.billing.summary(ctx, user.ID)
	if account.MonthCents != 15 || account.Applications != 31 || len(apps) != 31 || account.MonthCount != 31 {
		t.Fatalf("summary: %+v (%d apps)", account, len(apps))
	}
}

func TestMonthlyCapAndPastDue(t *testing.T) {
	f := newBillingFixture(t, PromoConfig{})
	ctx := context.Background()
	user := f.user(t, "capped@example.test")
	f.setUser(t, user.ID, func(u *User) { u.PaymentReady = true; u.Applications = 30; u.Allowance.Used = 30 })
	total := 0
	for i := 0; i < 140; i++ {
		result, err := f.billing.record(ctx, user.ID, job(1000+i, tierTailored))
		if err != nil {
			t.Fatal(err)
		}
		total += result.ChargedCents
	}
	if total != 2000 {
		t.Fatalf("capped total %d, want 2000", total)
	}
	// The 134th tailored application crosses the cap and is charged 5 cents.
	account, _, _ := f.billing.summary(ctx, user.ID)
	if account.MonthCents != 2000 {
		t.Fatalf("month cents %d", account.MonthCents)
	}
	// A new month starts a new cap.
	f.clock.t = time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	if result, err := f.billing.record(ctx, user.ID, job(5000, tierAutofill)); err != nil || result.ChargedCents != 5 {
		t.Fatalf("next month: %+v %v", result, err)
	}
	f.setUser(t, user.ID, func(u *User) { u.PastDue = true })
	if _, err := f.billing.record(ctx, user.ID, job(5001, tierAutofill)); !errors.Is(err, errPastDue) {
		t.Fatalf("past due: %v", err)
	}
}

func TestApplicationInputValidation(t *testing.T) {
	f := newBillingFixture(t, PromoConfig{})
	user := f.user(t, "input@example.test")
	for _, input := range []ApplicationInput{
		{URL: "javascript:alert(1)", Tier: tierAutofill},
		{URL: "https://user:pw@jobs.example.test/x", Tier: tierAutofill},
		{URL: "https://jobs.example.test/x", Tier: "premium"},
	} {
		_, err := f.billing.record(context.Background(), user.ID, input)
		if !errors.As(err, new(requestError)) {
			t.Fatalf("%+v: %v", input, err)
		}
	}
	a, _ := canonicalJobURL("https://boards.greenhouse.io/acme/jobs/1?gh_jid=42&utm_source=li")
	b, _ := canonicalJobURL("https://boards.greenhouse.io/acme/jobs/1/?utm_medium=x&gh_jid=42")
	if a != b || !strings.Contains(a, "gh_jid=42") {
		t.Fatalf("canonical %q %q", a, b)
	}
}

func TestPromoFirstRedeemersOnly(t *testing.T) {
	f := newBillingFixture(t, PromoConfig{Code: "Launch-Week", Limit: 2})
	ctx := context.Background()
	first, second, third := f.user(t, "a@example.test"), f.user(t, "b@example.test"), f.user(t, "c@example.test")
	if _, err := f.billing.redeem(ctx, first.ID, "nope"); !errors.Is(err, errPromoInvalid) {
		t.Fatalf("invalid code: %v", err)
	}
	account, err := f.billing.redeem(ctx, first.ID, " launch-week ")
	if err != nil || !account.UnlimitedAccess || account.Promo != "LAUNCH-WEEK" {
		t.Fatalf("first: %+v %v", account, err)
	}
	if _, err := f.billing.redeem(ctx, first.ID, "LAUNCH-WEEK"); !errors.Is(err, errPromoUsed) {
		t.Fatalf("repeat: %v", err)
	}
	if _, err := f.billing.redeem(ctx, second.ID, "LAUNCH-WEEK"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.billing.redeem(ctx, third.ID, "LAUNCH-WEEK"); !errors.Is(err, errPromoExhausted) {
		t.Fatalf("third redeemer: %v", err)
	}
	// Raising the limit in the secret reopens the code.
	f.billing.promo = staticPromo{PromoConfig{Code: "LAUNCH-WEEK", Limit: 3}}
	if _, err := f.billing.redeem(ctx, third.ID, "LAUNCH-WEEK"); err != nil {
		t.Fatal(err)
	}
}

func TestPromoWaivesFutureChargesAndKeepsExistingBalances(t *testing.T) {
	ctx := context.Background()
	f := newBillingFixture(t, PromoConfig{Code: "EARLY", Limit: 1})
	user := f.user(t, "promo@example.test")
	f.setUser(t, user.ID, func(u *User) {
		u.Allowance.Used = 30
		u.PaymentReady = true
	})
	if _, err := f.billing.record(ctx, user.ID, job(1, tierAutofill)); err != nil {
		t.Fatal(err)
	}
	f.setUser(t, user.ID, func(u *User) {
		u.PaymentReady = false
		u.PastDue = true
		u.CreditCents = 500
	})
	if _, err := f.billing.redeem(ctx, user.ID, "early"); err != nil {
		t.Fatal(err)
	}
	for i := 1; i <= 75; i++ {
		result, err := f.billing.record(ctx, user.ID, job(i, tierTailored))
		if err != nil || !result.Account.UnlimitedAccess || result.ChargedCents != 0 ||
			result.Account.MonthCents != 5 || result.Account.CreditCents != 500 {
			t.Fatalf("promo job %d: %+v %v", i, result, err)
		}
	}
	account, _, err := f.billing.summary(ctx, user.ID)
	if err != nil || account.Applications != 75 || account.MonthCents != 5 {
		t.Fatalf("promo changed original ledger charge: %+v %v", account, err)
	}
	f.clock.t = f.clock.t.AddDate(0, 1, 0)
	result, err := f.billing.record(ctx, user.ID, job(76, tierAutofill))
	if err != nil || !result.Free || result.Account.CreditCents != 500 {
		t.Fatalf("promo expired on renewal: %+v %v", result, err)
	}
}

func TestPromoConcurrentRedemptionsRespectLimit(t *testing.T) {
	f := newBillingFixture(t, PromoConfig{Code: "FIRST5", Limit: 5})
	var wins atomic.Int32
	var wg sync.WaitGroup
	for i := 0; i < 40; i++ {
		user := f.user(t, fmt.Sprintf("p%d@example.test", i))
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := f.billing.redeem(context.Background(), user.ID, "first5"); err == nil {
				wins.Add(1)
			}
		}()
	}
	wg.Wait()
	if wins.Load() != 5 {
		t.Fatalf("%d redemptions, want 5", wins.Load())
	}
}

func TestCachedPromoRefreshesAndSurvivesOutage(t *testing.T) {
	c := &clock{time.Unix(1000, 0)}
	calls := 0
	limit := 10
	fail := false
	cache := &cachedPromo{ttl: time.Minute, now: c.now, load: func(context.Context) (PromoConfig, error) {
		calls++
		if fail {
			return PromoConfig{}, errors.New("unavailable")
		}
		return PromoConfig{Code: "X", Limit: limit}, nil
	}}
	got, _ := cache.current(context.Background())
	limit = 25
	again, _ := cache.current(context.Background())
	if got.Limit != 10 || again.Limit != 10 || calls != 1 {
		t.Fatalf("cache hit: %+v %+v %d", got, again, calls)
	}
	c.t = c.t.Add(2 * time.Minute)
	if got, _ := cache.current(context.Background()); got.Limit != 25 {
		t.Fatalf("refresh: %+v", got)
	}
	fail = true
	c.t = c.t.Add(2 * time.Minute)
	if got, err := cache.current(context.Background()); err != nil || got.Limit != 25 {
		t.Fatalf("outage: %+v %v", got, err)
	}
}

func TestEmailCodeSignIn(t *testing.T) {
	f := newBillingFixture(t, PromoConfig{})
	ctx := context.Background()
	if err := f.auth.startEmail(ctx, "not an email"); err == nil {
		t.Fatal("accepted invalid email")
	}
	if err := f.auth.startEmail(ctx, "Person@Example.test"); err != nil {
		t.Fatal(err)
	}
	var wait resendWait
	if err := f.auth.startEmail(ctx, "person@example.test"); !errors.As(err, &wait) || wait.seconds != resendGap {
		t.Fatalf("immediate resend: %v", err)
	}
	f.clock.t = f.clock.t.Add(20 * time.Second)
	if err := f.auth.startEmail(ctx, "person@example.test"); !errors.As(err, &wait) || wait.seconds != 10 {
		t.Fatalf("resend after 20s: %v", err)
	}
	f.clock.t = f.clock.t.Add(10 * time.Second)
	if err := f.auth.startEmail(ctx, "person@example.test"); err != nil {
		t.Fatalf("resend after 30s: %v", err)
	}
	code := f.mail.codes["person@example.test"]
	wrong := "000000"
	if code == wrong {
		wrong = "111111"
	}
	if _, err := f.auth.verifyEmail(ctx, "person@example.test", wrong); !errors.Is(err, errCodeInvalid) {
		t.Fatalf("wrong code: %v", err)
	}
	user, err := f.auth.verifyEmail(ctx, "PERSON@example.test", code)
	if err != nil || user.Email != "person@example.test" {
		t.Fatalf("verify: %+v %v", user, err)
	}
	if _, err := f.auth.verifyEmail(ctx, "person@example.test", code); !errors.Is(err, errCodeInvalid) {
		t.Fatalf("code reused: %v", err)
	}
	// Five wrong attempts lock the next code until a new one is sent.
	f.clock.t = f.clock.t.Add(2 * time.Minute)
	_ = f.auth.startEmail(ctx, "person@example.test")
	code = f.mail.codes["person@example.test"]
	for i := 0; i < codeAttempts; i++ {
		_, _ = f.auth.verifyEmail(ctx, "person@example.test", fmt.Sprintf("9%05d", i))
	}
	if _, err := f.auth.verifyEmail(ctx, "person@example.test", code); !errors.Is(err, errCodeInvalid) {
		t.Fatalf("locked code accepted: %v", err)
	}
	// Codes expire.
	f.clock.t = f.clock.t.Add(2 * time.Minute)
	_ = f.auth.startEmail(ctx, "person@example.test")
	code = f.mail.codes["person@example.test"]
	f.clock.t = f.clock.t.Add(codeLifetime + time.Second)
	if _, err := f.auth.verifyEmail(ctx, "person@example.test", code); !errors.Is(err, errCodeInvalid) {
		t.Fatalf("expired code accepted: %v", err)
	}
}

func TestSessionsAndSignOut(t *testing.T) {
	f := newBillingFixture(t, PromoConfig{})
	ctx := context.Background()
	user := f.user(t, "session@example.test")
	token := f.auth.issue(user)
	if got, err := f.auth.authenticate(ctx, "Bearer "+token); err != nil || got.ID != user.ID {
		t.Fatalf("authenticate: %v", err)
	}
	parts := strings.Split(token, ".")
	forged, _ := json.Marshal(sessionClaims{User: user.ID, Expires: f.clock.t.Add(1000 * time.Hour).Unix()})
	for _, bad := range []string{"", token, "Bearer v1." + base64.RawURLEncoding.EncodeToString(forged) + "." + parts[2], "Bearer " + token + "x"} {
		if _, err := f.auth.authenticate(ctx, bad); err == nil {
			t.Fatalf("accepted %q", bad)
		}
	}
	if err := f.auth.signOutEverywhere(ctx, user.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.auth.authenticate(ctx, "Bearer "+token); err == nil {
		t.Fatal("token valid after sign-out")
	}
	f.clock.t = f.clock.t.Add(sessionLifetime + time.Hour)
	updated, _ := f.auth.upsertUser(ctx, "session@example.test", false)
	if _, err := f.auth.authenticate(ctx, "Bearer "+f.auth.issue(updated)); err != nil {
		t.Fatalf("fresh token: %v", err)
	}
}

type testIssuer struct {
	key    *rsa.PrivateKey
	server *httptest.Server
}

func newTestIssuer(t *testing.T) *testIssuer {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	issuer := &testIssuer{key: key}
	issuer.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "public, max-age=600")
		_ = json.NewEncoder(w).Encode(map[string]any{"keys": []map[string]string{{
			"kid": "k1", "kty": "RSA", "alg": "RS256",
			"n": base64.RawURLEncoding.EncodeToString(key.N.Bytes()),
			"e": base64.RawURLEncoding.EncodeToString(big.NewInt(int64(key.E)).Bytes()),
		}}})
	}))
	t.Cleanup(issuer.server.Close)
	return issuer
}

func (i *testIssuer) token(claims map[string]any) string {
	header := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"RS256","kid":"k1","typ":"JWT"}`))
	payload, _ := json.Marshal(claims)
	body := header + "." + base64.RawURLEncoding.EncodeToString(payload)
	digest := sha256.Sum256([]byte(body))
	signature, _ := rsa.SignPKCS1v15(rand.Reader, i.key, crypto.SHA256, digest[:])
	return body + "." + base64.RawURLEncoding.EncodeToString(signature)
}

func TestGoogleSignIn(t *testing.T) {
	f := newBillingFixture(t, PromoConfig{})
	issuer := newTestIssuer(t)
	f.auth.google = &googleVerifier{client: issuer.server.Client(), certsURL: issuer.server.URL, now: f.clock.now}
	f.auth.googleClientID = "client.apps.googleusercontent.com"
	ctx := context.Background()
	now := f.clock.t.Unix()
	claims := func(change func(map[string]any)) string {
		c := map[string]any{"iss": "https://accounts.google.com", "aud": "client.apps.googleusercontent.com",
			"exp": now + 600, "iat": now, "email": "Person@Example.test", "email_verified": true, "nonce": "n-1"}
		if change != nil {
			change(c)
		}
		return issuer.token(c)
	}
	emailUser, _ := f.auth.upsertUser(ctx, "person@example.test", false)
	user, err := f.auth.verifyGoogle(ctx, claims(nil), "n-1")
	if err != nil || user.ID != emailUser.ID || !user.Google {
		t.Fatalf("google links to the email account: %+v %v", user, err)
	}
	for name, token := range map[string]string{
		"audience":   claims(func(c map[string]any) { c["aud"] = "other" }),
		"issuer":     claims(func(c map[string]any) { c["iss"] = "https://evil.example" }),
		"expired":    claims(func(c map[string]any) { c["exp"] = now - 3600 }),
		"unverified": claims(func(c map[string]any) { c["email_verified"] = false }),
		"tampered":   claims(nil)[:40] + "x" + claims(nil)[41:],
	} {
		if _, err := f.auth.verifyGoogle(ctx, token, "n-1"); err == nil {
			t.Fatalf("%s accepted", name)
		}
	}
	if _, err := f.auth.verifyGoogle(ctx, claims(nil), "other-nonce"); err == nil {
		t.Fatal("nonce mismatch accepted")
	}
}

func stripeSignature(secret string, stamp int64, payload []byte) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(strconv.FormatInt(stamp, 10) + "." + string(payload)))
	return fmt.Sprintf("t=%d,v1=%s", stamp, hex.EncodeToString(mac.Sum(nil)))
}

type fakeStripe struct {
	mu       sync.Mutex
	requests []string
	keys     map[string]int
	// intents holds created Payment/SetupIntents by ID as Stripe would return
	// them; status, when set, overrides "succeeded".
	intents map[string]map[string]any
	status  string
}

func (s *fakeStripe) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	body, _ := io.ReadAll(r.Body)
	form, _ := url.ParseQuery(string(body))
	s.requests = append(s.requests, r.Method+" "+r.URL.Path+" "+form.Encode())
	if key := r.Header.Get("Idempotency-Key"); key != "" {
		s.keys[key]++
	}
	if user, _, _ := r.BasicAuth(); user != "sk_test_synthetic" {
		http.Error(w, "bad key", 401)
		return
	}
	if s.intents == nil {
		s.intents = map[string]map[string]any{}
	}
	status := s.status
	if status == "" {
		status = "succeeded"
	}
	switch {
	case r.URL.Path == "/v1/customers":
		_, _ = io.WriteString(w, `{"id":"cus_1"}`)
	case r.Method == "POST" && (r.URL.Path == "/v1/payment_intents" || r.URL.Path == "/v1/setup_intents"):
		prefix := "pi_"
		if r.URL.Path == "/v1/setup_intents" {
			prefix = "seti_"
		}
		id := fmt.Sprintf("%stest%08d", prefix, len(s.intents)+1)
		amount, _ := strconv.Atoi(form.Get("amount"))
		metadata := map[string]string{"applytally_user": form.Get("metadata[applytally_user]")}
		if credits := form.Get("metadata[applytally_credits]"); credits != "" {
			metadata["applytally_credits"] = credits
		}
		intent := map[string]any{"id": id, "client_secret": id + "_secret_x", "amount": amount, "currency": form.Get("currency"),
			"customer": form.Get("customer"), "metadata": metadata}
		if prefix == "seti_" {
			intent["payment_method"] = map[string]any{"id": fmt.Sprintf("pm_%d", len(s.intents)+1), "card": map[string]string{"brand": "visa", "last4": "4242"}}
		}
		s.intents[id] = intent
		_ = json.NewEncoder(w).Encode(intent)
	case r.Method == "GET" && (strings.HasPrefix(r.URL.Path, "/v1/payment_intents/") || strings.HasPrefix(r.URL.Path, "/v1/setup_intents/")):
		intent, ok := s.intents[r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:]]
		if !ok {
			http.Error(w, `{"error":{}}`, 404)
			return
		}
		copied := map[string]any{"status": status}
		for key, value := range intent {
			copied[key] = value
		}
		_ = json.NewEncoder(w).Encode(copied)
	case r.Method == "GET" && r.URL.Path == "/v1/prices":
		prices := []string{}
		for _, key := range r.URL.Query()["lookup_keys[]"] {
			amount := 1
			product := "prod_usage"
			if cents, ok := strings.CutPrefix(key, "applytally_credits_"); ok {
				amount, _ = strconv.Atoi(cents)
				product = "prod_credits"
			}
			prices = append(prices, fmt.Sprintf(`{"id":"price_%s","lookup_key":%q,"product":%q,"unit_amount":%d}`, key, key, product, amount))
		}
		_, _ = io.WriteString(w, `{"data":[`+strings.Join(prices, ",")+`]}`)
	case r.Method == "GET" && r.URL.Path == "/v1/invoices":
		_, _ = io.WriteString(w, `{"data":[{"id":"in_open"}]}`)
	case strings.HasSuffix(r.URL.Path, "/pay"):
		_, _ = io.WriteString(w, `{"status":"paid"}`)
	case r.URL.Path == "/v1/invoices":
		_, _ = io.WriteString(w, `{"id":"in_1"}`)
	default:
		_, _ = io.WriteString(w, `{}`)
	}
}

func hostedFixture(t *testing.T) (http.Handler, billingFixture, *cloudServices, *fakeStripe, *testIssuer) {
	t.Helper()
	f := newBillingFixture(t, PromoConfig{Code: "EARLY", Limit: 1})
	stripe := &fakeStripe{keys: map[string]int{}}
	stripeServer := httptest.NewServer(stripe)
	t.Cleanup(stripeServer.Close)
	issuer := newTestIssuer(t)
	cloud := &cloudServices{
		auth: f.auth, billing: f.billing,
		stripe:            stripeClient{client: stripeServer.Client(), base: stripeServer.URL, key: "sk_test_synthetic", webhookSecret: "whsec_synthetic", now: f.clock.now},
		scheduler:         &googleVerifier{client: issuer.server.Client(), certsURL: issuer.server.URL, now: f.clock.now},
		publicURL:         "https://api.applytally.test",
		siteURL:           "https://applytally.test",
		schedulerAccount:  "scheduler@project.iam.gserviceaccount.com",
		dailyRequestLimit: 2,
	}
	handler := newHostedServer(&fixtureUpstreamsModels{}, gitHubImporter{}, []string{"chrome-extension://abc", firefoxOrigins}, cloud)
	return handler, f, cloud, stripe, issuer
}

// fixtureUpstreamsModels fails every provider call; hosted tests exercise only
// the account boundary in front of the AI routes.
type fixtureUpstreamsModels struct{ remoteModels }

func hostedCall(handler http.Handler, method, path, token, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, "https://api.applytally.test"+path, strings.NewReader(body))
	req.Header.Set("Origin", "chrome-extension://abc")
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, req)
	return recorder
}

func TestHostedAccountFlow(t *testing.T) {
	handler, f, _, stripe, _ := hostedFixture(t)
	if res := hostedCall(handler, "GET", "/v1/config", "", ""); res.Code != 200 || !strings.Contains(res.Body.String(), `"auth":true`) || !strings.Contains(res.Body.String(), `"monthlyCapCents":2000`) {
		t.Fatalf("config: %d %s", res.Code, res.Body)
	}
	if res := hostedCall(handler, "POST", "/v1/analyze", "", `{}`); res.Code != 401 {
		t.Fatalf("anonymous analyze: %d", res.Code)
	}
	evil := httptest.NewRequest("POST", "/v1/auth/email/start", strings.NewReader(`{"email":"x@example.test"}`))
	evil.Header.Set("Origin", "https://evil.example")
	evil.Header.Set("Content-Type", "application/json")
	if res := httptest.NewRecorder(); func() bool { handler.ServeHTTP(res, evil); return res.Code != 403 }() {
		t.Fatal("foreign origin accepted")
	}
	noOrigin := httptest.NewRequest("GET", "https://api.applytally.test/v1/account", nil)
	if res := httptest.NewRecorder(); func() bool { handler.ServeHTTP(res, noOrigin); return res.Code != 401 }() {
		t.Fatal("GET without Origin should reach the session check")
	}
	if res := hostedCall(handler, "OPTIONS", "/v1/account", "", ""); res.Code != 204 || !strings.Contains(res.Header().Get("Access-Control-Allow-Headers"), "Authorization") {
		t.Fatalf("preflight: %d %v", res.Code, res.Header())
	}
	if res := hostedCall(handler, "POST", "/v1/auth/email/start", "", `{"email":"owner@example.test"}`); res.Code != 200 {
		t.Fatalf("start: %d %s", res.Code, res.Body)
	}
	res := hostedCall(handler, "POST", "/v1/auth/email/verify", "", `{"email":"owner@example.test","code":"`+f.mail.codes["owner@example.test"]+`"}`)
	var signed struct {
		Token   string
		Account Account
	}
	if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &signed) != nil || signed.Token == "" || signed.Account.FreeRemaining != 30 {
		t.Fatalf("verify: %d %s", res.Code, res.Body)
	}
	token := signed.Token
	website := hostedCall(handler, "POST", "/v1/auth/website-session", token, `{}`)
	var websiteSession struct{ Token, Email string }
	if website.Code != 200 || json.Unmarshal(website.Body.Bytes(), &websiteSession) != nil ||
		websiteSession.Token == "" || websiteSession.Token == token || websiteSession.Email != "owner@example.test" {
		t.Fatalf("website session: %d %s", website.Code, website.Body)
	}
	if res := hostedCall(handler, "GET", "/v1/account", websiteSession.Token, ""); res.Code != 200 {
		t.Fatalf("website session cannot load the account: %d", res.Code)
	}
	// Daily quota on AI-backed routes (limit 2 in this fixture).
	for i, want := range []int{400, 400, 429} {
		if res := hostedCall(handler, "POST", "/v1/index", token, `{"evidence":[]}`); res.Code != want {
			t.Fatalf("index %d: %d %s", i, res.Code, res.Body)
		}
	}
	for i := 0; i < 30; i++ {
		body, _ := json.Marshal(job(i, tierAutofill))
		if res := hostedCall(handler, "POST", "/v1/applications", token, string(body)); res.Code != 200 {
			t.Fatalf("app %d: %d %s", i, res.Code, res.Body)
		}
	}
	body, _ := json.Marshal(job(99, tierTailored))
	if res := hostedCall(handler, "POST", "/v1/applications", token, string(body)); res.Code != 402 || !strings.Contains(res.Body.String(), "payment_required") {
		t.Fatalf("payment required: %d %s", res.Code, res.Body)
	}
	res = hostedCall(handler, "POST", "/v1/billing/card", token, `{}`)
	var started struct{ Intent, ClientSecret string }
	if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &started) != nil || !strings.HasPrefix(started.Intent, "seti_") || started.ClientSecret == "" {
		t.Fatalf("card intent: %d %s", res.Code, res.Body)
	}
	event := []byte(`{"id":"evt_1","type":"setup_intent.succeeded","data":{"object":{"id":"` + started.Intent + `","customer":"cus_1"}}}`)
	badHook := httptest.NewRequest("POST", "/v1/billing/webhook", strings.NewReader(string(event)))
	badHook.Header.Set("Content-Type", "application/json")
	badHook.Header.Set("Stripe-Signature", stripeSignature("wrong", f.clock.t.Unix(), event))
	if res := httptest.NewRecorder(); func() bool { handler.ServeHTTP(res, badHook); return res.Code != 400 }() {
		t.Fatal("bad signature accepted")
	}
	hook := httptest.NewRequest("POST", "/v1/billing/webhook", strings.NewReader(string(event)))
	hook.Header.Set("Content-Type", "application/json")
	hook.Header.Set("Stripe-Signature", stripeSignature("whsec_synthetic", f.clock.t.Unix(), event))
	hookRes := httptest.NewRecorder()
	handler.ServeHTTP(hookRes, hook)
	if hookRes.Code != 200 {
		t.Fatalf("webhook: %d %s", hookRes.Code, hookRes.Body)
	}
	if res := hostedCall(handler, "POST", "/v1/applications", token, string(body)); res.Code != 200 || !strings.Contains(res.Body.String(), `"chargedCents":15`) {
		t.Fatalf("paid application: %d %s", res.Code, res.Body)
	}
	if res := hostedCall(handler, "GET", "/v1/account", token, ""); res.Code != 200 || !strings.Contains(res.Body.String(), `"monthCents":15`) || !strings.Contains(res.Body.String(), "Engineer 99") {
		t.Fatalf("account: %d %s", res.Code, res.Body)
	}
	if res := hostedCall(handler, "GET", "/v1/billing", token, ""); res.Code != 200 || !strings.Contains(res.Body.String(), `"cardLast4":"4242"`) {
		t.Fatalf("billing: %d %s", res.Code, res.Body)
	}
	if res := hostedCall(handler, "POST", "/v1/promo", token, `{"code":"early"}`); res.Code != 200 || !strings.Contains(res.Body.String(), `"unlimitedAccess":true`) {
		t.Fatalf("promo: %d %s", res.Code, res.Body)
	}
	if !strings.Contains(strings.Join(stripe.requests, "\n"), "invoice_settings%5Bdefault_payment_method%5D=pm_1") {
		t.Fatalf("default payment method not set: %v", stripe.requests)
	}
	if res := hostedCall(handler, "POST", "/v1/auth/signout", token, `{}`); res.Code != 200 {
		t.Fatalf("signout: %d", res.Code)
	}
	if res := hostedCall(handler, "GET", "/v1/account", token, ""); res.Code != 401 {
		t.Fatalf("after signout: %d", res.Code)
	}
}

func TestMonthlyCloseInvoicesOnceWithSchedulerToken(t *testing.T) {
	handler, f, _, stripe, issuer := hostedFixture(t)
	ctx := context.Background()
	user := f.user(t, "invoice@example.test")
	f.setUser(t, user.ID, func(u *User) {
		u.PaymentReady = true
		u.Applications = 30
		u.Allowance.Used = 30
		u.StripeCustomer = "cus_1"
	})
	for i := 0; i < 3; i++ {
		if _, err := f.billing.record(ctx, user.ID, job(i, tierTailored)); err != nil {
			t.Fatal(err)
		}
	}
	f.clock.t = f.clock.t.AddDate(0, 1, 0)
	now := f.clock.t.Unix()
	audience := "https://api.applytally.test/internal/billing/close"
	token := func(email, aud string) string {
		return issuer.token(map[string]any{"iss": "https://accounts.google.com", "aud": aud, "exp": now + 600, "iat": now, "email": email, "email_verified": true})
	}
	closeMonth := func(bearer string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("POST", "https://api.applytally.test/internal/billing/close?month=2026-11", nil)
		req.Header.Set("Authorization", "Bearer "+bearer)
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		return res
	}
	if res := closeMonth(token("someone@example.test", audience)); res.Code != 401 {
		t.Fatalf("wrong caller: %d", res.Code)
	}
	if res := closeMonth(token("scheduler@project.iam.gserviceaccount.com", "https://other")); res.Code != 401 {
		t.Fatalf("wrong audience: %d", res.Code)
	}
	if res := closeMonth(token("scheduler@project.iam.gserviceaccount.com", audience)); res.Code != 200 || !strings.Contains(res.Body.String(), `"invoiced":1`) {
		t.Fatalf("close: %d %s", res.Code, res.Body)
	}
	if res := closeMonth(token("scheduler@project.iam.gserviceaccount.com", audience)); res.Code != 200 || !strings.Contains(res.Body.String(), `"invoiced":0`) {
		t.Fatalf("second close: %d %s", res.Code, res.Body)
	}
	joined := strings.Join(stripe.requests, "\n")
	if !strings.Contains(joined, "price_data%5Bunit_amount%5D=45") || !strings.Contains(joined, "price_data%5Bproduct%5D=prod_usage") || strings.Count(joined, "/v1/invoices ") != 1 {
		t.Fatalf("stripe requests: %s", joined)
	}
}

func TestLocalModeUnchanged(t *testing.T) {
	handler := newServer(&fixtureUpstreamsModels{}, gitHubImporter{}, "chrome-extension://abc")
	req := httptest.NewRequest("GET", "http://127.0.0.1:3210/v1/config", nil)
	req.Header.Set("Origin", "chrome-extension://abc")
	res := httptest.NewRecorder()
	handler.ServeHTTP(res, req)
	if res.Code != 200 || !strings.Contains(res.Body.String(), `"auth":false`) {
		t.Fatalf("local config: %d %s", res.Code, res.Body)
	}
	req = httptest.NewRequest("POST", "http://127.0.0.1:3210/v1/applications", strings.NewReader("{}"))
	req.Header.Set("Origin", "chrome-extension://abc")
	req.Header.Set("Content-Type", "application/json")
	res = httptest.NewRecorder()
	handler.ServeHTTP(res, req)
	if res.Code != 404 && res.Code != 405 {
		t.Fatalf("billing route in local mode: %d", res.Code)
	}
}
