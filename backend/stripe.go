package main

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

type stripeClient struct {
	client        *http.Client
	base          string
	key           string
	webhookSecret string
	now           func() time.Time
	// catalog caches the price lookups; nil looks them up on every call.
	catalog *catalogCache
}

// The Stripe catalog created by scripts/stripe-setup.mjs, found by lookup key.
const usageLookupKey = "applytally_usage_cent"

func creditLookupKey(cents int) string { return "applytally_credits_" + strconv.Itoa(cents) }

type stripePrice struct {
	ID         string `json:"id"`
	LookupKey  string `json:"lookup_key"`
	Product    string `json:"product"`
	UnitAmount int    `json:"unit_amount"`
}

type catalogCache struct {
	mu      sync.Mutex
	prices  map[string]stripePrice
	fetched time.Time
	// methods is the "ApplyTally cards" payment method configuration ID.
	methods        string
	methodsFetched time.Time
}

// methodConfigName limits the payment form to card, Google Pay and Apple Pay
// (scripts/stripe-setup.mjs creates it). Newer Stripe API versions choose
// payment methods by configuration rather than per payment.
const methodConfigName = "ApplyTally cards"

// paymentMethods returns the configuration's ID, or "" to use the account's
// default methods.
func (s stripeClient) paymentMethods(ctx context.Context) string {
	if s.key == "" {
		return ""
	}
	if s.catalog != nil {
		s.catalog.mu.Lock()
		defer s.catalog.mu.Unlock()
		if !s.catalog.methodsFetched.IsZero() && s.now().Sub(s.catalog.methodsFetched) < 10*time.Minute {
			return s.catalog.methods
		}
	}
	var list struct {
		Data []struct {
			ID     string `json:"id"`
			Name   string `json:"name"`
			Active bool   `json:"active"`
		} `json:"data"`
	}
	id := ""
	if err := s.call(ctx, http.MethodGet, "/v1/payment_method_configurations?limit=100", nil, "", &list); err != nil {
		log.Printf("stripe payment methods: %v", err)
		return ""
	}
	for _, config := range list.Data {
		if config.Name == methodConfigName && config.Active {
			id = config.ID
		}
	}
	if s.catalog != nil {
		s.catalog.methods, s.catalog.methodsFetched = id, s.now()
	}
	return id
}

// prices returns ApplyTally's catalog by lookup key. Without the catalog,
// payments still work; they are only not linked to products.
func (s stripeClient) prices(ctx context.Context) map[string]stripePrice {
	if s.catalog != nil {
		s.catalog.mu.Lock()
		defer s.catalog.mu.Unlock()
		if s.catalog.prices != nil && s.now().Sub(s.catalog.fetched) < 10*time.Minute {
			return s.catalog.prices
		}
	}
	query := url.Values{"active": {"true"}}
	for _, cents := range creditPacks {
		query.Add("lookup_keys[]", creditLookupKey(cents))
	}
	query.Add("lookup_keys[]", usageLookupKey)
	var list struct {
		Data []stripePrice `json:"data"`
	}
	prices := map[string]stripePrice{}
	if err := s.call(ctx, http.MethodGet, "/v1/prices?"+query.Encode(), nil, "", &list); err != nil {
		log.Printf("stripe catalog: %v", err)
		return prices
	}
	for _, price := range list.Data {
		prices[price.LookupKey] = price
	}
	if s.catalog != nil {
		s.catalog.prices, s.catalog.fetched = prices, s.now()
	}
	return prices
}

var errBilling = errors.New("Billing is unavailable right now. Try again shortly.")

