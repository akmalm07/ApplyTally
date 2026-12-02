package main

import "testing"

func TestOriginAllowed(t *testing.T) {
	s := &server{origins: originSet(append([]string{"chrome-extension://store-id", " "}, anyInstallOrigins...))}
	for origin, want := range map[string]bool{
		"chrome-extension://store-id":                                 true,
		"chrome-extension://other-id":                                 false,
		"moz-extension://3f1c2a9e-1b7d-4c55-9b0e-0f6f2b8d7a11":        true,
		"safari-web-extension://8C1B2E5A-4F0D-4C2B-9E7A-2D3B4C5D6E7F": true,
		"moz-extension://":                                            false,
		"moz-extension://a/b":                                         false,
		"moz-extension://user@host":                                   false,
		"https://evil.example":                                        false,
		"https://moz-extension.example":                               false,
		"null":                                                        false,
		"":                                                            false,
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
