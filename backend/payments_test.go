package main

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCreditsArePrepaidAndSpentBeforeTheCard(t *testing.T) {
	handler, f, cloud, stripe, _ := hostedFixture(t)
	ctx := context.Background()
	user := f.user(t, "credits@example.test")
	f.setUser(t, user.ID, func(u *User) { u.Applications = 30; u.Allowance.Used = 30 })
	token := cloud.auth.issue(user)
	other := cloud.auth.issue(f.user(t, "other@example.test"))
	call := func(method, path, auth, body string) *httptest.ResponseRecorder {
		return hostedCall(handler, method, path, auth, body)
	}
	if res := call("POST", "/v1/billing/credits", token, `{"cents":700}`); res.Code != 400 {
		t.Fatalf("unlisted pack: %d %s", res.Code, res.Body)
	}
	res := call("POST", "/v1/billing/credits", token, `{"cents":500}`)
	var started struct{ Intent, ClientSecret string }
	if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &started) != nil || !strings.HasPrefix(started.Intent, "pi_") || started.ClientSecret == "" {
		t.Fatalf("credit intent: %d %s", res.Code, res.Body)
	}
	if joined := strings.Join(stripe.requests, "\n"); !strings.Contains(joined, "metadata%5Bapplytally_credits%5D=500") || !strings.Contains(joined, "metadata%5Bapplytally_price%5D=price_applytally_credits_500") {
		t.Fatalf("intent metadata: %v", stripe.requests)
	}
	confirm := `{"intent":"` + started.Intent + `"}`
	if res := call("POST", "/v1/billing/confirm", other, confirm); res.Code != 400 {
		t.Fatalf("another account confirmed the payment: %d %s", res.Code, res.Body)
	}
	stripe.status = "processing"
	if res := call("POST", "/v1/billing/confirm", token, confirm); res.Code != 202 {
		t.Fatalf("processing payment: %d %s", res.Code, res.Body)
	}
	stripe.status = ""
	for i := 0; i < 2; i++ {
		if res := call("POST", "/v1/billing/confirm", token, confirm); res.Code != 200 || !strings.Contains(res.Body.String(), `"creditCents":500`) {
			t.Fatalf("confirm %d: %d %s", i, res.Code, res.Body)
		}
	}
	// The webhook for the same payment does not credit it again.
	event := []byte(`{"id":"evt_2","type":"payment_intent.succeeded","data":{"object":{"id":"` + started.Intent + `"}}}`)
	hook := httptest.NewRequest("POST", "/v1/billing/webhook", strings.NewReader(string(event)))
	hook.Header.Set("Content-Type", "application/json")
	hook.Header.Set("Stripe-Signature", stripeSignature("whsec_synthetic", f.clock.t.Unix(), event))
	if res := httptest.NewRecorder(); func() bool { handler.ServeHTTP(res, hook); return res.Code != 200 }() {
		t.Fatalf("webhook rejected: %d %s", res.Code, res.Body)
	}
	result, err := f.billing.record(ctx, user.ID, job(1, tierTailored))
	if err != nil || result.PaidWith != "credits" || result.ChargedCents != 15 || result.Account.CreditCents != 485 {
		t.Fatalf("credit charge: %+v %v", result, err)
	}
	// Upgrading is the 10¢ difference, still from credits.
	result, err = f.billing.record(ctx, user.ID, job(2, tierAutofill))
	if err != nil || result.PaidWith != "credits" || result.Account.CreditCents != 480 {
		t.Fatalf("second credit charge: %+v %v", result, err)
	}
	history, err := cloud.billingHistory(ctx, user.ID)
	if err != nil || len(history.Purchases) != 1 || history.Purchases[0].Cents != 500 || history.Months[0].CreditCents != 20 || history.Months[0].Cents != 0 {
		t.Fatalf("history: %+v %v", history, err)
	}

	// Without enough credits and without a card, the charge is refused.
	f.setUser(t, user.ID, func(u *User) { u.CreditCents = 3 })
	if _, err := f.billing.record(ctx, user.ID, job(3, tierAutofill)); err != errPaymentRequired {
		t.Fatalf("expected payment required, got %v", err)
	}
	// With a card, the charge goes on the monthly bill and credits stay.
	f.setUser(t, user.ID, func(u *User) { u.PaymentReady = true; u.StripeCustomer = "cus_1" })
	result, err = f.billing.record(ctx, user.ID, job(3, tierAutofill))
	if err != nil || result.PaidWith != "card" || result.Account.CreditCents != 3 {
		t.Fatalf("card charge: %+v %v", result, err)
	}
	// A past-due card blocks card charges, but credits still work.
	f.setUser(t, user.ID, func(u *User) { u.PastDue = true; u.CreditCents = 100 })
	if result, err = f.billing.record(ctx, user.ID, job(4, tierAutofill)); err != nil || result.PaidWith != "credits" {
		t.Fatalf("past due with credits: %+v %v", result, err)
	}
	f.setUser(t, user.ID, func(u *User) { u.CreditCents = 0 })
	if _, err := f.billing.record(ctx, user.ID, job(5, tierAutofill)); err != errPastDue {
		t.Fatalf("past due without credits: %v", err)
	}
}

