package main

import (
	"context"
	"time"
)

const legacyFreeApplications = 20

type applicationAllowance struct {
	Start          int64 `json:"start"`
	Used           int   `json:"used"`
	BonusRemaining int   `json:"bonusRemaining"`
	BonusUsed      int   `json:"bonusUsed"`
}

// Every renewal uses the original signup day and time in UTC. A shorter
// month uses its last day without moving future anniversaries.
func allowancePeriod(created int64, now time.Time) (start, next time.Time) {
	anchor := time.Unix(created, 0).UTC()
	now = now.UTC()
	anniversary := func(month time.Time) time.Time {
		lastDay := time.Date(month.Year(), month.Month()+1, 0, 0, 0, 0, 0, time.UTC).Day()
		return time.Date(month.Year(), month.Month(), min(anchor.Day(), lastDay),
			anchor.Hour(), anchor.Minute(), anchor.Second(), 0, time.UTC)
	}
	month := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)
	start = anniversary(month)
	if now.Before(start) {
		month = month.AddDate(0, -1, 0)
		start = anniversary(month)
	}
	return start, anniversary(month.AddDate(0, 1, 0))
}

func legacyBonusRemaining(applications, bonus int) int {
	return max(0, bonus-max(0, applications-legacyFreeApplications))
}

// prepareAllowance lazily counts existing jobs from the current period once
// for accounts created before recurring allowances. It counts primary records
// by original creation time so URL aliases and later upgrades do not use slots.
func (b *billingService) prepareAllowance(ctx context.Context, tx Tx, user *User, now time.Time) (int64, bool, error) {
	start, next := allowancePeriod(user.Created, now)
	if user.Allowance == nil {
		used := 0
		if user.Applications > 0 && b.pricing.FreeApplications > 0 {
			var err error
			used, err = tx.Count(ctx, Query{
				Collection: "applications",
				Equal:      map[string]any{"userId": user.ID, "primary": true},
				AtLeast:    map[string]int64{"created": start.Unix()},
				OrderBy:    "created",
				Limit:      b.pricing.FreeApplications,
			})
			if err != nil {
				return 0, false, err
			}
		}
		user.Allowance = &applicationAllowance{
			Start:          start.Unix(),
			Used:           used,
			BonusRemaining: legacyBonusRemaining(user.Applications, user.BonusFree),
		}
		return next.Unix(), true, nil
	}
	if user.Allowance.Start < start.Unix() {
		user.Allowance.Start = start.Unix()
		user.Allowance.Used = 0
		user.Allowance.BonusUsed = 0
		return next.Unix(), true, nil
	}
	return next.Unix(), false, nil
}

func (a *applicationAllowance) use(base int) bool {
	if a.Used < base {
		a.Used++
		return true
	}
	if a.BonusRemaining > 0 {
		a.BonusRemaining--
		a.BonusUsed++
		return true
	}
	return false
}
