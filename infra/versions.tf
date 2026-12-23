terraform {
  required_version = ">= 1.9"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 7.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }

  # State lives in a GCS bucket created once by hand (see README.md):
  #   terraform init -backend-config="bucket=<project-id>-tfstate"
  # It holds the generated passwords, so keep the bucket private.
  backend "gcs" {
    prefix = "lupa"
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
}