func TestCreditAndCardChargesShareTheMonthlyCap(t *testing.T) {
	f := newBillingFixture(t, PromoConfig{})
	ctx := context.Background()
	user := f.user(t, "cap@example.test")
	f.setUser(t, user.ID, func(u *User) { u.Applications = 30; u.Allowance.Used = 30; u.CreditCents = 1000; u.PaymentReady = true })
	f.setUsage(t, user.ID, func(u *MonthUsage) { u.Cents = 1000; u.CreditCents = 995 })
	result, err := f.billing.record(ctx, user.ID, job(1, tierTailored))
	if err != nil || result.ChargedCents != 5 || result.Account.MonthCents != 2000 || result.Account.CreditCents != 995 {
		t.Fatalf("partial charge at cap: %+v %v", result, err)
	}
	result, err = f.billing.record(ctx, user.ID, job(2, tierTailored))
	if err != nil || result.ChargedCents != 0 || result.Account.CreditCents != 995 {
		t.Fatalf("past the cap: %+v %v", result, err)
	}
}

func TestSavedCardForMonthlyBilling(t *testing.T) {
	handler, f, cloud, stripe, _ := hostedFixture(t)
	ctx := context.Background()
	user := f.user(t, "card@example.test")
	f.setUser(t, user.ID, func(u *User) { u.Applications = 30; u.Allowance.Used = 30; u.PastDue = true })
	token := cloud.auth.issue(user)
	if res := hostedCall(handler, "POST", "/v1/billing/card/remove", token, `{}`); res.Code != 409 {
		t.Fatalf("remove without a card: %d", res.Code)
	}
	res := hostedCall(handler, "POST", "/v1/billing/card", token, `{}`)
	var started struct{ Intent string }
	if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &started) != nil {
		t.Fatalf("card intent: %d %s", res.Code, res.Body)
	}
	res = hostedCall(handler, "POST", "/v1/billing/confirm", token, `{"intent":"`+started.Intent+`"}`)
	if res.Code != 200 || !strings.Contains(res.Body.String(), `"paymentReady":true`) || !strings.Contains(res.Body.String(), `"pastDue":false`) || !strings.Contains(res.Body.String(), `"cardBrand":"visa"`) {
		t.Fatalf("confirm card: %d %s", res.Code, res.Body)
	}
	joined := strings.Join(stripe.requests, "\n")
	if !strings.Contains(joined, "/v1/invoices/in_open/pay") || !strings.Contains(joined, "usage=off_session") {
		t.Fatalf("open invoice not retried or card not off-session: %s", joined)
	}
	if _, err := f.billing.record(ctx, user.ID, job(1, tierAutofill)); err != nil {
		t.Fatal(err)
	}
	if res := hostedCall(handler, "POST", "/v1/billing/card/remove", token, `{}`); res.Code != 409 || !strings.Contains(res.Body.String(), "after this month") {
		t.Fatalf("removed a card with an unbilled month: %d %s", res.Code, res.Body)
	}
	f.setUsage(t, user.ID, func(u *MonthUsage) { u.Invoiced = true })
	res = hostedCall(handler, "POST", "/v1/billing/card/remove", token, `{}`)
	if res.Code != 200 || !strings.Contains(res.Body.String(), `"paymentReady":false`) || !strings.Contains(strings.Join(stripe.requests, "\n"), "/detach") {
		t.Fatalf("remove card: %d %s", res.Code, res.Body)
	}
}

func TestWebsiteOriginAllowed(t *testing.T) {
	handler, _, _, _, _ := hostedFixture(t)
	for origin, want := range map[string]int{"https://applytally.test": 200, "https://applytally.test.evil.example": 403} {
		req := httptest.NewRequest("GET", "https://api.applytally.test/v1/config", nil)
		req.Header.Set("Origin", origin)
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		if res.Code != want {
			t.Errorf("%s: %d, want %d", origin, res.Code, want)
		}
	}
}

func TestPayFirstChoosesCardOrCredits(t *testing.T) {
	handler, f, cloud, _, _ := hostedFixture(t)
	ctx := context.Background()
	user := f.user(t, "priority@example.test")
	f.setUser(t, user.ID, func(u *User) {
		start, _ := allowancePeriod(u.Created, f.clock.t)
		u.Allowance = &applicationAllowance{Start: start.Unix(), Used: f.billing.pricing.FreeApplications}
		u.CreditCents, u.PaymentReady, u.StripeCustomer = 100, true, "cus_1"
	})
	token := cloud.auth.issue(f.user(t, "priority@example.test"))
	if res := hostedCall(handler, "POST", "/v1/billing/priority", token, `{"payFirst":"wallet"}`); res.Code != 400 {
		t.Fatalf("unknown choice: %d", res.Code)
	}
	res := hostedCall(handler, "POST", "/v1/billing/priority", token, `{"payFirst":"card"}`)
	if res.Code != 200 || !strings.Contains(res.Body.String(), `"payFirst":"card"`) {
		t.Fatalf("set card first: %d %s", res.Code, res.Body)
	}
	result, err := f.billing.record(ctx, user.ID, job(1, tierAutofill))
	if err != nil || result.PaidWith != "card" || result.Account.CreditCents != 100 {
		t.Fatalf("card first: %+v %v", result, err)
	}
	// A past-due card is skipped, so credits pay.
	f.setUser(t, user.ID, func(u *User) { u.PastDue = true })
	if result, err = f.billing.record(ctx, user.ID, job(2, tierAutofill)); err != nil || result.PaidWith != "credits" {
		t.Fatalf("past-due card first: %+v %v", result, err)
	}
	f.setUser(t, user.ID, func(u *User) { u.PastDue = false })
	if res := hostedCall(handler, "POST", "/v1/billing/priority", token, `{"payFirst":"credits"}`); res.Code != 200 || !strings.Contains(res.Body.String(), `"payFirst":"credits"`) {
		t.Fatalf("set credits first: %d %s", res.Code, res.Body)
	}
	if result, err = f.billing.record(ctx, user.ID, job(3, tierAutofill)); err != nil || result.PaidWith != "credits" {
		t.Fatalf("credits first: %+v %v", result, err)
	}
}
