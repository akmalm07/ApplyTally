package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestTelnyxMailerRequest(t *testing.T) {
	var got map[string]any
	var auth string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth = r.Header.Get("Authorization")
		_ = json.NewDecoder(r.Body).Decode(&got)
		w.WriteHeader(http.StatusAccepted)
	}))
	defer server.Close()
	m := telnyxMailer{client: server.Client(), endpoint: server.URL, key: "KEY_synthetic", from: "login@mail.applytally.test", logoURL: "https://applytally.test/email-logo.png"}
	if err := m.sendCode(context.Background(), "someone@example.test", "123456"); err != nil {
		t.Fatal(err)
	}
	if auth != "Bearer KEY_synthetic" || got["from"] != "login@mail.applytally.test" || !strings.Contains(got["text_body"].(string), "123456") {
		t.Fatalf("request: %q %v", auth, got)
	}
	html, _ := got["html_body"].(string)
	if !strings.Contains(html, `src="https://applytally.test/email-logo.png"`) || !strings.Contains(html, ">123456<") {
		t.Fatalf("html body: %s", html)
	}
	if to, _ := got["to"].([]any); len(to) != 1 || to[0] != "someone@example.test" {
		t.Fatalf("to: %v", got["to"])
	}
	failing := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusUnprocessableEntity) }))
	defer failing.Close()
	m.endpoint = failing.URL
	if err := m.sendCode(context.Background(), "someone@example.test", "123456"); err == nil {
		t.Fatal("a rejected email was reported as sent")
	}
}

func TestGmailSpellingsShareOneAccount(t *testing.T) {
	for raw, want := range map[string]string{
		"A.Kmal+jobs@Gmail.com":   "akmal@gmail.com",
		"akmal@googlemail.com":    "akmal@gmail.com",
		"first.last@example.test": "first.last@example.test",
		"name+tag@example.test":   "name+tag@example.test",
	} {
		if got, err := normalizeEmail(raw); err != nil || got != want {
			t.Errorf("%s: %q %v, want %q", raw, got, err, want)
		}
	}
	f := newBillingFixture(t, PromoConfig{})
	ctx := context.Background()
	if err := f.auth.startEmail(ctx, "a.kmal+jobs@gmail.com"); err != nil {
		t.Fatal(err)
	}
	code := f.mail.codes["akmal@gmail.com"]
	byCode, err := f.auth.verifyEmail(ctx, "a.kmal+jobs@gmail.com", code)
	if err != nil {
		t.Fatal(err)
	}
	byGoogle, err := f.auth.upsertUser(ctx, "akmal@gmail.com", true)
	if err != nil || byGoogle.ID != byCode.ID || !byGoogle.Google {
		t.Fatalf("Google and a dotted code sign-in made different accounts: %+v %+v %v", byCode, byGoogle, err)
	}
}

func TestGoogleSignInAcceptsTheExtensionClient(t *testing.T) {
	handler, f, cloud, _, issuer := hostedFixture(t)
	cloud.auth.google = &googleVerifier{client: issuer.server.Client(), certsURL: issuer.server.URL, now: f.clock.now}
	cloud.auth.googleClientID = "web-client.apps.googleusercontent.test"
	cloud.auth.googleExtensionClientID = "extension-client.apps.googleusercontent.test"
	res := hostedCall(handler, "GET", "/v1/config", "", "")
	if !strings.Contains(res.Body.String(), `"googleExtensionClientId":"extension-client.apps.googleusercontent.test"`) {
		t.Fatalf("config: %s", res.Body)
	}
	now := f.clock.t.Unix()
	for _, audience := range []string{cloud.auth.googleClientID, cloud.auth.googleExtensionClientID} {
		token := issuer.token(map[string]any{"iss": "https://accounts.google.com", "aud": audience, "exp": now + 600, "iat": now,
			"email": "both-clients@example.test", "email_verified": true, "nonce": "n-1"})
		if _, err := cloud.auth.verifyGoogle(context.Background(), token, "n-1"); err != nil {
			t.Fatalf("token for %s refused: %v", audience, err)
		}
	}
	other := issuer.token(map[string]any{"iss": "https://accounts.google.com", "aud": "someone-else", "exp": now + 600, "iat": now,
		"email": "both-clients@example.test", "email_verified": true, "nonce": "n-1"})
	if _, err := cloud.auth.verifyGoogle(context.Background(), other, "n-1"); err == nil {
		t.Fatal("token for another client accepted")
	}
}

func TestConfigListsExtensionIDs(t *testing.T) {
	cloud := hostedCloudForConfig(t)
	handler := newHostedServer(nil, gitHubImporter{}, []string{"chrome-extension://gafjfjemejpobbmdbjofmkcajknkcefc", "chrome-extension://not-an-id", "https://elsewhere.example"}, cloud)
	req := httptest.NewRequest("GET", "/v1/config", nil)
	res := httptest.NewRecorder()
	handler.ServeHTTP(res, req)
	if !strings.Contains(res.Body.String(), `"extensionIds":["gafjfjemejpobbmdbjofmkcajknkcefc"]`) {
		t.Fatalf("config: %s", res.Body)
	}
}

func hostedCloudForConfig(t *testing.T) *cloudServices {
	_, _, cloud, _, _ := hostedFixture(t)
	return cloud
}
