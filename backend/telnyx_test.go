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
	m := telnyxMailer{client: server.Client(), endpoint: server.URL, key: "KEY_synthetic", from: "login@mail.applytally.test"}
	if err := m.sendCode(context.Background(), "someone@example.test", "123456"); err != nil {
		t.Fatal(err)
	}
	if auth != "Bearer KEY_synthetic" || got["from"] != "login@mail.applytally.test" || !strings.Contains(got["text_body"].(string), "123456") {
		t.Fatalf("request: %q %v", auth, got)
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
