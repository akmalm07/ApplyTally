package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	secretmanager "cloud.google.com/go/secretmanager/apiv1"
	"cloud.google.com/go/secretmanager/apiv1/secretmanagerpb"
)

// cloudServices exist only in hosted mode. Local mode keeps the original
// single-user loopback behavior without accounts or billing.
type cloudServices struct {
	auth    *authService
	billing *billingService
	stripe  stripeClient
	// stripePublishableKey lets the website load Stripe.js for embedded payment.
	stripePublishableKey string
	scheduler            *googleVerifier
	publicURL            string
	siteURL              string
	schedulerAccount     string
	dailyRequestLimit    int
	signInsPerIPHour     int
}

type userKey struct{}

func currentUser(r *http.Request) (User, bool) {
	user, ok := r.Context().Value(userKey{}).(User)
	return user, ok
}

func (c *cloudServices) requireUser(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		user, err := c.auth.authenticate(r.Context(), r.Header.Get("Authorization"))
		if err != nil {
			writeError(w, http.StatusUnauthorized, errUnauthorized)
			return
		}
		next(w, r.WithContext(context.WithValue(r.Context(), userKey{}, user)))
	}
}

type dailyQuota struct {
	Count    int   `json:"count"`
	ExpireAt int64 `json:"expireAt"`
}

// metered limits AI-backed requests per account per UTC day.
func (c *cloudServices) metered(next http.HandlerFunc) http.HandlerFunc {
	return c.requireUser(func(w http.ResponseWriter, r *http.Request) {
		user, _ := currentUser(r)
		now := c.auth.now().UTC()
		id := user.ID + "_" + now.Format("2006-01-02")
		err := c.auth.store.Tx(r.Context(), func(tx Tx) error {
			var quota dailyQuota
			if _, err := tx.Get("quotas", id, &quota); err != nil {
				return err
			}
			if quota.Count >= c.dailyRequestLimit {
				return errQuota
			}
			quota.Count++
			quota.ExpireAt = now.Add(48 * time.Hour).Unix()
			return tx.Set("quotas", id, quota)
		})
		if errors.Is(err, errQuota) {
			writeError(w, http.StatusTooManyRequests, errQuota)
			return
		}
		if err != nil {
			writeError(w, http.StatusServiceUnavailable, errors.New("ApplyTally is busy. Try again in a moment."))
			return
		}
		next(w, r)
	})
}

var errQuota = errors.New("You reached today's request limit. Try again tomorrow.")

