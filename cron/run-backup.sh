#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

export NODE_ENV="${NODE_ENV:-production}"
export APP_DIR="${APP_DIR:-${SCRIPT_DIR}/../FromTheHeartPantry}"
export BACKUP_DIR="${BACKUP_DIR:-/opt/pantry/shared/backups}"
export BACKUP_RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-7}"

/usr/bin/env node "${SCRIPT_DIR}/backup-db-xlsx.js"
