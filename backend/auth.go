package main

import (
	"bytes"
	"context"
	"crypto"
	"crypto/hmac"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html/template"
	"io"
	"log"
	"math/big"
	"net/http"
	"net/mail"
	"strconv"
	"strings"
	"sync"
	"time"
)

const sessionLifetime = 30 * 24 * time.Hour
const codeLifetime = 10 * time.Minute
const codeAttempts = 5
const codesPerHour = 5

// resendGap is how long an address waits between sign-in codes.
const resendGap = 30

var errUnauthorized = errors.New("Sign in to continue.")
var errCodeInvalid = errors.New("That code is incorrect or expired. Request a new one.")

type User struct {
	ID             string `json:"id"`
	Email          string `json:"email"`
	Google         bool   `json:"google"`
	Created        int64  `json:"created"`
	SessionEpoch   int    `json:"sessionEpoch"`
	StripeCustomer string `json:"stripeCustomer"`
	PaymentReady   bool   `json:"paymentReady"`
	PastDue        bool   `json:"pastDue"`
	// PaymentMethod is the saved card for monthly billing.
	PaymentMethod string `json:"paymentMethod,omitempty"`
	CardBrand     string `json:"cardBrand,omitempty"`
	CardLast4     string `json:"cardLast4,omitempty"`
	// CreditCents is the prepaid balance. Credits are spent before the card.
	CreditCents int `json:"creditCents"`
	// PayFirst is "card" when the account asks for its saved card to be
	// charged before its credits; empty means credits first.
	PayFirst     string                `json:"payFirst,omitempty"`
	Applications int                   `json:"applications"`
	Promo        string                `json:"promo"`
	Allowance    *applicationAllowance `json:"allowance,omitempty"`
}

type emailIndex struct {
	UserID string `json:"userId"`
}

type loginCode struct {
	Hash      string `json:"hash"`
	ExpireAt  int64  `json:"expireAt"`
	Attempts  int    `json:"attempts"`
	SentAt    int64  `json:"sentAt"`
	HourStart int64  `json:"hourStart"`
	HourCount int    `json:"hourCount"`
}

type authService struct {
	store          Store
	key            []byte
	mailer         mailer
	google         *googleVerifier
	googleClientID string
	// googleExtensionClientID is an optional second OAuth client used only by
	// the extension; tokens issued to either client are accepted.
	googleExtensionClientID string
	now                     func() time.Time
}

func normalizeEmail(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	address, err := mail.ParseAddress(raw)
	if err != nil || address.Address != raw || len(raw) > 250 || !strings.Contains(raw, ".") {
		return "", errors.New("Enter a valid email address.")
	}
	return canonicalEmail(strings.ToLower(raw)), nil
}

// canonicalEmail maps Gmail spellings of one inbox to a single address:
// Gmail ignores dots and anything after "+" in the name, and googlemail.com
// is the same service. One inbox is then one account, whichever spelling
// signs in.
func canonicalEmail(email string) string {
	name, domain, _ := strings.Cut(email, "@")
	if domain != "gmail.com" && domain != "googlemail.com" {
		return email
	}
	name, _, _ = strings.Cut(name, "+")
	name = strings.ReplaceAll(name, ".", "")
	if name == "" {
		return email
	}
	return name + "@gmail.com"
}

func (a *authService) digest(parts ...string) string {
	mac := hmac.New(sha256.New, a.key)
	mac.Write([]byte(strings.Join(parts, "\x00")))
	return hex.EncodeToString(mac.Sum(nil))[:40]
}

func randomID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

func randomCode() string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return fmt.Sprintf("%06d", binary.BigEndian.Uint64(b[:])%1000000)
}

// startEmail issues a one-time code. It returns nil for throttled requests too
// slowly to reveal timing, but reports throttling so the caller can say so.
func (a *authService) startEmail(ctx context.Context, rawEmail string) error {
	email, err := normalizeEmail(rawEmail)
	if err != nil {
		return err
	}
	now := a.now().Unix()
	code := randomCode()
	key := a.digest("email", email)
	err = a.store.Tx(ctx, func(tx Tx) error {
		var current loginCode
		if _, err := tx.Get("codes", key, &current); err != nil {
			return err
		}
		if wait := current.SentAt + resendGap - now; wait > 0 {
			return resendWait{seconds: int(wait)}
		}
		if now-current.HourStart >= 3600 {
			current.HourStart, current.HourCount = now, 0
		}
		if current.HourCount >= codesPerHour {
			return errTooManyCodes
		}
		return tx.Set("codes", key, loginCode{
			Hash: a.digest("code", email, code), ExpireAt: now + int64(codeLifetime/time.Second),
			SentAt: now, HourStart: current.HourStart, HourCount: current.HourCount + 1,
		})
	})
	if err != nil {
		return err
	}
	return a.mailer.sendCode(ctx, email, code)
}

