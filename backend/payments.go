package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"regexp"
	"slices"
	"sort"
	"strconv"
)

// creditPacks are the only amounts, in US cents, a customer may prepay.
var creditPacks = []int{500, 1000, 2000}

// Purchase records one credit pack, keyed by its PaymentIntent ID so a
// payment is credited once however often it is confirmed or retried.
type Purchase struct {
	UserID   string `json:"userId"`
	IntentID string `json:"intentId"`
	Cents    int    `json:"cents"`
	Created  int64  `json:"created"`
}

var validIntent = regexp.MustCompile(`^(pi|seti)_[A-Za-z0-9]{8,64}$`)

var errPaymentPending = errors.New("Your payment is still processing. Your credits appear when it completes.")

// BillingHistory is the website's account page: credit purchases and months.
type BillingHistory struct {
	Account   Account      `json:"account"`
	Purchases []Purchase   `json:"purchases"`
	Months    []MonthUsage `json:"months"`
}

func (c *cloudServices) billingHistory(ctx context.Context, userID string) (BillingHistory, error) {
	account, _, err := c.billing.summary(ctx, userID)
	if err != nil {
		return BillingHistory{}, err
	}
	history := BillingHistory{Account: account, Purchases: []Purchase{}, Months: []MonthUsage{}}
	err = c.auth.store.Query(ctx, Query{Collection: "payments", Equal: map[string]any{"userId": userID}, OrderBy: "created", Descending: true, Limit: 20},
		func(_ string, data []byte) error {
			var purchase Purchase
			if err := json.Unmarshal(data, &purchase); err != nil {
				return err
			}
			history.Purchases = append(history.Purchases, purchase)
			return nil
		})
	if err != nil {
		return history, err
	}
	err = c.auth.store.Query(ctx, Query{Collection: "usage", Equal: map[string]any{"userId": userID}, Limit: 36},
		func(_ string, data []byte) error {
			var usage MonthUsage
			if err := json.Unmarshal(data, &usage); err != nil {
				return err
			}
			usage.StripeCustomer = ""
			history.Months = append(history.Months, usage)
			return nil
		})
	sort.Slice(history.Months, func(i, j int) bool { return history.Months[i].Month > history.Months[j].Month })
	history.Months = history.Months[:min(len(history.Months), 12)]
	return history, err
}

func (c *cloudServices) billingPage(w http.ResponseWriter, r *http.Request) {
	user, _ := currentUser(r)
	history, err := c.billingHistory(r.Context(), user.ID)
	if err != nil {
		log.Printf("billing history: %v", err)
		writeError(w, http.StatusServiceUnavailable, errors.New("Could not load billing. Try again."))
		return
	}
	writeJSON(w, http.StatusOK, history)
}

// buyCredits starts a credit-pack payment the website confirms with Stripe.js.
func (c *cloudServices) buyCredits(w http.ResponseWriter, r *http.Request) {
	user, _ := currentUser(r)
	var input struct{ Cents int }
	if !decode(w, r, &input, 256) {
		return
	}
	if !slices.Contains(creditPacks, input.Cents) {
		writeError(w, http.StatusBadRequest, errors.New("Choose one of the credit packs."))
		return
	}
	customer, err := c.customer(r.Context(), user)
	if err == nil {
		var intent stripeIntent
		if intent, err = c.stripe.createCreditIntent(r.Context(), customer, user.ID, input.Cents); err == nil && intent.ClientSecret != "" {
			writeJSON(w, http.StatusOK, map[string]string{"intent": intent.ID, "clientSecret": intent.ClientSecret})
			return
		}
	}
	log.Printf("credit intent: %v", err)
	writeError(w, http.StatusBadGateway, errBilling)
}

// addCard starts saving a card for monthly billing.
func (c *cloudServices) addCard(w http.ResponseWriter, r *http.Request) {
	user, _ := currentUser(r)
	customer, err := c.customer(r.Context(), user)
	if err == nil {
		var intent stripeIntent
		if intent, err = c.stripe.createCardIntent(r.Context(), customer, user.ID); err == nil && intent.ClientSecret != "" {
			writeJSON(w, http.StatusOK, map[string]string{"intent": intent.ID, "clientSecret": intent.ClientSecret})
			return
		}
	}
	log.Printf("card intent: %v", err)
	writeError(w, http.StatusBadGateway, errBilling)
}

