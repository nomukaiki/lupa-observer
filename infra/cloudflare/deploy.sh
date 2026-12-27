#!/usr/bin/env bash
# Puts Lupa on a domain that is on your Cloudflare account: infra/cloudflare/deploy.sh lupa.observer
# Needs `npx wrangler login` once, and a deployed Lupa.
set -euo pipefail
cd "$(dirname "$0")"

domain="${1:?Usage: deploy.sh <domain>}"
origin="$(terraform -chdir=.. output -raw url)"
npx --yes wrangler@4 deploy --domain "${domain}" --var "ORIGIN:${origin}"
echo "Lupa: https://${domain} -> ${origin}"
