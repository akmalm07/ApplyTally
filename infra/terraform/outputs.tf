output "api_url" {
  value = local.api_url
}

output "image_repository" {
  value = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.applytally.repository_id}"
}

output "hosting_site" {
  value = google_firebase_hosting_site.site.site_id
}

output "stripe_webhook_url" {
  value = "${local.api_url}/v1/billing/webhook"
}

output "secrets_to_fill" {
  value = values(local.provider_secrets)
}
