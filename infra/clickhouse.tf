# ClickHouse on one small machine without a public address. Only the Cloud Run
# service can reach it, over a private network. Its data is on a disk of its own
# with a daily snapshot, so the machine itself can be replaced at any time.

resource "google_compute_network" "lupa" {
  name                    = local.name
  auto_create_subnetworks = false
  depends_on              = [google_project_service.apis]
}

resource "google_compute_subnetwork" "clickhouse" {
  name          = "${local.name}-clickhouse"
  network       = google_compute_network.lupa.id
  region        = var.region
  ip_cidr_range = "10.20.0.0/28"
  # Reaches Artifact Registry and Secret Manager without a public address or a paid NAT.
  private_ip_google_access = true
}

# Cloud Run takes its addresses from here; it needs a /26 or larger.
resource "google_compute_subnetwork" "run" {
  name          = "${local.name}-run"
  network       = google_compute_network.lupa.id
  region        = var.region
  ip_cidr_range = "10.20.1.0/26"
}

resource "google_compute_firewall" "clickhouse" {
  name                    = "${local.name}-run-to-clickhouse"
  network                 = google_compute_network.lupa.id
  source_ranges           = [google_compute_subnetwork.run.ip_cidr_range]
  target_service_accounts = [google_service_account.clickhouse.email]
  allow {
    protocol = "tcp"
    ports    = ["8123"]
  }
}

# `gcloud compute ssh --tunnel-through-iap`, for people with access to the project.
resource "google_compute_firewall" "iap_ssh" {
  name                    = "${local.name}-iap-ssh"
  network                 = google_compute_network.lupa.id
  source_ranges           = ["35.235.240.0/20"]
  target_service_accounts = [google_service_account.clickhouse.email]
  allow {
    protocol = "tcp"
    ports    = ["22"]
  }
}

resource "google_service_account" "clickhouse" {
  account_id   = "${local.name}-clickhouse"
  display_name = "Lupa ClickHouse machine"
  depends_on   = [google_project_service.apis]
}

resource "google_project_iam_member" "clickhouse_logs" {
  project = var.project_id
  role    = "roles/logging.logWriter"
  member  = google_service_account.clickhouse.member
}

resource "google_artifact_registry_repository_iam_member" "clickhouse_pull" {
  repository = google_artifact_registry_repository.docker_hub.name
  location   = var.region
  role       = "roles/artifactregistry.reader"
  member     = google_service_account.clickhouse.member
}

resource "google_secret_manager_secret_iam_member" "clickhouse_password" {
  secret_id = google_secret_manager_secret.secret["clickhouse-password"].id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.clickhouse.member
}

resource "google_compute_address" "clickhouse" {
  name         = "${local.name}-clickhouse"
  address_type = "INTERNAL"
  subnetwork   = google_compute_subnetwork.clickhouse.id
  region       = var.region
}

resource "google_compute_disk" "clickhouse" {
  name = "${local.name}-clickhouse-data"
  type = "pd-balanced"
  zone = "${var.region}-b"
  size = var.clickhouse_disk_gb

  # Every event is on this disk.
  lifecycle {
    prevent_destroy = true
  }
  depends_on = [google_project_service.apis]
}

resource "google_compute_resource_policy" "daily_snapshot" {
  name   = "${local.name}-daily-snapshot"
  region = var.region
  snapshot_schedule_policy {
    schedule {
      daily_schedule {
        days_in_cycle = 1
        start_time    = "03:00"
      }
    }
    retention_policy {
      max_retention_days    = 14
      on_source_disk_delete = "KEEP_AUTO_SNAPSHOTS"
    }
  }
  depends_on = [google_project_service.apis]
}

resource "google_compute_disk_resource_policy_attachment" "clickhouse" {
  name = google_compute_resource_policy.daily_snapshot.name
  disk = google_compute_disk.clickhouse.name
  zone = google_compute_disk.clickhouse.zone
}

resource "google_compute_instance" "clickhouse" {
  name                      = "${local.name}-clickhouse"
  machine_type              = var.clickhouse_machine_type
  zone                      = google_compute_disk.clickhouse.zone
  allow_stopping_for_update = true

  boot_disk {
    initialize_params {
      image = "cos-cloud/cos-stable"
      size  = 10
    }
  }

  attached_disk {
    source      = google_compute_disk.clickhouse.id
    device_name = "clickhouse"
  }

  # No access_config: no public address.
  network_interface {
    subnetwork = google_compute_subnetwork.clickhouse.id
    network_ip = google_compute_address.clickhouse.address
  }

  service_account {
    email  = google_service_account.clickhouse.email
    scopes = ["cloud-platform"]
  }

  shielded_instance_config {
    enable_secure_boot = true
  }

  metadata = {
    enable-oslogin             = "TRUE"
    google-logging-enabled     = "true"
    cos-update-strategy        = "update_enabled"
    clickhouse-image           = "${google_artifact_registry_repository.docker_hub.registry_uri}/${var.clickhouse_image}"
    clickhouse-config          = file("${path.module}/clickhouse/config.xml")
    clickhouse-users           = file("${path.module}/clickhouse/users.xml")
    clickhouse-password-secret = google_secret_manager_secret.secret["clickhouse-password"].id
    # Runs at every boot. A change here waits for the next one.
    startup-script = file("${path.module}/clickhouse/start.sh")
  }

  lifecycle {
    # A newer system image is no reason to rebuild the machine: it updates itself.
    ignore_changes = [boot_disk[0].initialize_params[0].image]
  }

  depends_on = [
    google_artifact_registry_repository_iam_member.clickhouse_pull,
    google_secret_manager_secret_iam_member.clickhouse_password,
    google_secret_manager_secret_version.secret,
  ]
}
