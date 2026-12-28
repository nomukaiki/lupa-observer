output "url" {
  description = "Where Lupa runs. The dashboard is at /, and the SDKs take this as their endpoint."
  value       = google_cloud_run_v2_service.lupa.uri
}

output "write_keys" {
  description = "The key each app's SDK sends."
  value       = { for id, key in random_id.write_key : id => key.hex }
}

output "dashboard_password" {
  description = "terraform output -raw dashboard_password. Not used while Google sign-in is set up."
  value       = random_password.secret["dashboard-password"].result
  sensitive   = true
}

output "proxy_key" {
  description = "Proves to Lupa that a request came through the Worker in cloudflare/, whose deploy.sh reads it."
  value       = random_password.secret["proxy-key"].result
  sensitive   = true
}

output "service_account" {
  description = "Who Lupa is to Google: add this address to a site in Search Console."
  value       = google_service_account.run.email
}

output "image_repository" {
  value = "${google_artifact_registry_repository.images.registry_uri}/service"
}

output "github_secrets" {
  description = "What the deploy job on GitHub needs, as repository secrets (see README.md)."
  value = local.github ? {
    GCP_IMAGE             = "${google_artifact_registry_repository.images.registry_uri}/service"
    GCP_PROJECT           = var.project_id
    GCP_REGION            = var.region
    GCP_SERVICE_ACCOUNT   = google_service_account.deploy[0].email
    GCP_IDENTITY_PROVIDER = google_iam_workload_identity_pool_provider.github[0].name
  } : {}
}

output "build_service_account" {
  value = google_service_account.build.id
}
