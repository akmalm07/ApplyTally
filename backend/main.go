package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
)

const address = "127.0.0.1:3210"
const extensionOrigin = "chrome-extension://gafjfjemejpobbmdbjofmkcajknkcefc"

// firefoxOrigins, listed as an allowed origin, accepts every Firefox install:
// Firefox gives each installation a random moz-extension:// origin, and web
// pages cannot send that scheme.
const firefoxOrigins = "moz-extension://*"

type server struct {
	models  modelProvider
	github  gitHubImporter
	origins map[string]bool
	slots   chan struct{}
	cloud   *cloudServices
}

func main() {
	// "applytally healthcheck" lets a container check the server without a
	// shell or curl in the image.
	if len(os.Args) > 1 && os.Args[1] == "healthcheck" {
		os.Exit(healthcheck("http://127.0.0.1:" + envOr("PORT", "8080") + "/healthz"))
	}
	loadEnv(".env")
	client := &http.Client{
		Timeout:       25 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	models := newRemoteModels(client)
	github := gitHubImporter{base: "https://api.github.com", client: client}
	listen := address
	var app http.Handler
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	var store Store
	if os.Getenv("APPLYTALLY_MODE") == "cloud" {
		cloud, opened, err := newCloudServices(ctx, client)
		if err != nil {
			log.Fatalf("hosted configuration: %v", err)
		}
		store = opened
		// On a self-hosted server the monthly invoices run in-process
		// instead of from Cloud Scheduler.
		if os.Getenv("APPLYTALLY_BILLING_SCHEDULE") == "internal" {
			go cloud.runMonthlyClose(ctx, time.Now)
		}
		origins := strings.Split(os.Getenv("APPLYTALLY_ALLOWED_ORIGINS"), ",")
		app = newHostedServer(models, github, origins, cloud)
		listen = ":" + envOr("PORT", "8080")
	} else {
		app = newServer(models, github, extensionOrigin)
	}
	server := &http.Server{
		Addr: listen, Handler: app, ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout: 15 * time.Second, WriteTimeout: 85 * time.Second, IdleTimeout: 60 * time.Second,
		MaxHeaderBytes: 8192,
	}
	go func() {
		<-ctx.Done()
		// Let requests in flight finish before the store closes.
		shutdown, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		_ = server.Shutdown(shutdown)
	}()
	log.Printf("ApplyTally listening on %s", listen)
	if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
	if closer, ok := store.(interface{ Close() error }); ok {
		if err := closer.Close(); err != nil {
			log.Printf("store close: %v", err)
		}
	}
	log.Print("ApplyTally stopped")
}

func newRemoteModels(client *http.Client) remoteModels {
	return remoteModels{
		client: client, openAIBase: openAIBase, openAIKey: os.Getenv("OPENAI_API_KEY"),
		chatModel:   envOr("OPENAI_CHAT_MODEL", "gpt-5.4-mini"),
		embedModel:  envOr("OPENAI_EMBEDDING_MODEL", "text-embedding-3-small"),
		jevEndpoint: jevEndpoint, jevKey: os.Getenv("JEV_API_KEY"), jevModel: envOr("JEV_MODEL", "jev-latest"),
	}
}

func loadEnv(path string) {
	file, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return
	}
	if err != nil {
		log.Fatal("could not read server environment file")
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		line := strings.TrimSpace(strings.TrimPrefix(scanner.Text(), "\ufeff"))
		key, val, ok := strings.Cut(line, "=")
		key = strings.TrimSpace(key)
		switch key {
		case "OPENAI_API_KEY", "OPENAI_CHAT_MODEL", "OPENAI_EMBEDDING_MODEL", "JEV_API_KEY", "JEV_MODEL",
			"APPLYTALLY_MODE", "GOOGLE_CLOUD_PROJECT", "FIRESTORE_DATABASE", "SESSION_SIGNING_KEY", "APPLYTALLY_PUBLIC_URL",
			"APPLYTALLY_SITE_URL", "APPLYTALLY_ALLOWED_ORIGINS", "GOOGLE_CLIENT_ID", "GOOGLE_EXTENSION_CLIENT_ID", "TELNYX_API_KEY", "TELNYX_FROM",
			"STRIPE_SECRET_KEY", "STRIPE_PUBLISHABLE_KEY", "STRIPE_WEBHOOK_SECRET", "PROMO_SECRET", "SCHEDULER_SERVICE_ACCOUNT",
			"APPLYTALLY_DATA_DIR", "PROMO_FILE", "APPLYTALLY_BILLING_SCHEDULE":
			if _, existing := os.LookupEnv(key); ok && !existing {
				if err := os.Setenv(key, strings.Trim(strings.TrimSpace(val), "\"'")); err != nil {
					log.Fatal("invalid server environment value")
				}
			}
		}
	}
	if scanner.Err() != nil {
		log.Fatal("could not parse server environment file")
	}
}

func envOr(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}

// newServer is the single-user loopback service used for local development.
func newServer(models modelProvider, github gitHubImporter, origin string) http.Handler {
	return build(&server{models: models, github: github, origins: originSet([]string{origin, firefoxOrigins}), slots: make(chan struct{}, 3)})
}

