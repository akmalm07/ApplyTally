data "google_project" "this" {}

locals {
  service = "applytally-api"
  api_url = var.api_url != "" ? trimsuffix(var.api_url, "/") : "https://${local.service}-${data.google_project.this.number}.${var.region}.run.app"

  # Secret values are added out of band (gcloud secrets versions add) so they
  # never enter Terraform state. The signing key and promo default are the
  # exceptions, managed below.
  provider_secrets = {
    OPENAI_API_KEY        = "applytally-openai-api-key"
    JEV_API_KEY           = "applytally-jev-api-key"
    TELNYX_API_KEY        = "applytally-telnyx-api-key"
    STRIPE_SECRET_KEY     = "applytally-stripe-secret-key"
    STRIPE_WEBHOOK_SECRET = "applytally-stripe-webhook-secret"
  }
}

resource "google_project_service" "apis" {
  for_each = toset([
    "run.googleapis.com",
    "artifactregistry.googleapis.com",
    "firestore.googleapis.com",
    "secretmanager.googleapis.com",
    "cloudscheduler.googleapis.com",
    "iam.googleapis.com",
    "monitoring.googleapis.com",
    "firebase.googleapis.com",
    "firebasehosting.googleapis.com",
    "firebaserules.googleapis.com",
  ])
  service            = each.value
  disable_on_destroy = false
}

resource "google_artifact_registry_repository" "applytally" {
  repository_id = "applytally"
  location      = var.region
  format        = "DOCKER"
  cleanup_policies {
    id     = "keep-recent"
    action = "KEEP"
    most_recent_versions {
      keep_count = 15
    }
  }
  depends_on = [google_project_service.apis]
}

resource "google_service_account" "api" {
  account_id   = "applytally-api"
  display_name = "ApplyTally API (Cloud Run)"
}

resource "google_service_account" "scheduler" {
  account_id   = "applytally-scheduler"
  display_name = "ApplyTally monthly billing job"
}

resource "google_project_iam_member" "api_firestore" {
  project = var.project_id
  role    = "roles/datastore.user"
  member  = "serviceAccount:${google_service_account.api.email}"
}
