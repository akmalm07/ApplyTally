package main

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"sync/atomic"
	"testing"
	"time"
)

// TestHostedBrowserFixture serves hosted mode on the loopback port for the
// Chromium suite, with an in-memory store, a synthetic Stripe and a test-only
// route that reveals the last emailed sign-in code
// and one that moves the service clock forward.
func TestHostedBrowserFixture(t *testing.T) {
	if os.Getenv("APPLYTALLY_BROWSER_TEST_HOSTED") != "1" {
		t.Skip("started by browser suite")
	}
	store := newMemoryStore()
	mail := &captureMailer{codes: map[string]string{}}
	stripe := httptest.NewServer(&fakeStripe{keys: map[string]int{}})
	t.Cleanup(stripe.Close)
	var offset atomic.Int64
	now := func() time.Time { return time.Now().Add(time.Duration(offset.Load()) * time.Second) }
	cloud := &cloudServices{
		auth:              &authService{store: store, key: []byte("synthetic-signing-key-0123456789abcdef"), mailer: mail, now: now},
		billing:           &billingService{store: store, pricing: defaultPricing, promo: staticPromo{PromoConfig{Code: "EARLY", Limit: 1}}, now: now},
		stripe:            stripeClient{client: stripe.Client(), base: stripe.URL, key: "sk_test_synthetic", webhookSecret: "whsec_synthetic", now: now},
		scheduler:         &googleVerifier{client: http.DefaultClient, certsURL: "http://127.0.0.1:9/", now: now},
		publicURL:         "http://127.0.0.1:3210",
		siteURL:           "http://127.0.0.1:3210",
		dailyRequestLimit: 100,
	}
	// Synthetic model providers, so profile indexing works without keys.
	upstream := httptest.NewServer(&fixtureUpstreams{})
	t.Cleanup(upstream.Close)
	models := remoteModels{
		client: upstream.Client(), openAIBase: upstream.URL, openAIKey: "fixture-openai", chatModel: "fixture-chat",
		embedModel: "fixture-embed", jevEndpoint: upstream.URL + "/systemone", jevKey: "fixture-jev", jevModel: "fixture-jev-model",
	}
	app := newHostedServer(models, gitHubImporter{base: upstream.URL, raw: upstream.URL + "/raw", client: upstream.Client()}, []string{extensionOrigin, firefoxOrigins}, cloud)
	listener, err := net.Listen("tcp", envOr("APPLYTALLY_FIXTURE_LISTEN", address))
	if err != nil {
		t.Fatal(err)
	}
	var backend *http.Server
	backend = &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-ApplyTally-Fixture", "ready")
		if r.URL.Path == "/test/shutdown" {
			go func() { _ = backend.Shutdown(context.Background()) }()
			return
		}
		if r.URL.Path == "/test/clock" {
			seconds, _ := strconv.Atoi(r.URL.Query().Get("advance"))
			offset.Add(int64(seconds))
			return
		}
		if r.URL.Path == "/test/code" {
			mail.mu.Lock()
			code := mail.codes[r.URL.Query().Get("email")]
			mail.mu.Unlock()
			_, _ = w.Write([]byte(code))
			return
		}
		app.ServeHTTP(w, r)
	}), ReadHeaderTimeout: 5 * time.Second}
	t.Cleanup(func() { _ = backend.Shutdown(context.Background()) })
	if err := backend.Serve(listener); err != http.ErrServerClosed {
		t.Fatal(err)
	}
}