// clientIP returns the address Cloud Run's front end appended to
// X-Forwarded-For. Values earlier in the header are client-supplied.
func clientIP(r *http.Request) string {
	if forwarded := r.Header.Get("X-Forwarded-For"); forwarded != "" {
		parts := strings.Split(forwarded, ",")
		return strings.TrimSpace(parts[len(parts)-1])
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// throttleIP limits sign-in emails per client address per hour, which slows
// free-tier farming with many addresses. Only a keyed digest of the IP is stored.
func (c *cloudServices) throttleIP(r *http.Request) error {
	if c.signInsPerIPHour <= 0 {
		return nil
	}
	now := c.auth.now().UTC()
	id := c.auth.digest("ip", clientIP(r)) + "_" + now.Format("2006010215")
	return c.auth.store.Tx(r.Context(), func(tx Tx) error {
		var quota dailyQuota
		if _, err := tx.Get("ipquotas", id, &quota); err != nil {
			return err
		}
		if quota.Count >= c.signInsPerIPHour {
			return errThrottled
		}
		quota.Count++
		quota.ExpireAt = now.Add(2 * time.Hour).Unix()
		return tx.Set("ipquotas", id, quota)
	})
}

func (c *cloudServices) routes(mux *http.ServeMux) {
	mux.HandleFunc("POST /v1/auth/email/start", c.emailStart)
	mux.HandleFunc("POST /v1/auth/email/verify", c.emailVerify)
	mux.HandleFunc("POST /v1/auth/google", c.googleSignIn)
	mux.HandleFunc("POST /v1/auth/website-session", c.requireUser(c.websiteSession))
	mux.HandleFunc("POST /v1/auth/signout", c.requireUser(c.signOut))
	mux.HandleFunc("GET /v1/account", c.requireUser(c.account))
	mux.HandleFunc("GET /v1/account/export", c.requireUser(c.exportAccount))
	mux.HandleFunc("POST /v1/account/delete", c.requireUser(c.deleteAccount))
	mux.HandleFunc("POST /v1/applications", c.requireUser(c.recordApplication))
	mux.HandleFunc("POST /v1/promo", c.requireUser(c.redeemPromo))
	mux.HandleFunc("GET /v1/billing", c.requireUser(c.billingPage))
	mux.HandleFunc("POST /v1/billing/credits", c.requireUser(c.buyCredits))
	mux.HandleFunc("POST /v1/billing/card", c.requireUser(c.addCard))
	mux.HandleFunc("POST /v1/billing/card/remove", c.requireUser(c.removeCard))
	mux.HandleFunc("POST /v1/billing/priority", c.requireUser(c.setPayFirst))
	mux.HandleFunc("POST /v1/billing/confirm", c.requireUser(c.confirmIntent))
	mux.HandleFunc("POST /v1/billing/webhook", c.webhook)
	mux.HandleFunc("POST /internal/billing/close", c.closeMonth)
	mux.HandleFunc("POST /internal/billing/remind", c.remindMonth)
}

func (c *cloudServices) websiteSession(w http.ResponseWriter, r *http.Request) {
	// The server's origin allowlist has already checked the extension origin.
	origin := r.Header.Get("Origin")
	if !strings.HasPrefix(origin, "chrome-extension://") && !strings.HasPrefix(origin, "moz-extension://") {
		writeError(w, http.StatusForbidden, errors.New("Open the website from the ApplyTally extension."))
		return
	}
	user, _ := currentUser(r)
	writeJSON(w, http.StatusOK, map[string]string{"token": c.auth.issue(user), "email": user.Email})
}

var validExtensionID = regexp.MustCompile(`^[a-p]{32}$`)

func (s *server) configHandler(w http.ResponseWriter, r *http.Request) {
	config := map[string]any{"auth": s.cloud != nil, "billing": s.cloud != nil}
	if s.cloud != nil {
		config["googleClientId"] = s.cloud.auth.googleClientID
		if id := s.cloud.auth.googleExtensionClientID; id != "" {
			config["googleExtensionClientId"] = id
		}
		config["pricing"] = s.cloud.billing.pricing
		config["siteUrl"] = s.cloud.siteURL
		config["stripePublishableKey"] = s.cloud.stripePublishableKey
		if s.cloud.stripePublishableKey != "" {
			config["stripePaymentMethodConfiguration"] = s.cloud.stripe.paymentMethods(r.Context())
		}
		config["creditPacks"] = creditPacks
		// The website's profile page talks to the installed extension, which
		// it finds by the extension IDs this server already accepts.
		ids := []string{}
		for origin := range s.origins {
			if id, ok := strings.CutPrefix(origin, "chrome-extension://"); ok && validExtensionID.MatchString(id) {
				ids = append(ids, id)
			}
		}
		slices.Sort(ids)
		config["extensionIds"] = ids
	}
	writeJSON(w, http.StatusOK, config)
}

func (c *cloudServices) signedIn(w http.ResponseWriter, r *http.Request, user User) {
	account, apps, err := c.billing.summary(r.Context(), user.ID)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, errors.New("Could not load your account. Try again."))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"token": c.auth.issue(user), "account": account, "applications": apps})
}

