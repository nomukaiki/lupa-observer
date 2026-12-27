resource "google_service_account" "run" {
  account_id   = "${local.name}-run"
  display_name = "Lupa Cloud Run service"
  depends_on   = [google_project_service.apis]
}

resource "google_secret_manager_secret_iam_member" "run" {
  for_each  = local.secrets
  secret_id = google_secret_manager_secret.secret[each.key].id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.run.member
}

resource "google_cloud_run_v2_service" "lupa" {
  name                 = local.name
  location             = var.region
  ingress              = "INGRESS_TRAFFIC_ALL"
  invoker_iam_disabled = true # The collector is public; the dashboard has its own sign-in.
  deletion_protection  = false

  template {
    service_account                  = google_service_account.run.email
    timeout                          = "60s"
    max_instance_request_concurrency = 80

    scaling {
      min_instance_count = 0
      max_instance_count = var.max_instances
    }

    vpc_access {
      egress = "PRIVATE_RANGES_ONLY"
      network_interfaces {
        network    = google_compute_network.lupa.id
        subnetwork = google_compute_subnetwork.run.id
      }
    }

    containers {
      image = local.image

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

      env {
        name  = "CLICKHOUSE_URL"
        value = "http://${google_compute_address.clickhouse.address}:8123"
      }
      env {
        name  = "CLICKHOUSE_USER"
        value = "lupa"
      }
      env {
        name  = "LUPA_COUNTRY_HEADER"
        value = "x-visitor-country" # set by the Worker in cloudflare/
      }
      env {
        name = "LUPA_APPS"
        value = jsonencode([for id, app in var.apps : {
          id       = id
          name     = app.name
          origins  = app.origins
          site     = app.site != null ? app.site : try(app.origins[0], null)
          writeKey = random_id.write_key[id].hex
        }])
      }

      env {
        name  = "LUPA_SEARCH_CONSOLE"
        value = var.search_console ? "on" : "off"
      }

      env {
        name  = "LUPA_CAMERA_URL"
        value = google_cloud_run_v2_service.camera.uri
      }

      dynamic "env" {
        for_each = local.google ? {
          GOOGLE_CLIENT_ID    = var.google_client_id
          LUPA_ALLOWED_EMAILS = join(",", var.allowed_emails)
        } : {}
        content {
          name  = env.key
          value = env.value
        }
      }

      dynamic "env" {
        for_each = local.secrets
        content {
          name = upper(replace(env.key, "-", "_"))
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.secret[env.key].secret_id
              version = google_secret_manager_secret_version.secret[env.key].version
            }
          }
        }
      }

      # The service waits up to 3 minutes for ClickHouse, which may still be on its first boot.
      startup_probe {
        period_seconds    = 5
        failure_threshold = 40
        http_get {
          path = "/health"
        }
      }
    }
  }

  # A deploy from GitHub leaves the name of its tool here.
  lifecycle {
    ignore_changes = [client, client_version]
  }

  depends_on = [
    google_compute_instance.clickhouse,
    google_compute_firewall.clickhouse,
    google_secret_manager_secret_iam_member.run,
  ]
}