// newHostedServer requires a signed-in account for every AI-backed route and
// adds accounts, applications, promo codes and billing.
func newHostedServer(models modelProvider, github gitHubImporter, origins []string, cloud *cloudServices) http.Handler {
	// The website signs in and pays through the API, so its origin is allowed.
	if cloud != nil && cloud.siteURL != "" {
		if site, err := url.Parse(cloud.siteURL); err == nil && site.Scheme != "" && site.Host != "" {
			origins = append(origins, site.Scheme+"://"+site.Host)
		}
	}
	return build(&server{models: models, github: github, origins: originSet(origins), slots: make(chan struct{}, 12), cloud: cloud})
}

// originSet keeps the configured origins, ignoring blanks.
func originSet(origins []string) map[string]bool {
	allowed := map[string]bool{}
	for _, origin := range origins {
		if origin = strings.TrimSpace(origin); origin != "" {
			allowed[origin] = true
		}
	}
	return allowed
}

// originAllowed accepts an exactly listed origin, or any single Firefox
// install origin when "moz-extension://*" is listed.
func (s *server) originAllowed(origin string) bool {
	if origin == "" || strings.Contains(origin, "*") {
		return false
	}
	if s.origins[origin] {
		return true
	}
	host, ok := strings.CutPrefix(origin, "moz-extension://")
	return ok && s.origins[firefoxOrigins] && host != "" && !strings.ContainsAny(host, "/:@?#*")
}

func build(s *server) http.Handler {
	guard := func(handler http.HandlerFunc) http.HandlerFunc {
		if s.cloud == nil {
			return handler
		}
		return s.cloud.metered(handler)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, http.StatusOK, map[string]bool{"ok": true}) })
	mux.HandleFunc("GET /v1/config", s.configHandler)
	mux.HandleFunc("POST /v1/import/github", guard(s.importGitHub))
	mux.HandleFunc("POST /v1/import/linkedin", guard(s.importLinkedIn))
	mux.HandleFunc("POST /v1/import/resume", guard(s.importResume))
	mux.HandleFunc("POST /v1/index", guard(s.index))
	mux.HandleFunc("POST /v1/analyze", guard(s.analyze))
	mux.HandleFunc("POST /v1/resume", guard(s.resume))
	mux.HandleFunc("POST /v1/cover-letter", guard(s.coverLetter))
	mux.HandleFunc("POST /v1/cover-letter/document", guard(s.coverLetterDocument))
	if s.cloud != nil {
		s.cloud.routes(mux)
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if s.cloud == nil {
			host, _, err := net.SplitHostPort(r.Host)
			if err != nil || host != "127.0.0.1" {
				writeError(w, http.StatusForbidden, errors.New("Local backend only."))
				return
			}
		}
		if strings.HasPrefix(r.URL.Path, "/v1/") && r.URL.Path != "/v1/billing/webhook" {
			w.Header().Add("Vary", "Origin")
			origin := r.Header.Get("Origin")
			// Chrome omits Origin on an extension's GET requests. GET routes
			// are read-only, and account reads still need a session token.
			readOnly := r.Method == http.MethodGet && origin == ""
			if !s.originAllowed(origin) && !readOnly {
				writeError(w, http.StatusForbidden, errors.New("Request origin is not permitted."))
				return
			}
			if origin != "" {
				w.Header().Set("Access-Control-Allow-Origin", origin)
			}
			if r.Method == http.MethodOptions {
				w.Header().Set("Access-Control-Allow-Methods", "GET, POST")
				w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
				w.Header().Set("Access-Control-Max-Age", "600")
				if s.cloud == nil {
					w.Header().Set("Access-Control-Allow-Private-Network", "true")
				}
				w.WriteHeader(http.StatusNoContent)
				return
			}
		}
		if r.Method == http.MethodPost && (strings.HasPrefix(r.URL.Path, "/v1/") || strings.HasPrefix(r.URL.Path, "/internal/")) {
			contentType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
			if contentType != "application/json" && !strings.HasPrefix(r.URL.Path, "/internal/billing/") {
				writeError(w, http.StatusUnsupportedMediaType, errors.New("Send a JSON request."))
				return
			}
			select {
			case s.slots <- struct{}{}:
				defer func() { <-s.slots }()
			default:
				writeError(w, http.StatusTooManyRequests, errors.New("ApplyTally is busy. Try again in a moment."))
				return
			}
		}
		mux.ServeHTTP(w, r)
	})
}

func decode(w http.ResponseWriter, r *http.Request, target any, limit int64) bool {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
	decoder.DisallowUnknownFields()
	if decoder.Decode(target) != nil || decoder.Decode(new(any)) != io.EOF {
		writeError(w, http.StatusBadRequest, errors.New("Invalid or oversized request."))
		return false
	}
	return true
}

func writeJSON(w http.ResponseWriter, status int, result any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(result)
}

func writeError(w http.ResponseWriter, status int, err error) {
	writeJSON(w, status, map[string]string{"error": err.Error()})
}

