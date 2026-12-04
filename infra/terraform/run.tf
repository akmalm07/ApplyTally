resource "google_cloud_run_v2_service" "api" {
  count               = var.image == "" ? 0 : 1
  name                = local.service
  location            = var.region
  ingress             = "INGRESS_TRAFFIC_ALL"
  deletion_protection = true

  template {
    service_account                  = google_service_account.api.email
    timeout                          = "90s"
    max_instance_request_concurrency = 12

    scaling {
      min_instance_count = 0
      max_instance_count = var.max_instances
    }

    containers {
      image = var.image
      ports {
        container_port = 8080
      }
      resources {
        limits = {
          cpu    = "1"
          memory = "512Mi"
        }
        cpu_idle          = true
        startup_cpu_boost = true
      }
      startup_probe {
        http_get {
          path = "/healthz"
        }
      }

      env {
        name  = "APPLYTALLY_MODE"
        value = "cloud"
      }
      env {
        name  = "GOOGLE_CLOUD_PROJECT"
        value = var.project_id
      }
      env {
        name  = "APPLYTALLY_PUBLIC_URL"
        value = local.api_url
      }
      env {
        name  = "APPLYTALLY_SITE_URL"
        value = trimsuffix(var.site_url, "/")
      }
      env {
        name  = "APPLYTALLY_ALLOWED_ORIGINS"
        value = join(",", var.extension_origins)
      }
      env {
        name  = "GOOGLE_CLIENT_ID"
        value = var.google_client_id
      }
      env {
        name  = "GOOGLE_EXTENSION_CLIENT_ID"
        value = var.google_extension_client_id
      }
      env {
        name  = "STRIPE_PUBLISHABLE_KEY"
        value = var.stripe_publishable_key
      }
      env {
        name  = "TELNYX_FROM"
        value = var.telnyx_from
      }
      env {
        name  = "PROMO_SECRET"
        value = google_secret_manager_secret.promo.id
      }
      env {
        name  = "SCHEDULER_SERVICE_ACCOUNT"
        value = google_service_account.scheduler.email
      }
      env {
        name  = "APPLYTALLY_DAILY_REQUEST_LIMIT"
        value = tostring(var.daily_request_limit)
      }
      env {
        name  = "APPLYTALLY_SIGNINS_PER_IP_HOUR"
        value = tostring(var.signins_per_ip_hour)
      }
      env {
        name = "SESSION_SIGNING_KEY"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.session_key.secret_id
            version = "latest"
          }
        }
      }
      dynamic "env" {
        for_each = local.provider_secrets
        content {
          name = env.key
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.provider[env.key].secret_id
              version = "latest"
            }
          }
        }
      }
    }
  }

  depends_on = [
    google_firestore_index.applications_by_user_created,
    google_secret_manager_secret_iam_member.provider,
    google_secret_manager_secret_iam_member.session_key,
    google_secret_manager_secret_version.session_key,
    google_project_iam_member.api_firestore,
  ]
}

# The extension calls the API directly; every route except config, sign-in and
# the Stripe webhook requires an ApplyTally session, enforced by the service.
resource "google_cloud_run_v2_service_iam_member" "public" {
  count    = var.image == "" ? 0 : 1
  name     = google_cloud_run_v2_service.api[0].name
  location = var.region
  role     = "roles/run.invoker"
  member   = "allUsers"
}
