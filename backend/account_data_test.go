package main

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAccountExportAndDeletion(t *testing.T) {
	handler, f, cloud, stripe, issuer := hostedFixture(t)
	ctx := context.Background()
	user := f.user(t, "leaver@example.test")
	f.setUser(t, user.ID, func(u *User) {
		u.PaymentReady = true
		u.Applications = 28
		u.Allowance.Used = 28
		u.StripeCustomer = "cus_1"
	})
	for i := 0; i < 4; i++ {
		if _, err := f.billing.record(ctx, user.ID, job(i, tierAutofill)); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := f.billing.redeem(ctx, user.ID, "EARLY"); err != nil {
		t.Fatal(err)
	}
	user = f.user(t, "leaver@example.test")
	token := cloud.auth.issue(user)

	res := hostedCall(handler, "GET", "/v1/account/export", token, "")
	var export AccountExport
	if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &export) != nil {
		t.Fatalf("export: %d %s", res.Code, res.Body)
	}
	if export.Email != "leaver@example.test" || len(export.Applications) != 4 || len(export.Usage) != 1 || export.Usage[0].Cents != 10 || export.Promo != "EARLY" {
		t.Fatalf("export contents: %+v", export)
	}
	if strings.Contains(res.Body.String(), "cus_1") || strings.Contains(res.Body.String(), "sessionEpoch") {
		t.Fatalf("export leaks internal fields: %s", res.Body)
	}

	if res := hostedCall(handler, "POST", "/v1/account/delete", token, `{"confirm":"someone@example.test"}`); res.Code != 400 {
		t.Fatalf("unconfirmed delete: %d", res.Code)
	}
	if res := hostedCall(handler, "POST", "/v1/account/delete", token, `{"confirm":"leaver@example.test"}`); res.Code != 200 {
		t.Fatalf("delete: %d %s", res.Code, res.Body)
	}
	if res := hostedCall(handler, "GET", "/v1/account", token, ""); res.Code != 401 {
		t.Fatalf("session survives deletion: %d", res.Code)
	}
	remaining := 0
	for _, collection := range []string{"applications", "users", "emails", "codes"} {
		_ = f.store.Query(ctx, Query{Collection: collection}, func(_ string, data []byte) error {
			if strings.Contains(string(data), user.ID) || strings.Contains(string(data), "leaver@") {
				remaining++
			}
			return nil
		})
	}
	if remaining != 0 {
		t.Fatalf("%d documents still reference the deleted account", remaining)
	}

	// Recreating the account keeps the used allowance and the redeemed promo.
	again := f.user(t, "leaver@example.test")
	if again.ID == user.ID || again.Applications != 32 || again.Promo != "EARLY" {
		t.Fatalf("recreated account resets allowance: %+v", again)
	}
	account, _, err := f.billing.summary(ctx, again.ID)
	if err != nil || again.Created != user.Created || !account.UnlimitedAccess || account.FreeRemaining != 0 {
		t.Fatalf("recreated account changed anniversary or restored used slots: %+v %v", account, err)
	}
	if _, err := f.billing.redeem(ctx, again.ID, "EARLY"); err != errPromoUsed {
		t.Fatalf("promo redeemed twice: %v", err)
	}

	// The open month is still invoiced to the deleted account's customer.
	f.clock.t = f.clock.t.AddDate(0, 1, 0)
	now := f.clock.t.Unix()
	bearer := issuer.token(map[string]any{"iss": "https://accounts.google.com", "aud": "https://api.applytally.test/internal/billing/close", "exp": now + 600, "iat": now, "email": "scheduler@project.iam.gserviceaccount.com", "email_verified": true})
	req := httptest.NewRequest("POST", "https://api.applytally.test/internal/billing/close?month=2026-11", nil)
	req.Header.Set("Authorization", "Bearer "+bearer)
	closed := httptest.NewRecorder()
	handler.ServeHTTP(closed, req)
	if closed.Code != 200 || !strings.Contains(closed.Body.String(), `"invoiced":1`) || !strings.Contains(strings.Join(stripe.requests, "\n"), "price_data%5Bunit_amount%5D=10") {
		t.Fatalf("close after deletion: %d %s %v", closed.Code, closed.Body, stripe.requests)
	}
}

func TestSignInEmailsThrottledPerIP(t *testing.T) {
	handler, _, cloud, _, _ := hostedFixture(t)
	cloud.signInsPerIPHour = 2
	send := func(email, forwarded string) int {
		req := httptest.NewRequest("POST", "/v1/auth/email/start", strings.NewReader(`{"email":"`+email+`"}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", "chrome-extension://abc")
		req.Header.Set("X-Forwarded-For", forwarded)
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		return res.Code
	}
	if send("a@example.test", "203.0.113.9") != 200 || send("b@example.test", "198.51.100.1, 203.0.113.9") != 200 {
		t.Fatal("first sign-ins refused")
	}
	if code := send("c@example.test", "1.2.3.4, 203.0.113.9"); code != 429 {
		t.Fatalf("spoofed prefix bypassed the limit: %d", code)
	}
	if send("d@example.test", "203.0.113.10") != 200 {
		t.Fatal("other address throttled")
	}
}
