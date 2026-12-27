#!/usr/bin/env bash
# Builds the images with Cloud Build and rolls everything out with Terraform.
# GitHub deploys merges to main by itself (see README.md); this is for changes to the infrastructure and its settings.
# Run from anywhere: infra/deploy.sh   (extra arguments go to terraform apply)
set -euo pipefail
cd "$(dirname "$0")"

setting() { sed -nE "s/^$1 *= *\"([^\"]+)\".*/\1/p" terraform.tfvars; }
project="$(setting project_id)"
region="$(setting region)"
region="${region:-europe-west1}"

tag="$(git rev-parse --short HEAD)"
if [[ -n "$(git status --porcelain -- .. ':!.')" ]]; then
  tag="${tag}-dirty-$(date +%Y%m%d%H%M%S)"
fi

# Named after what is in camera/, so that it is only built when that changes.
camera_tag="$(git rev-parse --short HEAD:camera)"
if [[ -n "$(git status --porcelain -- ../camera)" ]]; then
  camera_tag="${camera_tag}-dirty-$(date +%Y%m%d%H%M%S)"
fi

echo "==> Registry and build account (project ${project}, tag ${tag})"
terraform apply -var "image_tag=${tag}" -var "camera_tag=${camera_tag}" \
  -target=google_artifact_registry_repository_iam_member.build_push \
  -target=google_project_iam_member.build \
  "$@"

build() { # image folder
  echo "==> Building $1"
  gcloud builds submit "$2" \
    --project "${project}" \
    --region "${region}" \
    --config cloudbuild.yaml \
    --substitutions "_IMAGE=$1,_COMMIT=${tag}" \
    --service-account "$(terraform output -raw build_service_account)"
}

repository="$(terraform output -raw image_repository)"
build "${repository}:${tag}" ..
camera="${repository%/*}/camera:${camera_tag}"
if ! gcloud artifacts docker images describe "${camera}" --project "${project}" >/dev/null 2>&1; then
  build "${camera}" ../camera
fi

echo "==> Deploying"
terraform apply -var "image_tag=${tag}" -var "camera_tag=${camera_tag}" "$@"

echo
echo "Lupa:               $(terraform output -raw url)"
if grep -qE '^google_client_id *= *"[^"]' terraform.tfvars; then
  echo "Dashboard sign-in:  Google, for the accounts in allowed_emails"
else
  echo "Dashboard password: terraform -chdir=infra output -raw dashboard_password"
fi
echo "Write keys:         terraform -chdir=infra output write_keys"