// confirmIntent applies a payment or saved card after the browser confirmed
// it, without waiting for the webhook. The intent is re-read from Stripe and
// must belong to the signed-in account.
func (c *cloudServices) confirmIntent(w http.ResponseWriter, r *http.Request) {
	user, _ := currentUser(r)
	var input struct{ Intent string }
	if !decode(w, r, &input, 256) {
		return
	}
	if !validIntent.MatchString(input.Intent) {
		writeError(w, http.StatusBadRequest, errors.New("Unknown payment."))
		return
	}
	var err error
	if input.Intent[:3] == "pi_" {
		err = c.applyCredits(r.Context(), input.Intent, user.ID)
	} else {
		err = c.applyCard(r.Context(), input.Intent, user.ID)
	}
	switch {
	case errors.Is(err, errPaymentPending):
		writeJSON(w, http.StatusAccepted, map[string]string{"status": "processing", "message": err.Error()})
		return
	case errors.As(err, new(requestError)):
		writeError(w, http.StatusBadRequest, err)
		return
	case err != nil:
		log.Printf("confirm %s: %v", input.Intent, err)
		writeError(w, http.StatusBadGateway, errBilling)
		return
	}
	history, err := c.billingHistory(r.Context(), user.ID)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, errors.New("Payment recorded. Reload to see it."))
		return
	}
	writeJSON(w, http.StatusOK, history)
}

// applyCredits credits a succeeded credit-pack payment exactly once. With
// expectUser empty (webhooks) the owner comes from the intent's metadata.
func (c *cloudServices) applyCredits(ctx context.Context, id, expectUser string) error {
	intent, err := c.stripe.paymentIntent(ctx, id)
	if err != nil {
		return err
	}
	userID := intent.Metadata["applytally_user"]
	cents, _ := strconv.Atoi(intent.Metadata["applytally_credits"])
	if userID == "" || (expectUser != "" && userID != expectUser) || intent.Currency != "usd" ||
		cents != intent.Amount || !slices.Contains(creditPacks, cents) {
		return requestError{"That payment is not an ApplyTally credit purchase for this account."}
	}
	switch intent.Status {
	case "succeeded":
	case "processing":
		return errPaymentPending
	default:
		return requestError{"That payment did not complete."}
	}
	var credited User
	err = c.auth.store.Tx(ctx, func(tx Tx) error {
		credited = User{}
		var purchase Purchase
		done, err := tx.Get("payments", id, &purchase)
		if err != nil || done {
			return err
		}
		var user User
		found, err := tx.Get("users", userID, &user)
		if err != nil || !found {
			return errors.Join(err, errUnauthorized)
		}
		if intent.Customer != "" && user.StripeCustomer != "" && intent.Customer != user.StripeCustomer {
			return requestError{"That payment belongs to a different customer."}
		}
		user.CreditCents += cents
		if err := tx.Set("payments", id, Purchase{UserID: userID, IntentID: id, Cents: cents, Created: c.auth.now().Unix()}); err != nil {
			return err
		}
		if err := tx.Set("users", userID, user); err != nil {
			return err
		}
		credited = user
		return nil
	})
	// Only the call that applied the purchase sends the receipt.
	if err == nil && credited.ID != "" {
		c.notify(ctx, "receipt:"+id, c.creditsReceipt(credited, cents, id))
	}
	return err
}

