package main

import (
	"net/http/httptest"
	"strings"
	"testing"
)

func TestOriginAllowed(t *testing.T) {
	s := &server{origins: originSet([]string{"chrome-extension://store-id", " ", "https://applytally.app", firefoxOrigins})}
	for origin, want := range map[string]bool{
		"chrome-extension://store-id":                          true,
		"https://applytally.app":                               true,
		"moz-extension://3f1c2a9e-1b7d-4c55-9b0e-0f6f2b8d7a11": true,
		"chrome-extension://other-id":                          false,
		"moz-extension://":                                     false,
		"moz-extension://a/b":                                  false,
		"moz-extension://user@host":                            false,
		"moz-extension://*":                                    false,
		"https://moz-extension.example":                        false,
		"chrome-extension://*":                                 false,
		"https://evil.example":                                 false,
		"null":                                                 false,
		"":                                                     false,
	} {
		if got := s.originAllowed(origin); got != want {
			t.Errorf("originAllowed(%q) = %v, want %v", origin, got, want)
		}
	}
	chromeOnly := &server{origins: originSet([]string{"chrome-extension://store-id"})}
	if chromeOnly.originAllowed("moz-extension://3f1c2a9e") {
		t.Error("Firefox origin accepted without a moz-extension://* entry")
	}
}

// The Firefox add-on signs in the payment tab like the Chrome extension; web
// pages, including the website itself, cannot mint that session.
func TestFirefoxWebsiteSession(t *testing.T) {
	handler, f, cloud, _, _ := hostedFixture(t)
	user := f.user(t, "fox@example.test")
	token := cloud.auth.issue(user)
	call := func(origin string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("POST", "https://api.applytally.test/v1/auth/website-session", strings.NewReader(`{}`))
		req.Header.Set("Origin", origin)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+token)
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, req)
		return recorder
	}
	res := call("moz-extension://3f1c2a9e-1b7d-4c55-9b0e-0f6f2b8d7a11")
	if res.Code != 200 || !strings.Contains(res.Body.String(), `"email":"fox@example.test"`) {
		t.Fatalf("firefox website session: %d %s", res.Code, res.Body)
	}
	if got := res.Header().Get("Access-Control-Allow-Origin"); got != "moz-extension://3f1c2a9e-1b7d-4c55-9b0e-0f6f2b8d7a11" {
		t.Fatalf("CORS origin: %q", got)
	}
	if res := call("https://evil.example"); res.Code == 200 {
		t.Fatalf("web page minted a website session: %d", res.Code)
	}
}
