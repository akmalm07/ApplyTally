package main

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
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
	promo := PromoConfig{Code: envOr("APPLYTALLY_DEV_PROMO", "EARLY"), Limit: envInt("APPLYTALLY_DEV_PROMO_LIMIT", 2), FreeApplications: 5}
	cloud := &cloudServices{
		auth:              &authService{store: store, key: []byte("synthetic-signing-key-0123456789abcdef"), mailer: mail, now: now},
		billing:           &billingService{store: store, pricing: defaultPricing, promo: staticPromo{promo}, now: now},
		stripe:            stripeClient{client: stripe.Client(), base: stripe.URL, key: "sk_test_synthetic", webhookSecret: "whsec_synthetic", now: now},
		scheduler:         &googleVerifier{client: http.DefaultClient, certsURL: "http://127.0.0.1:9/", now: now},
		publicURL:         "http://127.0.0.1:3210",
		siteURL:           "http://127.0.0.1:4173",
		dailyRequestLimit: 300,
	}
	app := newHostedServer(newRemoteModels(client), gitHubImporter{base: "https://api.github.com", client: client}, append([]string{extensionOrigin}, anyInstallOrigins...), cloud)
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
