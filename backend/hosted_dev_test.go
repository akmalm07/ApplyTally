package main

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"
)

// TestHostedDevServer runs hosted mode with the real model providers from
// .env, an in-memory store, a synthetic Stripe and captured sign-in codes, so a
// developer can use the extension as a signed-in, paying customer locally.
// Run: APPLYTALLY_DEV_HOSTED=1 go test ./backend -run TestHostedDevServer -timeout 0
func TestHostedDevServer(t *testing.T) {
	if os.Getenv("APPLYTALLY_DEV_HOSTED") != "1" {
		t.Skip("manual development server")
	}
	if err := os.Chdir(".."); err == nil {
		loadEnv(".env")
	}
	store := newMemoryStore()
	mail := &captureMailer{codes: map[string]string{}}
	stripe := httptest.NewServer(&fakeStripe{keys: map[string]int{}})
	t.Cleanup(stripe.Close)
	now := time.Now
	client := &http.Client{Timeout: 25 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	promo := PromoConfig{Code: envOr("APPLYTALLY_DEV_PROMO", "EARLY"), Limit: envInt("APPLYTALLY_DEV_PROMO_LIMIT", 2)}
	// With Stripe keys in .env the website's embedded payments run against
	// that Stripe account, test or live; otherwise a synthetic Stripe stands
	// in. With live keys, payments made here charge real cards.
	stripeAPI := stripeClient{client: stripe.Client(), base: stripe.URL, key: "sk_test_synthetic", webhookSecret: "whsec_synthetic", now: now}
	publishable := ""
	if key := os.Getenv("STRIPE_SECRET_KEY"); key != "" {
		publishable = os.Getenv("STRIPE_PUBLISHABLE_KEY")
		live := !strings.Contains(key, "_test_")
		if publishable == "" || strings.Contains(publishable, "_test_") == live {
			t.Fatal("set STRIPE_PUBLISHABLE_KEY to the publishable key from the same Stripe mode as STRIPE_SECRET_KEY")
		}
		stripeAPI = stripeClient{client: client, base: "https://api.stripe.com", key: key, webhookSecret: os.Getenv("STRIPE_WEBHOOK_SECRET"), now: now, catalog: &catalogCache{}}
		if live {
			t.Log("using Stripe LIVE mode: payments charge real cards")
		} else {
			t.Log("using Stripe test mode")
		}
	}
	// TELNYX_API_KEY and TELNYX_FROM in .env send real sign-in emails; codes
	// are still captured for /test/code.
	var mailer mailer = mail
	if os.Getenv("TELNYX_API_KEY") != "" && os.Getenv("TELNYX_FROM") != "" {
		mailer = teeMailer{mail, telnyxMailer{client: client, endpoint: "https://api.telnyx.com/v2/email_messages",
			key: os.Getenv("TELNYX_API_KEY"), from: os.Getenv("TELNYX_FROM"),
			// Mail clients cannot load 127.0.0.1, so the email uses the
			// production logo (or APPLYTALLY_EMAIL_LOGO_URL).
			logoURL: envOr("APPLYTALLY_EMAIL_LOGO_URL", "https://applytally.app/email-logo.png")}}
		t.Log("sending sign-in codes through Telnyx")
	}
	cloud := &cloudServices{
		// GOOGLE_CLIENT_ID from .env enables real Google sign-in locally.
		auth: &authService{store: store, key: []byte("synthetic-signing-key-0123456789abcdef"), mailer: mailer, now: now,
			google:         &googleVerifier{client: client, certsURL: "https://www.googleapis.com/oauth2/v3/certs", now: now},
			googleClientID: os.Getenv("GOOGLE_CLIENT_ID")},
		billing:              &billingService{store: store, pricing: defaultPricing, promo: staticPromo{promo}, now: now},
		stripe:               stripeAPI,
		stripePublishableKey: publishable,
		scheduler:            &googleVerifier{client: http.DefaultClient, certsURL: "http://127.0.0.1:9/", now: now},
		publicURL:            "http://127.0.0.1:3210",
		siteURL:              "http://127.0.0.1:4173",
		dailyRequestLimit:    300,
	}
	app := newHostedServer(newRemoteModels(client), gitHubImporter{base: "https://api.github.com", client: client}, []string{extensionOrigin, firefoxOrigins, "http://localhost:4173"}, cloud)
	userFor := func(email string) (User, bool) {
		var user User
		found := false
		_ = store.Tx(context.Background(), func(tx Tx) error {
			var index emailIndex
			if ok, _ := tx.Get("emails", cloud.auth.digest("email", email), &index); ok {
				found, _ = tx.Get("users", index.UserID, &user)
			}
			return nil
		})
		return user, found
	}
	listener, err := net.Listen("tcp", envOr("APPLYTALLY_FIXTURE_LISTEN", address))
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("hosted development server on %s", listener.Addr())
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		email := r.URL.Query().Get("email")
		switch r.URL.Path {
		case "/test/code":
			mail.mu.Lock()
			code := mail.codes[email]
			mail.mu.Unlock()
			_, _ = w.Write([]byte(code))
		case "/test/user":
			// Simulates Stripe's checkout webhook (card=1) or a used-up free
			// allowance (applications=N), past-due invoice (pastDue=1) or month spend
			// (monthCents=N) for the given account.
			user, ok := userFor(email)
			if !ok {
				http.NotFound(w, r)
				return
			}
			_ = store.Tx(context.Background(), func(tx Tx) error {
				if _, err := tx.Get("users", user.ID, &user); err != nil {
					return err
				}
				if v := r.URL.Query().Get("card"); v != "" {
					user.PaymentReady = v == "1"
					user.StripeCustomer = "cus_1"
				}
				if v := r.URL.Query().Get("pastDue"); v != "" {
					user.PastDue = v == "1"
				}
				if n, err := strconv.Atoi(r.URL.Query().Get("applications")); err == nil {
					user.Applications = n
					if _, _, err := cloud.billing.prepareAllowance(r.Context(), tx, &user, now()); err != nil {
						return err
					}
					user.Allowance.Used = max(0, n)
				}
				var usage MonthUsage
				usageID := user.ID + "_" + monthOf(now())
				if _, err := tx.Get("usage", usageID, &usage); err != nil {
					return err
				}
				if err := tx.Set("users", user.ID, user); err != nil {
					return err
				}
				if n, err := strconv.Atoi(r.URL.Query().Get("monthCents")); err == nil {
					usage.UserID, usage.Month, usage.Cents = user.ID, monthOf(now()), n
					return tx.Set("usage", usageID, usage)
				}
				return nil
			})
			user, _ = userFor(email)
			_ = json.NewEncoder(w).Encode(user)
		default:
			app.ServeHTTP(w, r)
		}
	}), ReadHeaderTimeout: 5 * time.Second, WriteTimeout: 85 * time.Second}
	if err := server.Serve(listener); err != http.ErrServerClosed {
		t.Fatal(err)
	}
}

// teeMailer captures codes and emails and also delivers them.
type teeMailer struct {
	capture *captureMailer
	deliver mailer
}

func (m teeMailer) sendCode(ctx context.Context, email, code string) error {
	_ = m.capture.sendCode(ctx, email, code)
	return m.deliver.sendCode(ctx, email, code)
}

func (m teeMailer) send(ctx context.Context, email Email) error {
	_ = m.capture.send(ctx, email)
	return m.deliver.send(ctx, email)
}
