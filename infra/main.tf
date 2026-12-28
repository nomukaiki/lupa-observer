locals {
  name         = "lupa"
  image        = "${google_artifact_registry_repository.images.registry_uri}/service:${var.image_tag}"
  camera_image = "${google_artifact_registry_repository.images.registry_uri}/camera:${var.camera_tag}"
  google       = var.google_client_id != ""
  # The dashboard password stays generated, so it is there again if Google sign-in is taken out.
  generated = toset(["clickhouse-password", "dashboard-password", "session-key", "proxy-key"])
  secrets = setunion(
    local.generated,
    local.google ? ["google-client-secret"] : [],
    nonsensitive(var.bing_webmaster_api_key != "") ? ["bing-webmaster-api-key"] : [],
  )
  given = {
    google-client-secret   = var.google_client_secret
    bing-webmaster-api-key = var.bing_webmaster_api_key
  }
}

resource "google_project_service" "apis" {
  for_each = setunion(var.search_console ? ["searchconsole.googleapis.com"] : [], [
    "artifactregistry.googleapis.com",
    "cloudbuild.googleapis.com",
    "cloudresourcemanager.googleapis.com",
    "compute.googleapis.com",
    "iam.googleapis.com",
    "iap.googleapis.com",
    "run.googleapis.com",
    "secretmanager.googleapis.com",
  ])
  service            = each.key
  disable_on_destroy = false
}

# --- Images -----------------------------------------------------------------

resource "google_artifact_registry_repository" "images" {
  repository_id = local.name
  location      = var.region
  format        = "DOCKER"
  description   = "Lupa service images"

  # The 5 newest images, and nothing else older than 30 days.
  cleanup_policies {
    id     = "keep-recent"
    action = "KEEP"
    most_recent_versions {
      keep_count = 5
    }
  }
  cleanup_policies {
    id     = "delete-old"
    action = "DELETE"
    condition {
      older_than = "2592000s"
    }
  }

  depends_on = [google_project_service.apis]
}

# Fetches ClickHouse from Docker Hub for a machine that has no way out to the internet.
resource "google_artifact_registry_repository" "docker_hub" {
  repository_id = "${local.name}-docker-hub"
  location      = var.region
  format        = "DOCKER"
  mode          = "REMOTE_REPOSITORY"
  description   = "Docker Hub, cached"

  remote_repository_config {
    docker_repository {
      public_repository = "DOCKER_HUB"
    }
  }

  depends_on = [google_project_service.apis]
}

# Cloud Build runs as its own account with only what a build needs.
resource "google_service_account" "build" {
  account_id   = "${local.name}-build"
  display_name = "Lupa image builds"
  depends_on   = [google_project_service.apis]
}

resource "google_project_iam_member" "build" {
  for_each = toset([
    "roles/logging.logWriter",
    "roles/storage.objectViewer", # read the uploaded source from the Cloud Build bucket
  ])
  project = var.project_id
  role    = each.key
  member  = google_service_account.build.member
}

resource "google_artifact_registry_repository_iam_member" "build_push" {
  repository = google_artifact_registry_repository.images.name
  location   = var.region
  role       = "roles/artifactregistry.writer"
  member     = google_service_account.build.member
}

# --- Secrets ----------------------------------------------------------------

# Generated here, except those given in terraform.tfvars. Replacing dashboard-password or session-key signs everyone out.
resource "random_password" "secret" {
  for_each = local.generated
  length   = each.key == "dashboard-password" ? 24 : 48
  special  = false
}

resource "google_secret_manager_secret" "secret" {
  for_each  = local.secrets
  secret_id = "${local.name}-${each.key}"
  replication {
    auto {}
  }
  depends_on = [google_project_service.apis]
}

resource "google_secret_manager_secret_version" "secret" {
  for_each    = local.secrets
  secret      = google_secret_manager_secret.secret[each.key].id
  secret_data = contains(local.generated, each.key) ? random_password.secret[each.key].result : local.given[each.key]
}

# Write keys end up inside pages and apps, so they are not secrets.
resource "random_id" "write_key" {
  for_each    = var.apps
  prefix      = "lw_"
  byte_length = 12
}
