#!/bin/bash
# Starts ClickHouse on the machine that clickhouse.tf makes. Runs at every boot.
set -euo pipefail

metadata() {
  curl -sSf -H "Metadata-Flavor: Google" "http://metadata.google.internal/computeMetadata/v1/instance/$1"
}

# Access granted a moment ago can take minutes to work, so a first boot may have to wait.
retry() {
  local try
  for try in {1..60}; do
    "$@" && return
    sleep 10
  done
  echo "Gave up on: $1" >&2
  return 1
}

DISK=/dev/disk/by-id/google-clickhouse
DATA=/mnt/disks/clickhouse
CONFIG=/var/lib/lupa
export HOME=$CONFIG # Docker's settings go here: /root is read-only on this system.

mkdir -p "$DATA" "$CONFIG"
if ! blkid "$DISK" >/dev/null; then
  mkfs.ext4 -q -m 0 "$DISK"
fi
mountpoint -q "$DATA" || mount -o discard,defaults,noatime "$DISK" "$DATA"
resize2fs "$DISK" # Uses the space when the disk has grown.

metadata attributes/clickhouse-config >"$CONFIG/config.xml"
metadata attributes/clickhouse-users >"$CONFIG/users.xml"
image=$(metadata attributes/clickhouse-image)
secret=$(metadata attributes/clickhouse-password-secret)

write_password() {
  local token answer
  token=$(metadata service-accounts/default/token | grep -o '"access_token": *"[^"]*"' | cut -d'"' -f4) || return
  answer=$(curl -sSf -H "Authorization: Bearer $token" "https://secretmanager.googleapis.com/v1/$secret/versions/latest:access") || return
  # /run is in memory, so the password is never on a disk.
  (umask 077 && echo "CLICKHOUSE_PASSWORD=$(grep -o '"data": *"[^"]*"' <<<"$answer" | cut -d'"' -f4 | base64 -d)" >/run/lupa-clickhouse.env)
}
retry write_password

docker-credential-gcr configure-docker --registries="${image%%/*}"
retry docker pull -q "$image"

docker rm -f clickhouse 2>/dev/null || true
docker run -d --name clickhouse --restart always \
  --stop-timeout 60 \
  --ulimit nofile=262144:262144 \
  --log-opt max-size=20m --log-opt max-file=3 \
  -p 8123:8123 \
  -v "$DATA:/var/lib/clickhouse" \
  -v "$CONFIG/config.xml:/etc/clickhouse-server/config.d/lupa.xml:ro" \
  -v "$CONFIG/users.xml:/etc/clickhouse-server/users.d/lupa.xml:ro" \
  -e CLICKHOUSE_USER=lupa --env-file /run/lupa-clickhouse.env \
  "$image"
docker image prune -af >/dev/null