func (c *cloudServices) emailStart(w http.ResponseWriter, r *http.Request) {
	var input struct{ Email string }
	if !decode(w, r, &input, 1024) {
		return
	}
	if err := c.throttleIP(r); err != nil {
		if errors.Is(err, errThrottled) {
			writeError(w, http.StatusTooManyRequests, errors.New("Too many sign-in requests from your network. Try again later."))
		} else {
			writeError(w, http.StatusServiceUnavailable, errors.New("ApplyTally is busy. Try again in a moment."))
		}
		return
	}
	err := c.auth.startEmail(r.Context(), input.Email)
	var wait resendWait
	switch {
	case errors.As(err, &wait):
		// retryAfter lets the page count down to the next allowed code.
		w.Header().Set("Retry-After", strconv.Itoa(wait.seconds))
		writeJSON(w, http.StatusTooManyRequests, map[string]any{"error": err.Error(), "retryAfter": wait.seconds})
	case errors.Is(err, errTooManyCodes):
		writeError(w, http.StatusTooManyRequests, err)
	case err != nil && strings.HasPrefix(err.Error(), "Enter a valid"):
		writeError(w, http.StatusBadRequest, err)
	case err != nil:
		log.Printf("email sign-in: %v", err)
		writeError(w, http.StatusBadGateway, errors.New("Could not send the sign-in email. Try again."))
	default:
		writeJSON(w, http.StatusOK, map[string]bool{"sent": true})
	}
}

func (c *cloudServices) emailVerify(w http.ResponseWriter, r *http.Request) {
	var input struct{ Email, Code string }
	if !decode(w, r, &input, 1024) {
		return
	}
	user, err := c.auth.verifyEmail(r.Context(), input.Email, input.Code)
	if err != nil {
		writeError(w, http.StatusUnauthorized, errCodeInvalid)
		return
	}
	c.signedIn(w, r, user)
}

func (c *cloudServices) googleSignIn(w http.ResponseWriter, r *http.Request) {
	var input struct{ IDToken, Nonce string }
	if !decode(w, r, &input, 12000) {
		return
	}
	user, err := c.auth.verifyGoogle(r.Context(), input.IDToken, input.Nonce)
	if err != nil {
		writeError(w, http.StatusUnauthorized, err)
		return
	}
	c.signedIn(w, r, user)
}

func (c *cloudServices) signOut(w http.ResponseWriter, r *http.Request) {
	user, _ := currentUser(r)
	if err := c.auth.signOutEverywhere(r.Context(), user.ID); err != nil {
		writeError(w, http.StatusServiceUnavailable, errors.New("Could not sign out. Try again."))
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"signedOut": true})
}

func (c *cloudServices) account(w http.ResponseWriter, r *http.Request) {
	user, _ := currentUser(r)
	account, apps, err := c.billing.summary(r.Context(), user.ID)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, errors.New("Could not load your account. Try again."))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"account": account, "applications": apps})
}

func (c *cloudServices) recordApplication(w http.ResponseWriter, r *http.Request) {
	user, _ := currentUser(r)
	var input ApplicationInput
	if !decode(w, r, &input, 8192) {
		return
	}
	result, err := c.billing.record(r.Context(), user.ID, input)
	switch {
	case errors.Is(err, errPaymentRequired), errors.Is(err, errPastDue):
		writeJSON(w, http.StatusPaymentRequired, map[string]string{"error": err.Error(), "code": "payment_required"})
	case errors.As(err, new(requestError)):
		writeError(w, http.StatusBadRequest, err)
	case err != nil:
		log.Printf("record application: %v", err)
		writeError(w, http.StatusServiceUnavailable, errors.New("Could not record the application. Try again."))
	default:
		writeJSON(w, http.StatusOK, result)
	}
}

func (c *cloudServices) redeemPromo(w http.ResponseWriter, r *http.Request) {
	user, _ := currentUser(r)
	var input struct{ Code string }
	if !decode(w, r, &input, 1024) {
		return
	}
	account, err := c.billing.redeem(r.Context(), user.ID, input.Code)
	switch {
	case errors.Is(err, errPromoExhausted), errors.Is(err, errPromoUsed):
		writeError(w, http.StatusConflict, err)
	case errors.Is(err, errPromoInvalid):
		writeError(w, http.StatusBadRequest, err)
	case err != nil:
		writeError(w, http.StatusServiceUnavailable, errors.New("Could not apply the code. Try again."))
	default:
		writeJSON(w, http.StatusOK, map[string]any{"account": account})
	}
}

