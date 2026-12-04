# Invoices each account's capped usage for the previous month, on the 1st.
resource "google_cloud_scheduler_job" "close_month" {
  count     = var.image == "" ? 0 : 1
  name      = "applytally-billing-close-month"
  region    = var.region
  schedule  = "0 6 1 * *"
  time_zone = "Etc/UTC"

  retry_config {
    retry_count          = 5
    min_backoff_duration = "300s"
    max_doublings        = 3
  }

  http_target {
    http_method = "POST"
    uri         = "${local.api_url}/internal/billing/close"
    oidc_token {
      service_account_email = google_service_account.scheduler.email
      audience              = "${local.api_url}/internal/billing/close"
    }
  }
  depends_on = [google_project_service.apis]
}

# Emails card-billed accounts their bill so far on the two days before the
# 1st. The API skips other days, so it runs daily.
resource "google_cloud_scheduler_job" "remind_month" {
  count     = var.image == "" ? 0 : 1
  name      = "applytally-billing-remind"
  region    = var.region
  schedule  = "0 16 * * *"
  time_zone = "Etc/UTC"

  retry_config {
    retry_count          = 3
    min_backoff_duration = "300s"
    max_doublings        = 2
  }

  http_target {
    http_method = "POST"
    uri         = "${local.api_url}/internal/billing/remind"
    oidc_token {
      service_account_email = google_service_account.scheduler.email
      audience              = "${local.api_url}/internal/billing/remind"
    }
  }
  depends_on = [google_project_service.apis]
}
