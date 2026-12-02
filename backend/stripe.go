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
	"time"
)

type stripeClient struct {
	client        *http.Client
	base          string
	key           string
	webhookSecret string
	now           func() time.Time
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
		return errBilling
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if err != nil || res.StatusCode >= 300 {
		log.Printf("stripe %s %s: HTTP %d", method, path, res.StatusCode)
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

func (s stripeClient) setupCheckout(ctx context.Context, customer, userID, successURL, cancelURL string) (string, error) {
	var session struct{ URL string }
	err := s.call(ctx, http.MethodPost, "/v1/checkout/sessions", url.Values{
		"mode": {"setup"}, "customer": {customer}, "currency": {"usd"},
		"payment_method_types[]": {"card"}, "client_reference_id": {userID},
		"success_url": {successURL}, "cancel_url": {cancelURL},
		"setup_intent_data[metadata][applytally_user]": {userID},
	}, "", &session)
	return session.URL, err
}

func (s stripeClient) portal(ctx context.Context, customer, returnURL string) (string, error) {
	var session struct{ URL string }
	err := s.call(ctx, http.MethodPost, "/v1/billing_portal/sessions", url.Values{
		"customer": {customer}, "return_url": {returnURL},
	}, "", &session)
	return session.URL, err
}

func (s stripeClient) setDefaultPaymentMethod(ctx context.Context, setupIntent string) (string, error) {
	var intent struct {
		Customer      string `json:"customer"`
		PaymentMethod string `json:"payment_method"`
		Status        string `json:"status"`
	}
	if err := s.call(ctx, http.MethodGet, "/v1/setup_intents/"+url.PathEscape(setupIntent), nil, "", &intent); err != nil {
		return "", err
	}
	if intent.Status != "succeeded" || intent.PaymentMethod == "" || intent.Customer == "" {
		return "", errBilling
	}
	return intent.Customer, s.call(ctx, http.MethodPost, "/v1/customers/"+url.PathEscape(intent.Customer), url.Values{
		"invoice_settings[default_payment_method]": {intent.PaymentMethod},
	}, "", nil)
}

// invoiceMonth bills one month's capped usage. Idempotency keys make retries
// of the monthly job safe.
func (s stripeClient) invoiceMonth(ctx context.Context, customer string, usage MonthUsage) (string, error) {
	id := usage.UserID + "-" + usage.Month
	if err := s.call(ctx, http.MethodPost, "/v1/invoiceitems", url.Values{
		"customer": {customer}, "amount": {strconv.Itoa(usage.Cents)}, "currency": {"usd"},
		"description":                {fmt.Sprintf("ApplyTally applications, %s (%d applications)", usage.Month, usage.Count)},
		"metadata[applytally_usage]": {id},
	}, "item-"+id, nil); err != nil {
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