func (c *cloudServices) customer(ctx context.Context, user User) (string, error) {
	if user.StripeCustomer != "" {
		return user.StripeCustomer, nil
	}
	customer, err := c.stripe.createCustomer(ctx, user)
	if err != nil {
		return "", err
	}
	return customer, c.auth.store.Tx(ctx, func(tx Tx) error {
		var current User
		if _, err := tx.Get("users", user.ID, &current); err != nil {
			return err
		}
		current.StripeCustomer = customer
		return tx.Set("users", user.ID, current)
	})
}

type stripeEvent struct {
	ID   string `json:"id"`
	Type string `json:"type"`
	Data struct {
		Object struct {
			ID       string `json:"id"`
			Customer string `json:"customer"`
			// Invoices only.
			AmountPaid int               `json:"amount_paid"`
			Metadata   map[string]string `json:"metadata"`
		} `json:"object"`
	} `json:"data"`
}

// webhook backs up the website's confirm call: payments and saved cards are
// re-read from Stripe by ID, so only the signature and the ID are trusted.
func (c *cloudServices) webhook(w http.ResponseWriter, r *http.Request) {
	payload, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 256000))
	if err != nil || !c.stripe.verifyWebhook(payload, r.Header.Get("Stripe-Signature")) {
		writeError(w, http.StatusBadRequest, errors.New("Invalid signature."))
		return
	}
	var event stripeEvent
	if json.Unmarshal(payload, &event) != nil {
		writeError(w, http.StatusBadRequest, errors.New("Invalid event."))
		return
	}
	object := event.Data.Object
	var update func(*User)
	userID := ""
	switch event.Type {
	case "payment_intent.succeeded", "setup_intent.succeeded":
		if !validIntent.MatchString(object.ID) {
			break
		}
		apply := c.applyCredits
		if event.Type == "setup_intent.succeeded" {
			apply = c.applyCard
		}
		// Other payments on the Stripe account are not ApplyTally's to handle.
		if err := apply(r.Context(), object.ID, ""); err != nil && !errors.As(err, new(requestError)) && !errors.Is(err, errPaymentPending) {
			writeError(w, http.StatusBadGateway, errBilling)
			return
		}
	case "invoice.payment_failed":
		userID, update = c.userForCustomer(r.Context(), object.Customer), func(u *User) { u.PastDue = true }
	case "invoice.paid":
		userID, update = c.userForCustomer(r.Context(), object.Customer), func(u *User) { u.PastDue = false }
		defer c.notifyBillPaid(context.WithoutCancel(r.Context()), object.ID, object.AmountPaid, object.Metadata["applytally_usage"])
	}
	if update != nil && userID != "" {
		err := c.auth.store.Tx(r.Context(), func(tx Tx) error {
			var user User
			found, err := tx.Get("users", userID, &user)
			if err != nil || !found {
				return err
			}
			update(&user)
			return tx.Set("users", userID, user)
		})
		if err != nil {
			writeError(w, http.StatusServiceUnavailable, errors.New("Retry later."))
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]bool{"received": true})
}

func (c *cloudServices) userForCustomer(ctx context.Context, customer string) string {
	userID := ""
	_ = c.auth.store.Query(ctx, Query{Collection: "users", Equal: map[string]any{"stripeCustomer": customer}, Limit: 1}, func(_ string, data []byte) error {
		var user User
		if json.Unmarshal(data, &user) == nil {
			userID = user.ID
		}
		return nil
	})
	return userID
}