func (s *server) importGitHub(w http.ResponseWriter, r *http.Request) {
	var input struct{ Handle string }
	if !decode(w, r, &input, 4096) {
		return
	}
	items, err := s.github.repos(r.Context(), input.Handle)
	if err != nil {
		status := http.StatusBadGateway
		if errors.Is(err, errGitHubInput) {
			status = http.StatusBadRequest
		}
		writeError(w, status, err)
		return
	}
	writeJSON(w, http.StatusOK, items)
}

func (s *server) importLinkedIn(w http.ResponseWriter, r *http.Request) {
	var input struct{ Filename, Contents string }
	if !decode(w, r, &input, 1500000) {
		return
	}
	items, err := importLinkedIn(input.Filename, input.Contents)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, http.StatusOK, items)
}

func (s *server) index(w http.ResponseWriter, r *http.Request) {
	var input struct{ Evidence []Evidence }
	if !decode(w, r, &input, 650000) {
		return
	}
	if err := validateEvidence(input.Evidence); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	texts := make([]string, len(input.Evidence))
	for i, item := range input.Evidence {
		texts[i] = item.text()
	}
	vectors, err := s.models.embed(r.Context(), texts)
	if err != nil {
		writeError(w, http.StatusBadGateway, errProvider)
		return
	}
	writeJSON(w, http.StatusOK, Index{s.models.embeddingModel(), evidenceDigest(input.Evidence), vectors})
}

func (s *server) analyze(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Page        Page
		Evidence    []Evidence
		Index       Index
		Resumes     []ResumeCandidate
		Eligibility Eligibility
	}
	if !decode(w, r, &input, 1500000) {
		return
	}
	if err := validateEligibility(input.Eligibility); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if err := validateEvidence(input.Evidence); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if err := validateResumeCandidates(input.Resumes); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if input.Index.Model != s.models.embeddingModel() || input.Index.Digest != evidenceDigest(input.Evidence) ||
		!validVectors(input.Index.Vectors, len(input.Evidence)) {
		writeError(w, http.StatusConflict, errors.New("Your profile index is stale. Open Profile and save it again."))
		return
	}
	page := input.Page
	if len(strings.TrimSpace(page.Text)) < 40 || !validText(page.Text, 28000) ||
		!validText(page.Title, 700) || !validText(page.Organization, 500) || !validText(page.Location, 500) {
		writeError(w, http.StatusUnprocessableEntity, errNotAJob)
		return
	}
	job, err := s.models.normalize(r.Context(), page)
	if err != nil {
		status := http.StatusBadGateway
		if errors.Is(err, errNotAJob) {
			status = http.StatusUnprocessableEntity
		}
		writeError(w, status, err)
		return
	}
	queries := make([]string, len(job.Requirements))
	for i, req := range job.Requirements {
		queries[i] = req.Text
	}
	resumeTexts := make([]string, len(input.Resumes))
	for i, resume := range input.Resumes {
		resumeTexts[i] = resume.text()
	}
	vectors, err := s.models.embed(r.Context(), append(queries, resumeTexts...))
	if err != nil {
		writeError(w, http.StatusBadGateway, errProvider)
		return
	}
	matches, ranked := retrieve(job, input.Evidence, input.Index.Vectors, vectors)
	ids := make([]string, len(ranked))
	for i, item := range ranked {
		ids[i] = item.ID
	}
	score := 0
	if len(ranked) != 0 {
		score, err = s.models.fit(r.Context(), job, ranked)
		if err != nil {
			writeError(w, http.StatusBadGateway, errProvider)
			return
		}
	}
	checks := checkEligibility(job, input.Eligibility)
	analysis := Analysis{Job: job, FitScore: score, QualificationScore: score, Eligibility: checks, Matches: matches, Ranks: ids}
	if eligibilityConflict(checks) {
		analysis.FitScore = min(score, eligibilityCap)
	}
	if len(input.Resumes) > 0 {
		analysis.Resume = recommendResume(job, input.Resumes, resumeTexts, vectors[len(queries):], vectors[:len(queries)], ranked)
	}
	writeJSON(w, http.StatusOK, analysis)
}

func (s *server) resume(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Contact  Contact
		Evidence []Evidence
	}
	if !decode(w, r, &input, 150000) {
		return
	}
	if err := validateContact(input.Contact); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if err := validateEvidence(input.Evidence); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if len(input.Evidence) > maxVersionEntries {
		writeError(w, http.StatusBadRequest, errors.New("Select up to 20 résumé entries."))
		return
	}
	data, err := buildResume(input.Contact, input.Evidence)
	if err != nil {
		writeError(w, http.StatusInternalServerError, errors.New("Could not generate the résumé."))
		return
	}
	w.Header().Set("Content-Type", resumeMIME)
	w.Header().Set("Content-Disposition", "attachment; filename=applytally-resume.docx")
	_, _ = w.Write(data)
}

func healthcheck(target string) int {
	client := &http.Client{Timeout: 3 * time.Second}
	res, err := client.Get(target)
	if err != nil {
		return 1
	}
	res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return 1
	}
	return 0
}
