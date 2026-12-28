#!/usr/bin/env bash
# Puts Lupa on a domain that is on your Cloudflare account: infra/cloudflare/deploy.sh lupa.observer
# Needs `npx wrangler login` once, and a deployed Lupa.
set -euo pipefail
cd "$(dirname "$0")"

domain="${1:?Usage: deploy.sh <domain>}"
origin="$(terraform -chdir=.. output -raw url)"
# A file, so that the key is not in the list of running programs.
secrets="$(mktemp)"
trap 'rm -f "${secrets}"' EXIT
printf '{"PROXY_KEY":"%s"}' "$(terraform -chdir=.. output -raw proxy_key)" > "${secrets}"
npx --yes wrangler@4 deploy --domain "${domain}" --var "ORIGIN:${origin}" --secrets-file "${secrets}"
echo "Lupa: https://${domain} -> ${origin}"
