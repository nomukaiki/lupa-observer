variable "project_id" {
  description = "GCP project that hosts Lupa."
  type        = string
}

variable "region" {
  description = "Region for everything. europe-west1 (Belgium) because Cloud Run domain mappings are not offered in London."
  type        = string
  default     = "europe-west1"
}

variable "domain" {
  description = "Custom domain, e.g. \"lupa.observer\": the collector on ingest.<domain>, the dashboard on app.<domain>. Verify it in Google Search Console first. Empty keeps the *.run.app URL."
  type        = string
  default     = ""
}

variable "apps" {
  description = "Apps that send events, by id. origins limits a website's key to that website; leave it out for native apps. Each app gets its own write key: terraform output write_keys."
  type = map(object({
    name    = string
    origins = optional(list(string), [])
  }))

  validation {
    condition     = length(var.apps) > 0 && alltrue([for id in keys(var.apps) : can(regex("^[a-z0-9][a-z0-9.-]{0,63}$", id))])
    error_message = "Give at least one app; ids are lowercase letters, digits, dots and dashes."
  }
}

variable "google_client_id" {
  description = "OAuth client for signing in to the dashboard with Google (see README.md). Empty keeps the generated password."
  type        = string
  default     = ""
}

variable "google_client_secret" {
  description = "Secret of that OAuth client."
  type        = string
  default     = ""
  sensitive   = true

  validation {
    condition     = (var.google_client_id == "") == (var.google_client_secret == "")
    error_message = "Set google_client_id and google_client_secret together."
  }
}

variable "allowed_emails" {
  description = "Google accounts that may open the dashboard: Gmail or Google Workspace addresses."
  type        = list(string)
  default     = []

  validation {
    condition     = (var.google_client_id == "") == (length(var.allowed_emails) == 0)
    error_message = "Set allowed_emails together with google_client_id."
  }
}

variable "image_tag" {
  description = "Tag of the Lupa image in Artifact Registry. deploy.sh builds the image and passes this."
  type        = string
}

variable "max_instances" {
  description = "Upper bound of Cloud Run instances: caps the cost of a flood of events."
  type        = number
  default     = 3
}

variable "clickhouse_machine_type" {
  description = "Machine for ClickHouse. 4 GB of memory is the least it runs well on."
  type        = string
  default     = "e2-medium"
}

variable "clickhouse_disk_gb" {
  description = "Size of the data disk. It can grow later, never shrink."
  type        = number
  default     = 20
}

variable "clickhouse_image" {
  description = "ClickHouse image on Docker Hub. Stay on an LTS release (yy.3 or yy.8). A change takes effect when the machine restarts."
  type        = string
  default     = "clickhouse/clickhouse-server:25.8"
}