func (s stripeClient) call(ctx context.Context, method, path string, form url.Values, idempotency string, out any) error {
	if s.key == "" {
		return errBilling
	}
	var body io.Reader
	if form != nil {
		body = strings.NewReader(form.Encode())
	}
	req, err := http.NewRequestWithContext(ctx, method, s.base+path, body)
	if err != nil {
		return err
	}
	req.SetBasicAuth(s.key, "")
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if idempotency != "" {
		req.Header.Set("Idempotency-Key", idempotency)
	}
	res, err := s.client.Do(req)
	if err != nil {
		log.Printf("stripe %s %s: %v", method, strings.SplitN(path, "?", 2)[0], err)
		return errBilling
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if err != nil || res.StatusCode >= 300 {
		// Stripe's error message names the problem and never holds card data.
		var failure struct {
			Error struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		_ = json.Unmarshal(data, &failure)
		log.Printf("stripe %s %s: HTTP %d %s", method, strings.SplitN(path, "?", 2)[0], res.StatusCode, clip(failure.Error.Message, 300))
		return errBilling
	}
	if out == nil {
		return nil
	}
	return json.Unmarshal(data, out)
}

func (s stripeClient) createCustomer(ctx context.Context, user User) (string, error) {
	var customer struct{ ID string }
	err := s.call(ctx, http.MethodPost, "/v1/customers", url.Values{
		"email": {user.Email}, "metadata[applytally_user]": {user.ID},
	}, "customer-"+user.ID, &customer)
	return customer.ID, err
}

// stripeIntent is the part of a PaymentIntent or SetupIntent the service
// reads. The browser confirms intents with Stripe.js; the server always
// re-reads them from Stripe before granting credits or saving a card.
type stripeIntent struct {
	ID           string            `json:"id"`
	ClientSecret string            `json:"client_secret"`
	Status       string            `json:"status"`
	Amount       int               `json:"amount"`
	Currency     string            `json:"currency"`
	Customer     string            `json:"customer"`
	Metadata     map[string]string `json:"metadata"`
	// PaymentMethod is expanded on SetupIntents.
	PaymentMethod json.RawMessage `json:"payment_method"`
}

type stripeCard struct {
	ID   string `json:"id"`
	Card struct {
		Brand string `json:"brand"`
		Last4 string `json:"last4"`
	} `json:"card"`
}

// card decodes an expanded payment method; an unexpanded one is only an ID.
func (i stripeIntent) card() stripeCard {
	var method stripeCard
	if json.Unmarshal(i.PaymentMethod, &method) != nil {
		var id string
		_ = json.Unmarshal(i.PaymentMethod, &id)
		method.ID = id
	}
	return method
}

// createCreditIntent starts a one-off payment for a credit pack.
func (s stripeClient) createCreditIntent(ctx context.Context, customer, userID string, cents int) (stripeIntent, error) {
	var intent stripeIntent
	params := url.Values{
		"amount": {strconv.Itoa(cents)}, "currency": {"usd"}, "customer": {customer},
		"automatic_payment_methods[enabled]": {"true"},
		"description":                        {fmt.Sprintf("ApplyTally credits, $%.2f", float64(cents)/100)},
		"metadata[applytally_user]":          {userID},
		"metadata[applytally_credits]":       {strconv.Itoa(cents)},
	}
	// A one-off payment cannot carry a line item, so the credit pack's price
	// and product are recorded on it for reporting.
	if methods := s.paymentMethods(ctx); methods != "" {
		params.Set("payment_method_configuration", methods)
	}
	if price, ok := s.prices(ctx)[creditLookupKey(cents)]; ok && price.UnitAmount == cents {
		params.Set("metadata[applytally_price]", price.ID)
		params.Set("metadata[applytally_product]", price.Product)
	}
	err := s.call(ctx, http.MethodPost, "/v1/payment_intents", params, "", &intent)
	return intent, err
}

// createCardIntent saves a card for monthly, off-session invoices.
func (s stripeClient) createCardIntent(ctx context.Context, customer, userID string) (stripeIntent, error) {
	var intent stripeIntent
	params := url.Values{
		"customer": {customer}, "usage": {"off_session"},
		"automatic_payment_methods[enabled]": {"true"},
		"metadata[applytally_user]":          {userID},
	}
	if methods := s.paymentMethods(ctx); methods != "" {
		params.Set("payment_method_configuration", methods)
	}
	err := s.call(ctx, http.MethodPost, "/v1/setup_intents", params, "", &intent)
	return intent, err
}

func (s stripeClient) paymentIntent(ctx context.Context, id string) (stripeIntent, error) {
	var intent stripeIntent
	err := s.call(ctx, http.MethodGet, "/v1/payment_intents/"+url.PathEscape(id), nil, "", &intent)
	return intent, err
}

func (s stripeClient) setupIntent(ctx context.Context, id string) (stripeIntent, error) {
	var intent stripeIntent
	err := s.call(ctx, http.MethodGet, "/v1/setup_intents/"+url.PathEscape(id)+"?expand%5B%5D=payment_method", nil, "", &intent)
	return intent, err
}

func (s stripeClient) setDefaultCard(ctx context.Context, customer, paymentMethod string) error {
	return s.call(ctx, http.MethodPost, "/v1/customers/"+url.PathEscape(customer), url.Values{
		"invoice_settings[default_payment_method]": {paymentMethod},
	}, "", nil)
}

func (s stripeClient) detachCard(ctx context.Context, paymentMethod string) error {
	return s.call(ctx, http.MethodPost, "/v1/payment_methods/"+url.PathEscape(paymentMethod)+"/detach", url.Values{}, "", nil)
}

// payOpenInvoices retries unpaid invoices with the new default card and
// reports whether none remain open.
func (s stripeClient) payOpenInvoices(ctx context.Context, customer string) bool {
	var list struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if s.call(ctx, http.MethodGet, "/v1/invoices?status=open&limit=10&customer="+url.QueryEscape(customer), nil, "", &list) != nil {
		return false
	}
	paid := true
	for _, invoice := range list.Data {
		var result struct {
			Status string `json:"status"`
		}
		if s.call(ctx, http.MethodPost, "/v1/invoices/"+url.PathEscape(invoice.ID)+"/pay", url.Values{}, "", &result) != nil || result.Status != "paid" {
			paid = false
		}
	}
	return paid
}

// invoiceMonth bills one month's capped usage. Idempotency keys make retries
// of the monthly job safe.
func (s stripeClient) invoiceMonth(ctx context.Context, customer string, usage MonthUsage) (string, error) {
	id := usage.UserID + "-" + usage.Month
	item := url.Values{
		"customer": {customer}, "amount": {strconv.Itoa(usage.Cents)}, "currency": {"usd"},
		"description":                {fmt.Sprintf("ApplyTally applications, %s (%d applications)", usage.Month, usage.Count)},
		"metadata[applytally_usage]": {id},
	}
	// Bill the month as a line of the "ApplyTally monthly usage" product.
	if price, ok := s.prices(ctx)[usageLookupKey]; ok && price.Product != "" {
		item.Del("amount")
		item.Del("currency")
		item.Set("price_data[product]", price.Product)
		item.Set("price_data[currency]", "usd")
		item.Set("price_data[unit_amount]", strconv.Itoa(usage.Cents))
		item.Set("quantity", "1")
	}
	if err := s.call(ctx, http.MethodPost, "/v1/invoiceitems", item, "item-"+id, nil); err != nil {
		return "", err
	}
	var invoice struct{ ID string }
	err := s.call(ctx, http.MethodPost, "/v1/invoices", url.Values{
		"customer": {customer}, "collection_method": {"charge_automatically"}, "auto_advance": {"true"},
		"pending_invoice_items_behavior": {"include"}, "metadata[applytally_usage]": {id},
	}, "invoice-"+id, &invoice)
	return invoice.ID, err
}

// verifyWebhook checks Stripe's v1 HMAC signature with a five-minute tolerance.
func (s stripeClient) verifyWebhook(payload []byte, header string) bool {
	if s.webhookSecret == "" {
		return false
	}
	var stamp string
	var signatures []string
	for _, part := range strings.Split(header, ",") {
		key, value, _ := strings.Cut(strings.TrimSpace(part), "=")
		switch key {
		case "t":
			stamp = value
		case "v1":
			signatures = append(signatures, value)
		}
	}
	seconds, err := strconv.ParseInt(stamp, 10, 64)
	if err != nil {
		return false
	}
	if delta := s.now().Unix() - seconds; delta > 300 || delta < -300 {
		return false
	}
	mac := hmac.New(sha256.New, []byte(s.webhookSecret))
	mac.Write([]byte(stamp + "." + string(payload)))
	expected := hex.EncodeToString(mac.Sum(nil))
	for _, signature := range signatures {
		if hmac.Equal([]byte(signature), []byte(expected)) {
			return true
		}
	}
	return false
}
