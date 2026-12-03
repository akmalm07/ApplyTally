package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
)

// tombstone keeps, under the keyed email digest only, what a deleted account
// had used, so deleting and re-creating an account does not reset the free
// allowance or allow a promo code twice. It holds no email address.
type tombstone struct {
	Applications int                   `json:"applications"`
	BonusFree    int                   `json:"bonusFree"`
	Promo        string                `json:"promo"`
	Deleted      int64                 `json:"deleted"`
	Created      int64                 `json:"created,omitempty"`
	Allowance    *applicationAllowance `json:"allowance,omitempty"`
}

// AccountExport is everything the hosted service stores about an account.
type AccountExport struct {
	Exported     int64         `json:"exported"`
	Email        string        `json:"email"`
	Google       bool          `json:"google"`
	Created      int64         `json:"created"`
	PaymentReady bool          `json:"paymentReady"`
	PastDue      bool          `json:"pastDue"`
	Promo        string        `json:"promo"`
	Applications []Application `json:"applications"`
	Usage        []MonthUsage  `json:"usage"`
}

const exportLimit = 5000

func (c *cloudServices) exportAccount(w http.ResponseWriter, r *http.Request) {
	user, _ := currentUser(r)
	result := AccountExport{
		Exported: c.auth.now().Unix(), Email: user.Email, Google: user.Google, Created: user.Created,
		PaymentReady: user.PaymentReady, PastDue: user.PastDue, Promo: user.Promo,
		Applications: []Application{}, Usage: []MonthUsage{},
	}
	err := c.auth.store.Query(r.Context(), Query{Collection: "applications", Equal: map[string]any{"userId": user.ID, "primary": true}, OrderBy: "updated", Descending: true, Limit: exportLimit},
		func(_ string, data []byte) error {
			var app Application
			if err := json.Unmarshal(data, &app); err != nil {
				return err
			}
			result.Applications = append(result.Applications, app)
			return nil
		})
	if err == nil {
		err = c.auth.store.Query(r.Context(), Query{Collection: "usage", Equal: map[string]any{"userId": user.ID}, Limit: 600},
			func(_ string, data []byte) error {
				var usage MonthUsage
				if err := json.Unmarshal(data, &usage); err != nil {
					return err
				}
				usage.StripeCustomer = ""
				result.Usage = append(result.Usage, usage)
				return nil
			})
	}
	if err != nil {
		log.Printf("export account: %v", err)
		writeError(w, http.StatusServiceUnavailable, errors.New("Could not export your data. Try again."))
		return
	}
	w.Header().Set("Content-Disposition", "attachment; filename=applytally-account.json")
	writeJSON(w, http.StatusOK, result)
}

func (c *cloudServices) deleteAccount(w http.ResponseWriter, r *http.Request) {
	user, _ := currentUser(r)
	var input struct{ Confirm string }
	if !decode(w, r, &input, 1024) {
		return
	}
	if confirm, err := normalizeEmail(input.Confirm); err != nil || confirm != user.Email {
		writeError(w, http.StatusBadRequest, errors.New("Type your account email to confirm."))
		return
	}
	if err := c.removeAccount(r.Context(), user); err != nil {
		log.Printf("delete account: %v", err)
		writeError(w, http.StatusServiceUnavailable, errors.New("Could not delete your account. Try again."))
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"deleted": true})
}

// removeAccount deletes the account, its sign-in records and its application
// history. Monthly usage totals stay for invoicing and tax records; any not yet
// invoiced keep the Stripe customer so the monthly close can still bill them.
func (c *cloudServices) removeAccount(ctx context.Context, user User) error {
	store := c.auth.store
	if user.Allowance == nil {
		// Initialize pre-renewal accounts before deleting the history used to
		// count their current allowance.
		if _, _, err := c.billing.summary(ctx, user.ID); err != nil {
			return err
		}
	}
	for {
		var ids []string
		err := store.Query(ctx, Query{Collection: "applications", Equal: map[string]any{"userId": user.ID}, Limit: 200},
			func(id string, _ []byte) error { ids = append(ids, id); return nil })
		if err != nil {
			return err
		}
		if len(ids) == 0 {
			break
		}
		if err := store.Tx(ctx, func(tx Tx) error {
			for _, id := range ids {
				if err := tx.Delete("applications", id); err != nil {
					return err
				}
			}
			return nil
		}); err != nil {
			return err
		}
	}
	var open []string
	err := store.Query(ctx, Query{Collection: "usage", Equal: map[string]any{"userId": user.ID, "invoiced": false}, Limit: 600},
		func(id string, data []byte) error {
			var usage MonthUsage
			if json.Unmarshal(data, &usage) == nil && usage.Cents > 0 {
				open = append(open, id)
			}
			return nil
		})
	if err != nil {
		return err
	}
	emailKey := c.auth.digest("email", user.Email)
	return store.Tx(ctx, func(tx Tx) error {
		var current User
		found, err := tx.Get("users", user.ID, &current)
		if err != nil || !found {
			return err
		}
		usages := make([]MonthUsage, len(open))
		for i, id := range open {
			if _, err := tx.Get("usage", id, &usages[i]); err != nil {
				return err
			}
		}
		var previous tombstone
		if _, err := tx.Get("tombstones", emailKey, &previous); err != nil {
			return err
		}
		for i, id := range open {
			usages[i].StripeCustomer = current.StripeCustomer
			if err := tx.Set("usage", id, usages[i]); err != nil {
				return err
			}
		}
		promo := current.Promo
		if promo == "" {
			promo = previous.Promo
		}
		if err := tx.Set("tombstones", emailKey, tombstone{
			Applications: max(current.Applications, previous.Applications), BonusFree: max(current.BonusFree, previous.BonusFree),
			Promo: promo, Deleted: c.auth.now().Unix(), Created: current.Created, Allowance: current.Allowance,
		}); err != nil {
			return err
		}
		for _, doc := range [][2]string{{"users", user.ID}, {"emails", emailKey}, {"codes", emailKey}} {
			if err := tx.Delete(doc[0], doc[1]); err != nil {
				return err
			}
		}
		return nil
	})
}
