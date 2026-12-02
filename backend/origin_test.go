package main

import "testing"

func TestOriginAllowed(t *testing.T) {
	s := &server{origins: originSet([]string{"chrome-extension://store-id", " ", "https://applytally.app"})}
	for origin, want := range map[string]bool{
		"chrome-extension://store-id": true,
		"https://applytally.app":      true,
		"chrome-extension://other-id": false,
		"moz-extension://3f1c2a9e":    false,
		"https://evil.example":        false,
		"null":                        false,
		"":                            false,
	} {
		if got := s.originAllowed(origin); got != want {
			t.Errorf("originAllowed(%q) = %v, want %v", origin, got, want)
		}
	}
}
