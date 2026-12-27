# Lets the deploy job in .github/workflows/ci.yml put a new image on Cloud Run.
# There is no key to keep: Google trusts the token GitHub signs for a run of
# this repository's main branch, and nothing else.

locals {
  github = var.github_repository_id != ""
}

resource "google_project_service" "github" {
  for_each           = toset(local.github ? ["iamcredentials.googleapis.com", "sts.googleapis.com"] : [])
  service            = each.key
  disable_on_destroy = false
}

resource "google_iam_workload_identity_pool" "github" {
  count                     = local.github ? 1 : 0
  workload_identity_pool_id = "${local.name}-github"
  display_name              = "GitHub Actions"
  depends_on                = [google_project_service.apis, google_project_service.github]
}

resource "google_iam_workload_identity_pool_provider" "github" {
  count                              = local.github ? 1 : 0
  workload_identity_pool_id          = google_iam_workload_identity_pool.github[0].workload_identity_pool_id
  workload_identity_pool_provider_id = "github"
  display_name                       = "GitHub"

  attribute_mapping = {
    "google.subject"          = "assertion.sub"
    "attribute.repository_id" = "assertion.repository_id"
  }
  # The number, not the name: a name can be taken over once a repository is renamed or deleted.
  # A pull request runs on a ref of its own, so it never gets in.
  attribute_condition = "assertion.repository_id == '${var.github_repository_id}' && assertion.ref == 'refs/heads/main'"

  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
}

resource "google_service_account" "deploy" {
  count        = local.github ? 1 : 0
  account_id   = "${local.name}-deploy"
  display_name = "Lupa deploys from GitHub"
  depends_on   = [google_project_service.apis]
}

resource "google_service_account_iam_member" "deploy_github" {
  count              = local.github ? 1 : 0
  service_account_id = google_service_account.deploy[0].name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github[0].name}/attribute.repository_id/${var.github_repository_id}"
}

# What a deploy needs: push an image, change these two services, and let them go on running as their own accounts.
resource "google_artifact_registry_repository_iam_member" "deploy_push" {
  count      = local.github ? 1 : 0
  repository = google_artifact_registry_repository.images.name
  location   = var.region
  role       = "roles/artifactregistry.writer"
  member     = google_service_account.deploy[0].member
}

resource "google_cloud_run_v2_service_iam_member" "deploy" {
  count    = local.github ? 1 : 0
  name     = google_cloud_run_v2_service.lupa.name
  location = var.region
  role     = "roles/run.developer"
  member   = google_service_account.deploy[0].member
}

resource "google_cloud_run_v2_service_iam_member" "deploy_camera" {
  count    = local.github ? 1 : 0
  name     = google_cloud_run_v2_service.camera.name
  location = var.region
  role     = "roles/run.developer"
  member   = google_service_account.deploy[0].member
}

resource "google_service_account_iam_member" "deploy_run_as" {
  count              = local.github ? 1 : 0
  service_account_id = google_service_account.run.name
  role               = "roles/iam.serviceAccountUser"
  member             = google_service_account.deploy[0].member
}

resource "google_service_account_iam_member" "deploy_run_camera_as" {
  count              = local.github ? 1 : 0
  service_account_id = google_service_account.camera.name
  role               = "roles/iam.serviceAccountUser"
  member             = google_service_account.deploy[0].member
}
