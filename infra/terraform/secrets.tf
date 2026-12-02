resource "google_secret_manager_secret" "provider" {
  for_each  = local.provider_secrets
  secret_id = each.value
  replication {
    auto {}
  }
  depends_on = [google_project_service.apis]
}

resource "google_secret_manager_secret_iam_member" "provider" {
  for_each  = google_secret_manager_secret.provider
  secret_id = each.value.id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.api.email}"
}

# Session signing key, generated once. Rotating it signs everyone out.
resource "random_password" "session_key" {
  length  = 64
  special = false
}

resource "google_secret_manager_secret" "session_key" {
  secret_id = "applytally-session-signing-key"
  replication {
    auto {}
  }
  depends_on = [google_project_service.apis]
}

resource "google_secret_manager_secret_version" "session_key" {
  secret      = google_secret_manager_secret.session_key.id
  secret_data = random_password.session_key.result
}

resource "google_secret_manager_secret_iam_member" "session_key" {
  secret_id = google_secret_manager_secret.session_key.id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.api.email}"
}

# Promo code: {"code":"LAUNCH","limit":100,"freeApplications":30}.
# "limit" is how many people may redeem it (the first X). The API reads the
# latest version every minute, so add a new version to change the code or X:
#   printf '{"code":"LAUNCH","limit":100,"freeApplications":30}' | \
#     gcloud secrets versions add applytally-promo --data-file=-
resource "google_secret_manager_secret" "promo" {
  secret_id = "applytally-promo"
  replication {
    auto {}
  }
  depends_on = [google_project_service.apis]
}

resource "google_secret_manager_secret_version" "promo_disabled" {
  secret      = google_secret_manager_secret.promo.id
  secret_data = jsonencode({ code = "", limit = 0, freeApplications = 0 })
  lifecycle {
    ignore_changes = [secret_data, enabled]
  }
}

resource "google_secret_manager_secret_iam_member" "promo" {
  secret_id = google_secret_manager_secret.promo.id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.api.email}"
}