// closeMonth is called by Cloud Scheduler with a Google-signed OIDC token and
// invoices every account's capped usage for the previous month.
func (c *cloudServices) closeMonth(w http.ResponseWriter, r *http.Request) {
	token, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	claims, err := c.scheduler.verify(r.Context(), token, c.publicURL+"/internal/billing/close")
	if err != nil || c.schedulerAccount == "" || claims.Email != c.schedulerAccount || !claims.EmailVerified {
		writeError(w, http.StatusUnauthorized, errUnauthorized)
		return
	}
	month := r.URL.Query().Get("month")
	if month == "" {
		month = previousMonth(time.Now())
	}
	if _, err := time.Parse("2006-01", month); err != nil {
		writeError(w, http.StatusBadRequest, errors.New("Invalid month."))
		return
	}
	invoiced, failed, err := c.invoiceMonth(r.Context(), month)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, errors.New("Could not list usage."))
		return
	}
	status := http.StatusOK
	if failed > 0 {
		status = http.StatusInternalServerError
	}
	writeJSON(w, status, map[string]any{"month": month, "invoiced": invoiced, "failed": failed})
}

func previousMonth(now time.Time) string {
	now = now.UTC()
	return monthOf(now.AddDate(0, 0, -now.Day()))
}

// invoiceMonth invoices every account's capped card usage for month. Months
// already invoiced are skipped, so running it again is safe.
func (c *cloudServices) invoiceMonth(ctx context.Context, month string) (invoiced, failed int, err error) {
	var pending []MonthUsage
	err = c.auth.store.Query(ctx, Query{Collection: "usage", Equal: map[string]any{"month": month, "invoiced": false}}, func(_ string, data []byte) error {
		var usage MonthUsage
		if err := json.Unmarshal(data, &usage); err != nil {
			return err
		}
		if usage.Cents > 0 {
			pending = append(pending, usage)
		}
		return nil
	})
	if err != nil {
		return 0, 0, err
	}
	for _, usage := range pending {
		var user User
		_ = c.auth.store.Tx(ctx, func(tx Tx) error { _, err := tx.Get("users", usage.UserID, &user); return err })
		if user.StripeCustomer == "" {
			user.StripeCustomer = usage.StripeCustomer
		}
		if user.StripeCustomer == "" {
			failed++
			continue
		}
		invoiceID, err := c.stripe.invoiceMonth(ctx, user.StripeCustomer, usage)
		if err != nil {
			failed++
			continue
		}
		_ = c.auth.store.Tx(ctx, func(tx Tx) error {
			var current MonthUsage
			if _, err := tx.Get("usage", usage.UserID+"_"+month, &current); err != nil {
				return err
			}
			current.Invoiced, current.InvoiceID = true, invoiceID
			return tx.Set("usage", usage.UserID+"_"+month, current)
		})
		invoiced++
	}
	log.Printf("billing close %s: invoiced=%d failed=%d", month, invoiced, failed)
	return invoiced, failed, nil
}

// runMonthlyClose replaces Cloud Scheduler on a self-hosted server. On the
// first three days of each month, at startup and then every hour from 06:00
// UTC, it invoices the previous month; invoiced months are skipped, so later
// runs only retry accounts that failed. On the two days before the 1st, from
// 16:00 UTC, it emails each card-billed account its bill so far; each email
// goes out once, so later runs only retry ones that failed to send.
func (c *cloudServices) runMonthlyClose(ctx context.Context, now func() time.Time) {
	attempted := map[string]bool{}
	c.closeIfDue(ctx, now(), attempted)
	c.remindIfDue(ctx, now())
	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			c.closeIfDue(ctx, now(), attempted)
			c.remindIfDue(ctx, now())
		}
	}
}

// closeIfDue invoices the previous month when now is inside the closing
// window and this hour has not been tried yet.
func (c *cloudServices) closeIfDue(ctx context.Context, now time.Time, attempted map[string]bool) {
	now = now.UTC()
	if now.Day() > 3 || (now.Day() == 1 && now.Hour() < 6) {
		return
	}
	slot := now.Format("2006-01-02T15")
	if attempted[slot] {
		return
	}
	attempted[slot] = true
	if _, _, err := c.invoiceMonth(ctx, previousMonth(now)); err != nil {
		log.Printf("billing close: %v", err)
	}
}