var errThrottled = errors.New("Too many requests. Try again later.")

var errTooManyCodes = errors.New("You have asked for 5 codes this hour. Use the latest one, or try again later.")

// resendWait refuses a new code sent within resendGap of the last one.
type resendWait struct{ seconds int }

func (e resendWait) Error() string {
	if e.seconds == 1 {
		return "Wait 1 second before requesting another code."
	}
	return fmt.Sprintf("Wait %d seconds before requesting another code.", e.seconds)
}

func (a *authService) verifyEmail(ctx context.Context, rawEmail, code string) (User, error) {
	email, err := normalizeEmail(rawEmail)
	if err != nil {
		return User{}, err
	}
	code = strings.TrimSpace(code)
	if len(code) != 6 {
		return User{}, errCodeInvalid
	}
	key := a.digest("email", email)
	now := a.now().Unix()
	valid := false
	err = a.store.Tx(ctx, func(tx Tx) error {
		valid = false
		var current loginCode
		found, err := tx.Get("codes", key, &current)
		if err != nil {
			return err
		}
		if !found || current.Hash == "" || current.ExpireAt < now || current.Attempts >= codeAttempts {
			return nil
		}
		if subtle.ConstantTimeCompare([]byte(current.Hash), []byte(a.digest("code", email, code))) == 1 {
			valid = true
			current.Hash = ""
		} else {
			current.Attempts++
		}
		return tx.Set("codes", key, current)
	})
	if err != nil {
		return User{}, err
	}
	if !valid {
		return User{}, errCodeInvalid
	}
	return a.upsertUser(ctx, email, false)
}

func (a *authService) verifyGoogle(ctx context.Context, idToken, nonce string) (User, error) {
	if a.google == nil || a.googleClientID == "" {
		return User{}, errors.New("Google sign-in is not configured.")
	}
	claims, err := a.google.verify(ctx, idToken, a.googleClientID)
	if err != nil && a.googleExtensionClientID != "" {
		claims, err = a.google.verify(ctx, idToken, a.googleExtensionClientID)
	}
	if err != nil || !claims.EmailVerified || nonce == "" || subtle.ConstantTimeCompare([]byte(claims.Nonce), []byte(nonce)) != 1 {
		return User{}, errors.New("Google sign-in could not be verified. Try again.")
	}
	email, err := normalizeEmail(claims.Email)
	if err != nil {
		return User{}, err
	}
	return a.upsertUser(ctx, email, true)
}

// upsertUser links Google and email sign-ins to one account per address.
func (a *authService) upsertUser(ctx context.Context, email string, google bool) (User, error) {
	var user User
	key := a.digest("email", email)
	err := a.store.Tx(ctx, func(tx Tx) error {
		var index emailIndex
		found, err := tx.Get("emails", key, &index)
		if err != nil {
			return err
		}
		if found {
			if _, err := tx.Get("users", index.UserID, &user); err != nil {
				return err
			}
			if google && !user.Google {
				user.Google = true
				return tx.Set("users", user.ID, user)
			}
			return nil
		}
		var previous tombstone
		if _, err := tx.Get("tombstones", key, &previous); err != nil {
			return err
		}
		created := a.now().Unix()
		allowance := &applicationAllowance{Start: created}
		switch {
		case previous.Allowance != nil:
			created, allowance = previous.Created, previous.Allowance
		case previous.Deleted > 0:
			// Older tombstones have no signup date or application history.
			// Use their deletion date and preserve usage until the next renewal.
			created = previous.Deleted
			allowance = &applicationAllowance{Start: created, Used: previous.Applications}
		}
		user = User{ID: randomID(), Email: email, Google: google, Created: created,
			Applications: previous.Applications, Promo: previous.Promo,
			Allowance: allowance}
		if err := tx.Set("users", user.ID, user); err != nil {
			return err
		}
		return tx.Set("emails", key, emailIndex{user.ID})
	})
	return user, err
}

type sessionClaims struct {
	User    string `json:"u"`
	Epoch   int    `json:"e"`
	Expires int64  `json:"x"`
	Nonce   string `json:"n,omitempty"`
}

func (a *authService) issue(user User) string {
	payload, _ := json.Marshal(sessionClaims{
		User: user.ID, Epoch: user.SessionEpoch, Expires: a.now().Add(sessionLifetime).Unix(), Nonce: randomID(),
	})
	body := base64.RawURLEncoding.EncodeToString(payload)
	return "v1." + body + "." + a.sign(body)
}

