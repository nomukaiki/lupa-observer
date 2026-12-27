#!/usr/bin/env bash
# Builds the image with Cloud Build and rolls everything out with Terraform.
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

echo "==> Registry and build account (project ${project}, tag ${tag})"
terraform apply -var "image_tag=${tag}" \
  -target=google_artifact_registry_repository_iam_member.build_push \
  -target=google_project_iam_member.build \
  "$@"

image="$(terraform output -raw image_repository):${tag}"
echo "==> Building ${image}"
gcloud builds submit .. \
  --project "${project}" \
  --region "${region}" \
  --config cloudbuild.yaml \
  --substitutions "_IMAGE=${image}" \
  --service-account "$(terraform output -raw build_service_account)"

echo "==> Deploying"
terraform apply -var "image_tag=${tag}" "$@"

echo
echo "Lupa:               $(terraform output -raw url)"
if grep -qE '^google_client_id *= *"[^"]' terraform.tfvars; then
  echo "Dashboard sign-in:  Google, for the accounts in allowed_emails"
else
  echo "Dashboard password: terraform -chdir=infra output -raw dashboard_password"
fi
echo "Write keys:         terraform -chdir=infra output write_keys"