// remindIfDue sends the month-end reminders from 16:00 UTC; sendReminders
// itself only acts on the two days before the 1st.
func (c *cloudServices) remindIfDue(ctx context.Context, now time.Time) {
	if now.UTC().Hour() < 16 {
		return
	}
	if _, err := c.sendReminders(ctx, now); err != nil {
		log.Printf("billing reminders: %v", err)
	}
}

// filePromoLoader reads the promo JSON ({"code":"...","limit":N}) from a
// file, so editing the file changes the code and its limit within a minute.
func filePromoLoader(path string) func(context.Context) (PromoConfig, error) {
	return func(context.Context) (PromoConfig, error) {
		data, err := os.ReadFile(path)
		if errors.Is(err, os.ErrNotExist) {
			return PromoConfig{}, nil // no file: no promo code
		}
		if err != nil {
			return PromoConfig{}, err
		}
		var config PromoConfig
		if err := json.Unmarshal(data, &config); err != nil {
			return PromoConfig{}, errors.New("promo file is not valid JSON")
		}
		return config, nil
	}
}

// secretPromoLoader reads the promo JSON from the latest Secret Manager
// version, so changing the secret changes the code and its limit.
func secretPromoLoader(client *secretmanager.Client, name string) func(context.Context) (PromoConfig, error) {
	return func(ctx context.Context) (PromoConfig, error) {
		ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		result, err := client.AccessSecretVersion(ctx, &secretmanagerpb.AccessSecretVersionRequest{Name: name + "/versions/latest"})
		if err != nil {
			return PromoConfig{}, err
		}
		var config PromoConfig
		if err := json.Unmarshal(result.GetPayload().GetData(), &config); err != nil {
			return PromoConfig{}, errors.New("promo secret is not valid JSON")
		}
		return config, nil
	}
}

func envInt(key string, fallback int) int {
	if value, err := strconv.Atoi(os.Getenv(key)); err == nil && value >= 0 {
		return value
	}
	return fallback
}