func (a *authService) sign(body string) string {
	mac := hmac.New(sha256.New, a.key)
	mac.Write([]byte("session\x00" + body))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func (a *authService) authenticate(ctx context.Context, header string) (User, error) {
	token, ok := strings.CutPrefix(header, "Bearer ")
	parts := strings.Split(token, ".")
	if !ok || len(token) > 512 || len(parts) != 3 || parts[0] != "v1" ||
		subtle.ConstantTimeCompare([]byte(a.sign(parts[1])), []byte(parts[2])) != 1 {
		return User{}, errUnauthorized
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	var claims sessionClaims
	if err != nil || json.Unmarshal(payload, &claims) != nil || claims.Expires < a.now().Unix() || !validID.MatchString(claims.User) {
		return User{}, errUnauthorized
	}
	var user User
	err = a.store.Tx(ctx, func(tx Tx) error {
		found, err := tx.Get("users", claims.User, &user)
		if err == nil && !found {
			return errUnauthorized
		}
		return err
	})
	if err != nil || user.SessionEpoch != claims.Epoch {
		return User{}, errUnauthorized
	}
	return user, nil
}

func (a *authService) signOutEverywhere(ctx context.Context, userID string) error {
	return a.store.Tx(ctx, func(tx Tx) error {
		var user User
		if found, err := tx.Get("users", userID, &user); err != nil || !found {
			return err
		}
		user.SessionEpoch++
		return tx.Set("users", userID, user)
	})
}

// mailer delivers sign-in codes and payment emails.
type mailer interface {
	sendCode(ctx context.Context, email, code string) error
	send(ctx context.Context, email Email) error
}

type telnyxMailer struct {
	client   *http.Client
	endpoint string
	key      string
	from     string
	// logoURL is the public PNG shown at the top of the HTML email, usually
	// <site>/email-logo.png. Mail clients do not load SVG or local images.
	logoURL string
}

// codeEmailHTML is the HTML version of the sign-in email. The code is six
// digits and the logo URL comes from configuration, but both are escaped.
var codeEmailHTML = template.Must(template.New("code").Parse(`<!doctype html>
<html><body style="margin:0;padding:0;background:#efece2">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#efece2;padding:32px 12px">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#fbf9f1;border:1px solid #1c2a6b">
<tr><td style="background:#1c2a6b;padding:18px 24px">
{{if .Logo}}<img src="{{.Logo}}" width="36" height="36" alt="" style="display:inline-block;vertical-align:middle;border:0;border-radius:8px">{{end}}
<span style="display:inline-block;vertical-align:middle;margin-left:10px;font:700 20px Arial,sans-serif;color:#fbf9f1">ApplyTally</span>
</td></tr>
<tr><td style="padding:28px 24px 8px;font:16px/1.5 Arial,sans-serif;color:#1c2a6b">Your sign-in code is</td></tr>
<tr><td style="padding:4px 24px 20px"><span style="display:inline-block;padding:10px 16px;border:2px solid #1c2a6b;font:700 30px 'Courier New',monospace;letter-spacing:6px;color:#2140b8">{{.Code}}</span></td></tr>
<tr><td style="padding:0 24px 28px;font:14px/1.5 Arial,sans-serif;color:#4d5a93">It expires in 10 minutes. If you did not request it, ignore this email.</td></tr>
</table>
</td></tr>
</table>
</body></html>`))

func (m telnyxMailer) sendCode(ctx context.Context, email, code string) error {
	if m.key == "" || m.from == "" {
		return errors.New("Email sign-in is not configured.")
	}
	var html bytes.Buffer
	if err := codeEmailHTML.Execute(&html, struct{ Logo, Code string }{m.logoURL, code}); err != nil {
		return err
	}
	text := "Your ApplyTally sign-in code is " + code + ".\n\nIt expires in 10 minutes. If you did not request it, ignore this email.\n"
	if err := m.post(ctx, email, code+" is your ApplyTally sign-in code", text, html.String(), "applytally-login"); err != nil {
		return errors.New("Could not send the sign-in email. Try again.")
	}
	return nil
}

func (m telnyxMailer) send(ctx context.Context, email Email) error {
	if m.key == "" || m.from == "" {
		return errors.New("email is not configured")
	}
	var html bytes.Buffer
	if err := noticeHTML.Execute(&html, struct {
		Logo   string
		Notice Notice
	}{m.logoURL, email.Notice}); err != nil {
		return err
	}
	return m.post(ctx, email.To, email.Subject, email.Notice.text(), html.String(), email.Tag)
}

func (m telnyxMailer) post(ctx context.Context, to, subject, text, html, tag string) error {
	body, _ := json.Marshal(map[string]any{
		"html_body": html,
		"from":      m.from,
		"to":        []string{to},
		"subject":   subject,
		"text_body": text,
		"tags":      []string{tag},
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, m.endpoint, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+m.key)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", randomID())
	res, err := m.client.Do(req)
	if err != nil {
		log.Printf("telnyx email: %v", err)
		return errors.New("could not reach the email service")
	}
	defer res.Body.Close()
	reply, _ := io.ReadAll(io.LimitReader(res.Body, 65536))
	if res.StatusCode != http.StatusAccepted && res.StatusCode != http.StatusOK {
		// Telnyx's error describes the request, not the recipient's data.
		var failure struct {
			Errors []struct{ Code, Title, Detail string } `json:"errors"`
		}
		_ = json.Unmarshal(reply, &failure)
		log.Printf("telnyx email: HTTP %d %+v", res.StatusCode, failure.Errors)
		return fmt.Errorf("the email service refused the message (HTTP %d)", res.StatusCode)
	}
	return nil
}

// logMailer is for local development only and prints the code to the log.
type logMailer struct{ logf func(string, ...any) }

func (m logMailer) sendCode(_ context.Context, email, code string) error {
	m.logf("development sign-in code for %s: %s", email, code)
	return nil
}

func (m logMailer) send(_ context.Context, email Email) error {
	m.logf("development email to %s: %s", email.To, email.Subject)
	return nil
}

// googleVerifier checks Google-signed ID tokens (Google sign-in and Cloud
// Scheduler OIDC) against Google's published RSA keys.
type googleVerifier struct {
	client   *http.Client
	certsURL string
	now      func() time.Time

	mu      sync.Mutex
	keys    map[string]*rsa.PublicKey
	expires time.Time
}

type googleClaims struct {
	Issuer        string `json:"iss"`
	Audience      string `json:"aud"`
	Expires       int64  `json:"exp"`
	IssuedAt      int64  `json:"iat"`
	Email         string `json:"email"`
	EmailVerified bool   `json:"email_verified"`
	Nonce         string `json:"nonce"`
}

func (g *googleVerifier) verify(ctx context.Context, token, audience string) (googleClaims, error) {
	var claims googleClaims
	parts := strings.Split(token, ".")
	if len(token) > 8192 || len(parts) != 3 {
		return claims, errUnauthorized
	}
	var header struct{ Alg, Kid string }
	rawHeader, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil || json.Unmarshal(rawHeader, &header) != nil || header.Alg != "RS256" {
		return claims, errUnauthorized
	}
	key, err := g.key(ctx, header.Kid)
	if err != nil {
		return claims, err
	}
	signature, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return claims, errUnauthorized
	}
	digest := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	if rsa.VerifyPKCS1v15(key, crypto.SHA256, digest[:], signature) != nil {
		return claims, errUnauthorized
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil || json.Unmarshal(payload, &claims) != nil {
		return claims, errUnauthorized
	}
	now := g.now().Unix()
	if (claims.Issuer != "accounts.google.com" && claims.Issuer != "https://accounts.google.com") ||
		claims.Audience != audience || claims.Expires < now-60 || claims.IssuedAt > now+300 {
		return claims, errUnauthorized
	}
	return claims, nil
}

func (g *googleVerifier) key(ctx context.Context, kid string) (*rsa.PublicKey, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if key, ok := g.keys[kid]; ok && g.now().Before(g.expires) {
		return key, nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, g.certsURL, nil)
	if err != nil {
		return nil, err
	}
	res, err := g.client.Do(req)
	if err != nil {
		return nil, errUnauthorized
	}
	defer res.Body.Close()
	var set struct {
		Keys []struct{ Kid, Kty, N, E string }
	}
	if res.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(res.Body, 65536)).Decode(&set) != nil {
		return nil, errUnauthorized
	}
	keys := map[string]*rsa.PublicKey{}
	for _, item := range set.Keys {
		n, errN := base64.RawURLEncoding.DecodeString(item.N)
		e, errE := base64.RawURLEncoding.DecodeString(item.E)
		if item.Kty != "RSA" || errN != nil || errE != nil || len(e) > 4 {
			continue
		}
		keys[item.Kid] = &rsa.PublicKey{N: new(big.Int).SetBytes(n), E: int(new(big.Int).SetBytes(e).Int64())}
	}
	g.keys = keys
	g.expires = g.now().Add(maxAge(res.Header.Get("Cache-Control")))
	if key, ok := keys[kid]; ok {
		return key, nil
	}
	return nil, errUnauthorized
}

func maxAge(header string) time.Duration {
	for _, part := range strings.Split(header, ",") {
		if value, ok := strings.CutPrefix(strings.TrimSpace(part), "max-age="); ok {
			if seconds, err := strconv.Atoi(value); err == nil && seconds > 0 && seconds < 86400 {
				return time.Duration(seconds) * time.Second
			}
		}
	}
	return time.Hour
}
