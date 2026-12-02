# Static website on Firebase Hosting (global CDN, free TLS, custom domains).
# Content is deployed with: npx firebase-tools deploy --only hosting --project <project>
resource "google_firebase_project" "this" {
  provider   = google-beta
  project    = var.project_id
  depends_on = [google_project_service.apis]
}

resource "google_firebase_hosting_site" "site" {
  provider   = google-beta
  project    = var.project_id
  site_id    = "${var.project_id}-site"
  depends_on = [google_firebase_project.this]
}
