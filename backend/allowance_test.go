package main

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestAllowanceRenewsFromSignupThroughShortMonths(t *testing.T) {
	ctx := context.Background()
	f := newBillingFixture(t, PromoConfig{})
	f.clock.t = time.Date(2028, 1, 31, 19, 45, 0, 0, time.UTC)
	user := f.user(t, "anniversary@example.test")
	for number := 1; number <= 29; number++ {
		result, err := f.billing.record(ctx, user.ID, job(number, tierAutofill))
		if err != nil || !result.Free || result.Account.FreeRemaining != 30-number {
			t.Fatalf("application %d: %+v %v", number, result, err)
		}
	}
	february := time.Date(2028, 2, 29, 19, 45, 0, 0, time.UTC)
	f.clock.t = february.Add(-time.Second)
	lastFree, err := f.billing.record(ctx, user.ID, job(30, tierAutofill))
	if err != nil || !lastFree.Free || lastFree.Account.FreeRemaining != 0 || lastFree.Account.FreeResetsAt != february.Unix() {
		t.Fatalf("last free slot just before renewal: %+v %v", lastFree, err)
	}
	if _, err := f.billing.record(ctx, user.ID, job(31, tierAutofill)); !errors.Is(err, errPaymentRequired) {
		t.Fatalf("still no free slots before renewal: %v", err)
	}
	f.clock.t = february
	march := time.Date(2028, 3, 31, 19, 45, 0, 0, time.UTC)
	account, _, err := f.billing.summary(ctx, user.ID)
	if err != nil || account.FreeLimit != 30 || account.FreeRemaining != 30 || account.FreeResetsAt != march.Unix() || account.Applications != 30 {
		t.Fatalf("renewed allowance: %+v %v", account, err)
	}
	for _, tier := range []string{tierAutofill, tierTailored} {
		repeated, err := f.billing.record(ctx, user.ID, job(1, tier))
		if err != nil || repeated.Account.FreeRemaining != 30 || repeated.ChargedCents != 0 {
			t.Fatalf("repeat or upgrade used this period's allowance: %+v %v", repeated, err)
		}
	}
	result, err := f.billing.record(ctx, user.ID, job(31, tierAutofill))
	if err != nil || !result.Free || result.Account.FreeRemaining != 29 {
		t.Fatalf("first new job after renewal: %+v %v", result, err)
	}
}

func TestAllowanceBackfillsOnlyCurrentDistinctJobs(t *testing.T) {
	ctx := context.Background()
	f := newBillingFixture(t, PromoConfig{})
	user := f.user(t, "existing@example.test")
	f.clock.t = time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	start, next := allowancePeriod(user.Created, f.clock.now())
	f.setUser(t, user.ID, func(u *User) {
		u.Allowance = nil
		u.Applications = 22
	})
	if err := f.store.Tx(ctx, func(tx Tx) error {
		for _, app := range []Application{
			{UserID: user.ID, ID: "old", Primary: true, Created: start.Unix() - 1, Updated: f.clock.now().Unix()},
			{UserID: user.ID, ID: "new", Primary: true, Created: start.Unix()},
			{UserID: user.ID, ID: "alias", Primary: false, Created: start.Unix()},
		} {
			if err := tx.Set("applications", app.ID, app); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	account, _, err := f.billing.summary(ctx, user.ID)
	if err != nil || account.FreeLimit != 30 || account.FreeRemaining != 29 || account.FreeResetsAt != next.Unix() {
		t.Fatalf("migrated allowance: %+v %v", account, err)
	}
	result, err := f.billing.record(ctx, user.ID, job(1, tierAutofill))
	if err != nil || !result.Free || result.Account.FreeRemaining != 28 {
		t.Fatalf("new job after migration: %+v %v", result, err)
	}
}
