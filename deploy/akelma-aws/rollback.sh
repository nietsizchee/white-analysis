#!/usr/bin/env bash
# AKELMA AWS passive systemd template rollback.
# Default is dry-run. --apply stops/disables the timer and service if present,
# removes the unit files and reloads systemd. It NEVER deletes data, SQLite
# databases, backups or logs (evidence must be preserved).
set -euo pipefail

UNIT_DIR="${AKELMA_SYSTEMD_DIR:-/etc/systemd/system}"
APPLY=0
if [[ "${1:-}" == "--apply" ]]; then
  APPLY=1
elif [[ -n "${1:-}" && "${1:-}" != "--dry-run" ]]; then
  echo "Bilinmeyen argüman: $1 (yalnız --dry-run veya --apply)" >&2
  exit 2
fi

echo "AKELMA AWS pasif geri alma planı"
echo "  1) akelma-research.timer ve akelma-research.service durdurulur/etkisizleştirilir (varsa)"
echo "  2) unit dosyaları kaldırılır: $UNIT_DIR/akelma-research.service, $UNIT_DIR/akelma-research.timer"
echo "  3) systemctl daemon-reload"
echo "  4) /var/lib/akelma-research, /var/log/akelma-research, yedekler ve deliller SİLİNMEZ."

if [[ "$APPLY" != "1" ]]; then
  echo "Dry-run: değişiklik yapılmadı. Uygulamak için --apply kullanın."
  exit 0
fi

if command -v systemctl >/dev/null 2>&1; then
  systemctl disable --now akelma-research.timer 2>/dev/null || true
  systemctl stop akelma-research.service 2>/dev/null || true
fi
rm -f "$UNIT_DIR/akelma-research.service" "$UNIT_DIR/akelma-research.timer"
if command -v systemctl >/dev/null 2>&1; then
  systemctl daemon-reload
fi
echo "Geri alma tamamlandı. Veri, günlük, yedek ve deliller korunuyor."
