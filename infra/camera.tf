# The browser that pictures websites for the dashboard (../camera). It opens
# whatever a page asks for, so it is kept apart: its account may do nothing, and
# it reaches neither ClickHouse nor any secret. It costs nothing while unused.

resource "google_service_account" "camera" {
  account_id   = "${local.name}-camera"
  display_name = "Lupa camera"
  depends_on   = [google_project_service.apis]
}

resource "google_cloud_run_v2_service" "camera" {
  name                = "${local.name}-camera"
  location            = var.region
  ingress             = "INGRESS_TRAFFIC_ALL" # but Google turns away everyone except the invoker below
  deletion_protection = false

  template {
    service_account                  = google_service_account.camera.email
    timeout                          = "60s"
    max_instance_request_concurrency = 2

    scaling {
      min_instance_count = 0
      max_instance_count = 2
    }

    containers {
      image = local.camera_image

      resources {
        limits = {
          cpu    = "2"
          memory = "2Gi"
        }
        cpu_idle          = true
        startup_cpu_boost = true
      }
    }
  }

  # A deploy from GitHub leaves the name of its tool here.
  lifecycle {
    ignore_changes = [client, client_version]
  }
}

resource "google_cloud_run_v2_service_iam_member" "camera" {
  name     = google_cloud_run_v2_service.camera.name
  location = var.region
  role     = "roles/run.invoker"
  member   = google_service_account.run.member
}
