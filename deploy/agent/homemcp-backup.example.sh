#!/usr/bin/env bash
# Example root-owned Restic backup wrapper for homemcp (`/usr/local/sbin/homemcp-backup`)
# Install with:
#   sudo install -m 0750 -o root -g root deploy/agent/homemcp-backup.example.sh /usr/local/sbin/homemcp-backup
#
# Required root-only secret files (never readable by homemcp or homemcpd):
#   /etc/homemcp/backup/restic.env   (0600 root:root): RESTIC_REPOSITORY, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY
#   /etc/homemcp/backup/restic.pass  (0600 root:root): Restic AES-256 repository passphrase
#
# Sanitized JSON status exports written for homemcpd read-only verbs:
#   /var/lib/homemcp/backup/{status.json,snapshots.json,stats.json}
set -Eeuo pipefail

STATUS_DIR="${HOMEMCP_BACKUP_STATUS_DIR:-/var/lib/homemcp/backup}"
STAGING_BASE="$STATUS_DIR/staging-restore"
RESTIC_ENV="${HOMEMCP_RESTIC_ENV:-/etc/homemcp/backup/restic.env}"
RESTIC_PASS="${HOMEMCP_RESTIC_PASS:-/etc/homemcp/backup/restic.pass}"
STACKS_ROOT="${HOMEMCP_STACKS_ROOT:-/srv/homelab/stacks}"
VAULTWARDEN_DATA="${HOMEMCP_VAULTWARDEN_DATA:-/srv/homelab/vaultwarden/data}"
NODE_BIN="/opt/homemcp/node/bin/node"
[ -x "$NODE_BIN" ] || NODE_BIN="$(command -v node || true)"

export RESTIC_PASSWORD_FILE="$RESTIC_PASS"
if [ -f "$RESTIC_ENV" ]; then
  # shellcheck disable=SC1090
  source "$RESTIC_ENV"
fi

mkdir -p "$STATUS_DIR" "$STAGING_BASE"

record_status() {
  local set_name="$1"
  local outcome="$2"
  local now_iso
  now_iso="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  if [ -n "$NODE_BIN" ]; then
    "$NODE_BIN" -e '
      const fs = require("node:fs");
      const [file, key, outcome, ts] = process.argv.slice(1);
      let data = {};
      try { data = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
      const prev = (data && typeof data[key] === "object" && data[key]) || {};
      data[key] = {
        ...prev,
        last_run: ts,
        last_status: outcome,
        ...(outcome === "success" ? { last_success: ts } : {}),
      };
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o644 });
      fs.renameSync(tmp, file);
    ' "$STATUS_DIR/status.json" "$set_name" "$outcome" "$now_iso"
  fi
}

export_metadata() {
  restic snapshots --json > "$STATUS_DIR/snapshots.json.tmp" && mv "$STATUS_DIR/snapshots.json.tmp" "$STATUS_DIR/snapshots.json"
  restic stats --mode raw-data --json > "$STATUS_DIR/stats.json.tmp" && mv "$STATUS_DIR/stats.json.tmp" "$STATUS_DIR/stats.json"
  chmod 0644 "$STATUS_DIR/snapshots.json" "$STATUS_DIR/stats.json"
}

run_set() {
  local set_name="$1"
  local tmp_stage
  tmp_stage="$(mktemp -d)"
  trap 'rm -rf "$tmp_stage"' RETURN

  case "$set_name" in
    vaultwarden)
      # Use consistent SQLite online backup before archiving
      if [ -f "$VAULTWARDEN_DATA/db.sqlite3" ] && command -v sqlite3 >/dev/null 2>&1; then
        sqlite3 "$VAULTWARDEN_DATA/db.sqlite3" ".backup '$tmp_stage/db.sqlite3'"
        sqlite3 "$tmp_stage/db.sqlite3" "PRAGMA integrity_check;" | grep -qx "ok"
      fi
      if restic backup --tag "set=vaultwarden" "$tmp_stage" "$VAULTWARDEN_DATA" --exclude "*.sqlite3*"; then
        record_status vaultwarden success
      else
        record_status vaultwarden failed
        return 1
      fi
      ;;
    configs)
      if restic backup --tag "set=configs" "$STACKS_ROOT" /etc/homemcp/agent.yaml --exclude "node_modules" --exclude ".git"; then
        record_status configs success
      else
        record_status configs failed
        return 1
      fi
      ;;
    system)
      if restic backup --tag "set=system" /etc /var/spool/cron --exclude "/etc/homemcp/backup"; then
        record_status system success
      else
        record_status system failed
        return 1
      fi
      ;;
    all)
      for s in vaultwarden configs system; do
        run_set "$s"
      done
      return 0
      ;;
    *)
      echo "Unknown backup set: $set_name (customize deploy/agent/homemcp-backup.example.sh for your sets)" >&2
      exit 1
      ;;
  esac

  export_metadata
}

cmd="${1:-}"
shift || true

case "$cmd" in
  run)
    run_set "${1:?Missing set name}"
    ;;
  maint)
    restic check
    record_status _maintenance success
    export_metadata
    ;;
  restore-test)
    target_set="${1:-vaultwarden}"
    snap_id="${2:-latest}"
    tmp_restore="$(mktemp -d)"
    trap 'rm -rf "$tmp_restore"' EXIT
    restic restore "$snap_id" --tag "set=$target_set" --target "$tmp_restore"
    echo "Restore test completed for set=$target_set snapshot=$snap_id"
    ;;
  restore-staging)
    snap_id="${1:?Missing snapshot id}"
    subdir="${2:?Missing staging subdir}"
    if [[ ! "$subdir" =~ ^[A-Za-z0-9._-]+$ ]]; then
      echo "Invalid staging_subdir" >&2
      exit 1
    fi
    dest="$STAGING_BASE/$subdir"
    mkdir -p "$dest"
    restic restore "$snap_id" --target "$dest"
    echo "Staged restore to $dest (live data untouched)"
    ;;
  prune-set)
    target_set="${1:?Missing set name}"
    shift
    restic forget --tag "set=$target_set" --keep-last 4 --keep-daily 14 --keep-weekly 8 --keep-monthly 12 --prune "$@"
    export_metadata
    ;;
  *)
    echo "Usage: $0 {run <set>|maint|restore-test <set> [snap]|restore-staging <snap> <subdir>|prune-set <set> [--dry-run]}" >&2
    exit 1
    ;;
esac
