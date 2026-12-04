package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestFileStoreSurvivesRestart(t *testing.T) {
	dir := t.TempDir()
	ctx := context.Background()
	store, err := newFileStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	type doc struct {
		Name  string `json:"name"`
		Count int    `json:"count"`
	}
	write := func(s *fileStore, work func(Tx) error) {
		t.Helper()
		if err := s.Tx(ctx, work); err != nil {
			t.Fatal(err)
		}
	}
	write(store, func(tx Tx) error {
		_ = tx.Set("users", "a", doc{"Ada", 1})
		return tx.Set("users", "b", doc{"Ben", 2})
	})
	write(store, func(tx Tx) error { return tx.Delete("users", "b") })
	write(store, func(tx Tx) error { return tx.Set("usage", "a_2026-12", doc{"Ada", 3}) })
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	// A crash in the middle of a write leaves a final line without a newline.
	journal, _ := os.OpenFile(filepath.Join(dir, "journal.jsonl"), os.O_APPEND|os.O_WRONLY, 0o600)
	_, _ = journal.WriteString(`{"users":{"c":{"name":"Cy"`)
	journal.Close()

	reopened, err := newFileStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	var got doc
	var foundA, foundB, foundC bool
	write(reopened, func(tx Tx) error {
		foundA, _ = tx.Get("users", "a", &got)
		foundB, _ = tx.Get("users", "b", &doc{})
		foundC, _ = tx.Get("users", "c", &doc{})
		return nil
	})
	if !foundA || got.Name != "Ada" || foundB || foundC {
		t.Fatalf("after restart: a=%v %+v b=%v c=%v", foundA, got, foundB, foundC)
	}
	count := 0
	_ = reopened.Query(ctx, Query{Collection: "usage", Equal: map[string]any{"name": "Ada"}}, func(string, []byte) error { count++; return nil })
	if count != 1 {
		t.Fatalf("query after restart: %d", count)
	}
	// Restart compacted everything into the snapshot.
	if info, err := os.Stat(filepath.Join(dir, "journal.jsonl")); err != nil || info.Size() != 0 {
		t.Fatalf("journal not compacted: %v %v", info, err)
	}
	// A failed transaction writes nothing.
	_ = reopened.Tx(ctx, func(tx Tx) error { _ = tx.Set("users", "d", doc{"Di", 4}); return os.ErrInvalid })
	reopened.Close()
	again, err := newFileStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer again.Close()
	var foundD bool
	write(again, func(tx Tx) error { foundD, _ = tx.Get("users", "d", &doc{}); return nil })
	if foundD {
		t.Fatal("aborted transaction was stored")
	}
}

func TestInternalMonthlyClose(t *testing.T) {
	_, f, cloud, stripe, _ := hostedFixture(t)
	ctx := context.Background()
	user := f.user(t, "monthly@example.test")
	f.setUser(t, user.ID, func(u *User) {
		start, _ := allowancePeriod(u.Created, f.clock.t)
		u.PaymentReady, u.StripeCustomer = true, "cus_1"
		u.Allowance = &applicationAllowance{Start: start.Unix(), Used: f.billing.pricing.FreeApplications}
	})
	for i := 0; i < 2; i++ {
		if _, err := f.billing.record(ctx, user.ID, job(i, tierAutofill)); err != nil {
			t.Fatal(err)
		}
	}
	month := monthOf(f.clock.t)
	next := f.clock.t.AddDate(0, 1, 0)
	at := func(day, hour int) time.Time {
		return time.Date(next.Year(), next.Month(), day, hour, 0, 0, 0, time.UTC)
	}
	invoices := func() int {
		count := 0
		for _, request := range stripe.requests {
			if strings.HasPrefix(request, "POST /v1/invoices ") {
				count++
			}
		}
		return count
	}
	attempted := map[string]bool{}
	cloud.closeIfDue(ctx, at(5, 12), attempted)
	cloud.closeIfDue(ctx, at(1, 3), attempted)
	if invoices() != 0 {
		t.Fatalf("invoiced outside the window: %v", stripe.requests)
	}
	cloud.closeIfDue(ctx, at(1, 6), attempted)
	cloud.closeIfDue(ctx, at(1, 6), attempted)
	cloud.closeIfDue(ctx, at(2, 9), attempted)
	var usage MonthUsage
	_ = f.store.Tx(ctx, func(tx Tx) error { _, err := tx.Get("usage", user.ID+"_"+month, &usage); return err })
	if !usage.Invoiced || usage.Cents != 10 || invoices() != 1 {
		t.Fatalf("month not invoiced exactly once: %+v %v", usage, stripe.requests)
	}
}

func TestInternalScheduleSendsReminders(t *testing.T) {
	_, f, cloud, _, _ := hostedFixture(t)
	ctx := context.Background()
	user := f.user(t, "self-hosted@example.test")
	f.setUser(t, user.ID, func(u *User) { u.PaymentReady, u.CardBrand, u.CardLast4 = true, "visa", "4242" })
	f.setUsage(t, user.ID, func(u *MonthUsage) { u.Cents, u.Count = 120, 24 })
	now := f.clock.t.UTC()
	billDate := time.Date(now.Year(), now.Month()+1, 1, 0, 0, 0, 0, time.UTC)
	morning := billDate.AddDate(0, 0, -2).Add(9 * time.Hour)
	afternoon := billDate.AddDate(0, 0, -2).Add(16 * time.Hour)
	cloud.remindIfDue(ctx, morning)
	if got := emailsTo(f.mail, "self-hosted@example.test", "so far"); got != 0 {
		t.Fatalf("reminded before 16:00: %d", got)
	}
	cloud.remindIfDue(ctx, afternoon)
	cloud.remindIfDue(ctx, afternoon.Add(time.Hour))
	if got := emailsTo(f.mail, "self-hosted@example.test", "$1.20 so far"); got != 1 {
		t.Fatalf("hourly runs sent %d reminders, want 1", got)
	}
}