func newCloudServices(ctx context.Context, client *http.Client) (*cloudServices, Store, error) {
	// APPLYTALLY_DATA_DIR selects the self-hosted file store; otherwise the
	// service uses Firestore in GOOGLE_CLOUD_PROJECT.
	dataDir := os.Getenv("APPLYTALLY_DATA_DIR")
	required := []string{"SESSION_SIGNING_KEY", "APPLYTALLY_PUBLIC_URL", "APPLYTALLY_SITE_URL"}
	if dataDir == "" {
		required = append(required, "GOOGLE_CLOUD_PROJECT")
	}
	for _, key := range required {
		if os.Getenv(key) == "" {
			return nil, nil, errors.New("missing required setting " + key)
		}
	}
	if len(os.Getenv("SESSION_SIGNING_KEY")) < 32 {
		return nil, nil, errors.New("SESSION_SIGNING_KEY must be at least 32 characters")
	}
	var store Store
	if dataDir != "" {
		files, err := newFileStore(dataDir)
		if err != nil {
			return nil, nil, err
		}
		store = files
	} else {
		firestore, err := newFirestoreStore(ctx, os.Getenv("GOOGLE_CLOUD_PROJECT"), envOr("FIRESTORE_DATABASE", "(default)"))
		if err != nil {
			return nil, nil, err
		}
		store = firestore
	}
	now := time.Now
	google := &googleVerifier{client: client, certsURL: "https://www.googleapis.com/oauth2/v3/certs", now: now}
	var promo promoSource = staticPromo{}
	if name := os.Getenv("PROMO_SECRET"); name != "" {
		secrets, err := secretmanager.NewClient(ctx)
		if err != nil {
			return nil, nil, err
		}
		promo = &cachedPromo{load: secretPromoLoader(secrets, name), ttl: time.Minute, now: now}
	} else if path := os.Getenv("PROMO_FILE"); path != "" {
		promo = &cachedPromo{load: filePromoLoader(path), ttl: time.Minute, now: now}
	}
	pricing := Pricing{
		FreeApplications: envInt("APPLYTALLY_FREE_APPLICATIONS", defaultPricing.FreeApplications),
		AutofillCents:    envInt("APPLYTALLY_AUTOFILL_CENTS", defaultPricing.AutofillCents),
		TailoredCents:    envInt("APPLYTALLY_TAILORED_CENTS", defaultPricing.TailoredCents),
		MonthlyCapCents:  envInt("APPLYTALLY_MONTHLY_CAP_CENTS", defaultPricing.MonthlyCapCents),
	}
	return &cloudServices{
		auth: &authService{
			store: store, key: []byte(os.Getenv("SESSION_SIGNING_KEY")), google: google, now: now,
			googleClientID: os.Getenv("GOOGLE_CLIENT_ID"), googleExtensionClientID: os.Getenv("GOOGLE_EXTENSION_CLIENT_ID"),
			mailer: telnyxMailer{client: client, endpoint: "https://api.telnyx.com/v2/email_messages",
				key: os.Getenv("TELNYX_API_KEY"), from: os.Getenv("TELNYX_FROM"),
				logoURL: strings.TrimRight(os.Getenv("APPLYTALLY_SITE_URL"), "/") + "/email-logo.png"},
		},
		billing: &billingService{store: store, pricing: pricing, promo: promo, now: now},
		stripe: stripeClient{client: client, base: "https://api.stripe.com", key: os.Getenv("STRIPE_SECRET_KEY"),
			webhookSecret: os.Getenv("STRIPE_WEBHOOK_SECRET"), now: now, catalog: &catalogCache{}},
		stripePublishableKey: os.Getenv("STRIPE_PUBLISHABLE_KEY"),
		scheduler:            google,
		publicURL:            strings.TrimRight(os.Getenv("APPLYTALLY_PUBLIC_URL"), "/"),
		siteURL:              strings.TrimRight(os.Getenv("APPLYTALLY_SITE_URL"), "/"),
		schedulerAccount:     os.Getenv("SCHEDULER_SERVICE_ACCOUNT"),
		dailyRequestLimit:    envInt("APPLYTALLY_DAILY_REQUEST_LIMIT", 300),
		signInsPerIPHour:     envInt("APPLYTALLY_SIGNINS_PER_IP_HOUR", 20),
	}, store, nil
}

// notifyBillPaid emails the receipt for a paid ApplyTally monthly invoice,
// identified by the usage key ("<user>-<month>") set when it was created.
func (c *cloudServices) notifyBillPaid(ctx context.Context, invoiceID string, cents int, usageKey string) {
	userID, month, ok := strings.Cut(usageKey, "-")
	if !ok || invoiceID == "" || cents <= 0 {
		return
	}
	var user User
	var usage MonthUsage
	found := false
	_ = c.auth.store.Tx(ctx, func(tx Tx) error {
		var err error
		if found, err = tx.Get("users", userID, &user); err != nil || !found {
			return err
		}
		_, err = tx.Get("usage", userID+"_"+month, &usage)
		return err
	})
	if !found {
		return
	}
	usage.Month = month
	c.notify(ctx, "bill-paid:"+invoiceID, c.billPaid(user, usage, cents, invoiceID))
}

// remindMonth is called daily by Cloud Scheduler; on the two days before
// the 1st it emails each card-billed account its bill so far.
func (c *cloudServices) remindMonth(w http.ResponseWriter, r *http.Request) {
	token, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	claims, err := c.scheduler.verify(r.Context(), token, c.publicURL+"/internal/billing/remind")
	if err != nil || c.schedulerAccount == "" || claims.Email != c.schedulerAccount || !claims.EmailVerified {
		writeError(w, http.StatusUnauthorized, errUnauthorized)
		return
	}
	sent, err := c.sendReminders(r.Context(), c.auth.now())
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, errors.New("Could not list usage."))
		return
	}
	writeJSON(w, http.StatusOK, map[string]int{"accounts": sent})
}
