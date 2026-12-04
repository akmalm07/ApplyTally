package main

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func emailsTo(m *captureMailer, to, subject string) int {
	count := 0
	for _, email := range m.emails() {
		if email.To == to && strings.Contains(email.Subject, subject) {
			count++
		}
	}
	return count
}

func TestReceiptEmailSentOnce(t *testing.T) {
	handler, f, cloud, stripe, _ := hostedFixture(t)
	user := f.user(t, "receipt@example.test")
	token := cloud.auth.issue(user)
	res := hostedCall(handler, "POST", "/v1/billing/credits", token, `{"cents":1000}`)
	intent := strings.Split(strings.Split(res.Body.String(), `"intent":"`)[1], `"`)[0]
	for i := 0; i < 2; i++ {
		if res := hostedCall(handler, "POST", "/v1/billing/confirm", token, `{"intent":"`+intent+`"}`); res.Code != 200 {
			t.Fatalf("confirm: %d %s", res.Code, res.Body)
		}
	}
	event := []byte(`{"id":"evt_r","type":"payment_intent.succeeded","data":{"object":{"id":"` + intent + `"}}}`)
	hook := httptest.NewRequest("POST", "/v1/billing/webhook", strings.NewReader(string(event)))
	hook.Header.Set("Content-Type", "application/json")
	hook.Header.Set("Stripe-Signature", stripeSignature("whsec_synthetic", f.clock.t.Unix(), event))
	handler.ServeHTTP(httptest.NewRecorder(), hook)
	if got := emailsTo(f.mail, "receipt@example.test", "Receipt: $10.00"); got != 1 {
		t.Fatalf("receipts sent: %d %+v", got, f.mail.emails())
	}
	receipt := f.mail.emails()[len(f.mail.emails())-1]
	text := receipt.Notice.text()
	if !strings.Contains(text, "Credit balance: $10.00") || !strings.Contains(text, "https://applytally.test/account/") {
		t.Fatalf("receipt body: %s", text)
	}
	_ = stripe
}

func TestBillPaidEmailSentOnce(t *testing.T) {
	handler, f, _, _, _ := hostedFixture(t)
	user := f.user(t, "bill@example.test")
	f.setUser(t, user.ID, func(u *User) {
		u.StripeCustomer, u.PaymentReady, u.CardBrand, u.CardLast4 = "cus_9", true, "visa", "4242"
	})
	f.setUsage(t, user.ID, func(u *MonthUsage) { u.Cents, u.Count, u.Invoiced = 435, 61, true })
	month := monthOf(f.clock.t)
	event := []byte(`{"id":"evt_b","type":"invoice.paid","data":{"object":{"id":"in_123456789012","customer":"cus_9","amount_paid":435,"metadata":{"applytally_usage":"` + user.ID + `-` + month + `"}}}}`)
	for i := 0; i < 2; i++ {
		hook := httptest.NewRequest("POST", "/v1/billing/webhook", strings.NewReader(string(event)))
		hook.Header.Set("Content-Type", "application/json")
		hook.Header.Set("Stripe-Signature", stripeSignature("whsec_synthetic", f.clock.t.Unix(), event))
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, hook)
		if res.Code != 200 {
			t.Fatalf("webhook: %d %s", res.Code, res.Body)
		}
	}
	if got := emailsTo(f.mail, "bill@example.test", "is paid"); got != 1 {
		t.Fatalf("bill emails: %d", got)
	}
	text := f.mail.emails()[len(f.mail.emails())-1].Notice.text()
	if !strings.Contains(text, "$4.35 was charged to Visa ···· 4242") || !strings.Contains(text, "Applications: 61") {
		t.Fatalf("bill body: %s", text)
	}
	// Another business's invoice on the same Stripe account is ignored.
	other := []byte(`{"id":"evt_o","type":"invoice.paid","data":{"object":{"id":"in_other","customer":"cus_9","amount_paid":999}}}`)
	hook := httptest.NewRequest("POST", "/v1/billing/webhook", strings.NewReader(string(other)))
	hook.Header.Set("Content-Type", "application/json")
	hook.Header.Set("Stripe-Signature", stripeSignature("whsec_synthetic", f.clock.t.Unix(), other))
	handler.ServeHTTP(httptest.NewRecorder(), hook)
	if got := emailsTo(f.mail, "bill@example.test", "is paid"); got != 1 {
		t.Fatalf("unrelated invoice emailed: %d", got)
	}
}

func TestMonthEndReminders(t *testing.T) {
	_, f, cloud, _, _ := hostedFixture(t)
	ctx := context.Background()
	card := f.user(t, "card-bill@example.test")
	f.setUser(t, card.ID, func(u *User) { u.PaymentReady, u.CardBrand, u.CardLast4 = true, "visa", "4242" })
	f.setUsage(t, card.ID, func(u *MonthUsage) { u.Cents, u.CreditCents, u.Count = 345, 50, 72 })
	credits := f.user(t, "credits-only@example.test")
	f.setUsage(t, credits.ID, func(u *MonthUsage) { u.CreditCents, u.Count = 200, 40 })

	now := f.clock.t.UTC()
	billDate := time.Date(now.Year(), now.Month()+1, 1, 0, 0, 0, 0, time.UTC)
	at := func(daysBefore int) time.Time { return billDate.AddDate(0, 0, -daysBefore).Add(16 * time.Hour) }

	if sent, _ := cloud.sendReminders(ctx, at(5)); sent != 0 {
		t.Fatalf("reminded five days early: %d", sent)
	}
	for _, days := range []int{2, 2, 1} {
		if _, err := cloud.sendReminders(ctx, at(days)); err != nil {
			t.Fatal(err)
		}
	}
	if got := emailsTo(f.mail, "card-bill@example.test", "$3.45 so far this month"); got != 2 {
		t.Fatalf("card reminders: %d, want one two days before and one the day before", got)
	}
	if got := emailsTo(f.mail, "credits-only@example.test", "so far"); got != 0 {
		t.Fatalf("credits-only account reminded: %d", got)
	}
	last := f.mail.emails()[len(f.mail.emails())-1].Notice
	text := last.text()
	if !strings.HasPrefix(last.Lede, "Tomorrow") || !strings.Contains(text, "Monthly spending limit: $20.00") ||
		!strings.Contains(text, "Paid with credits: $0.50") || !strings.Contains(text, "never spend more than $20.00 a month, credits included") {
		t.Fatalf("reminder body: %s", text)
	}
}
