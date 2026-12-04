variable "project_id" {
  description = "Google Cloud project that hosts ApplyTally."
  type        = string
}

variable "region" {
  description = "Region for Cloud Run, Artifact Registry and Cloud Scheduler."
  type        = string
  default     = "us-central1"
}

variable "firestore_location" {
  description = "Firestore location (multi-region nam5 or a region)."
  type        = string
  default     = "nam5"
}

variable "image" {
  description = "Container image for the API, e.g. us-central1-docker.pkg.dev/<project>/applytally/api:<git-sha>. Leave empty on the first apply to create only the registry and secrets."
  type        = string
  default     = ""
}

variable "extension_origins" {
  description = "Chrome extension origins allowed to call the API, e.g. [\"chrome-extension://<store-id>\"]."
  type        = list(string)
}

variable "site_url" {
  description = "Public website URL used for Stripe return pages, e.g. https://applytally.app."
  type        = string
}

variable "api_url" {
  description = "Public API URL when a custom domain is mapped. Defaults to the Cloud Run URL."
  type        = string
  default     = ""
}

variable "google_client_id" {
  description = "OAuth web client ID for Continue with Google on the website and, unless google_extension_client_id is set, the extension. Redirect URIs: https://<site>/auth/google/ and https://<extension-id>.chromiumapp.org/."
  type        = string
  default     = ""
}

variable "google_extension_client_id" {
  description = "Optional separate OAuth web client ID used only by the extension (redirect URI https://<extension-id>.chromiumapp.org/)."
  type        = string
  default     = ""
}

variable "stripe_publishable_key" {
  description = "Stripe publishable key (pk_live_ or pk_test_) the website uses for embedded payment. It is public by design."
  type        = string
}

variable "telnyx_from" {
  description = "Verified sender address for sign-in codes, e.g. login@mail.applytally.app."
  type        = string
}

variable "max_instances" {
  type    = number
  default = 10
}

variable "signins_per_ip_hour" {
  description = "Sign-in emails per client IP address per hour (0 turns the limit off)."
  type        = number
  default     = 20
}

variable "daily_request_limit" {
  description = "AI-backed requests per account per UTC day."
  type        = number
  default     = 300
}

variable "billing_account" {
  description = "Billing account ID for a budget alert. Empty disables the budget."
  type        = string
  default     = ""
}

variable "monthly_budget_usd" {
  type    = number
  default = 200
}

variable "alert_email" {
  description = "Email for uptime and budget alerts. Empty disables alerting."
  type        = string
  default     = ""
}