// applyCard makes a succeeded SetupIntent's card the account's monthly
// billing card, retrying any unpaid invoice with it.
func (c *cloudServices) applyCard(ctx context.Context, id, expectUser string) error {
	intent, err := c.stripe.setupIntent(ctx, id)
	if err != nil {
		return err
	}
	userID := intent.Metadata["applytally_user"]
	if userID == "" || (expectUser != "" && userID != expectUser) {
		return requestError{"That card setup is not for this account."}
	}
	switch intent.Status {
	case "succeeded":
	case "processing":
		return errPaymentPending
	default:
		return requestError{"The card was not saved."}
	}
	card := intent.card()
	var user User
	if err := c.auth.store.Tx(ctx, func(tx Tx) error {
		found, err := tx.Get("users", userID, &user)
		if err != nil || !found {
			return errors.Join(err, errUnauthorized)
		}
		return nil
	}); err != nil {
		return err
	}
	if card.ID == "" || intent.Customer == "" || intent.Customer != user.StripeCustomer {
		return requestError{"That card setup belongs to a different customer."}
	}
	if user.PaymentMethod == card.ID && user.PaymentReady {
		return nil
	}
	if err := c.stripe.setDefaultCard(ctx, intent.Customer, card.ID); err != nil {
		return err
	}
	settled := !user.PastDue || c.stripe.payOpenInvoices(ctx, intent.Customer)
	previous := ""
	err = c.auth.store.Tx(ctx, func(tx Tx) error {
		var current User
		found, err := tx.Get("users", userID, &current)
		if err != nil || !found {
			return errors.Join(err, errUnauthorized)
		}
		previous = current.PaymentMethod
		current.PaymentReady, current.PaymentMethod = true, card.ID
		current.CardBrand, current.CardLast4 = clip(card.Card.Brand, 20), clip(card.Card.Last4, 4)
		if settled {
			current.PastDue = false
		}
		return tx.Set("users", userID, current)
	})
	if err == nil && previous != "" && previous != card.ID {
		if err := c.stripe.detachCard(ctx, previous); err != nil {
			log.Printf("detach replaced card: %v", err)
		}
	}
	return err
}

// removeCard stops monthly billing. It is refused while card charges are
// waiting for their invoice, so a month that was used is still paid.
func (c *cloudServices) removeCard(w http.ResponseWriter, r *http.Request) {
	user, _ := currentUser(r)
	if !user.PaymentReady || user.PaymentMethod == "" {
		writeError(w, http.StatusConflict, errors.New("There is no saved card."))
		return
	}
	owed := false
	err := c.auth.store.Query(r.Context(), Query{Collection: "usage", Equal: map[string]any{"userId": user.ID, "invoiced": false}, Limit: 36},
		func(_ string, data []byte) error {
			var usage MonthUsage
			if json.Unmarshal(data, &usage) == nil && usage.Cents > 0 {
				owed = true
			}
			return nil
		})
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, errors.New("Could not check your bill. Try again."))
		return
	}
	if owed || user.PastDue {
		writeError(w, http.StatusConflict, errors.New("You can remove your card after this month's bill is paid."))
		return
	}
	if err := c.stripe.detachCard(r.Context(), user.PaymentMethod); err != nil {
		writeError(w, http.StatusBadGateway, errBilling)
		return
	}
	if err := c.auth.store.Tx(r.Context(), func(tx Tx) error {
		var current User
		if _, err := tx.Get("users", user.ID, &current); err != nil {
			return err
		}
		current.PaymentReady, current.PaymentMethod, current.CardBrand, current.CardLast4 = false, "", "", ""
		return tx.Set("users", user.ID, current)
	}); err != nil {
		writeError(w, http.StatusServiceUnavailable, errors.New("Could not update your account. Try again."))
		return
	}
	history, err := c.billingHistory(r.Context(), user.ID)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, errors.New("Card removed. Reload to see it."))
		return
	}
	writeJSON(w, http.StatusOK, history)
}

// setPayFirst chooses whether charges use credits or the saved card first
// when the account has both. Either way the other one covers what the first
// cannot, and the monthly ceiling applies to both together.
func (c *cloudServices) setPayFirst(w http.ResponseWriter, r *http.Request) {
	user, _ := currentUser(r)
	var input struct{ PayFirst string }
	if !decode(w, r, &input, 256) {
		return
	}
	if input.PayFirst != "credits" && input.PayFirst != "card" {
		writeError(w, http.StatusBadRequest, errors.New("Choose credits or card."))
		return
	}
	if err := c.auth.store.Tx(r.Context(), func(tx Tx) error {
		var current User
		if _, err := tx.Get("users", user.ID, &current); err != nil {
			return err
		}
		current.PayFirst = ""
		if input.PayFirst == "card" {
			current.PayFirst = "card"
		}
		return tx.Set("users", user.ID, current)
	}); err != nil {
		writeError(w, http.StatusServiceUnavailable, errors.New("Could not save your choice. Try again."))
		return
	}
	history, err := c.billingHistory(r.Context(), user.ID)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, errors.New("Saved. Reload to see it."))
		return
	}
	writeJSON(w, http.StatusOK, history)
}
