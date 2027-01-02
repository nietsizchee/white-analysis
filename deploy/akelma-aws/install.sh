#!/usr/bin/env bash
# AKELMA AWS passive systemd template installer.
# Default is dry-run and makes no change. --apply only copies the passive
# templates and reloads systemd; it NEVER enables or starts the service/timer.
# Never connects to AWS or any network service. Extra cost: 0 USD.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UNIT_DIR="${AKELMA_SYSTEMD_DIR:-/etc/systemd/system}"
APPROVAL_DIR="${AKELMA_APPROVAL_DIR:-/etc/akelma-research}"
APPLY=0
if [[ "${1:-}" == "--apply" ]]; then
  APPLY=1
elif [[ -n "${1:-}" && "${1:-}" != "--dry-run" ]]; then
  echo "Bilinmeyen argüman: $1 (yalnız --dry-run veya --apply)" >&2
  exit 2
fi

if [[ "$(uname -m)" != "aarch64" && "${AKELMA_ALLOW_ARCH_MISMATCH:-0}" != "1" ]]; then
  echo "UYARI: bu şablon ARM64 (aarch64) içindir; mevcut mimari: $(uname -m)" >&2
fi

echo "AKELMA AWS pasif kurulum planı"
echo "  1) unit dosyalarını kopyala: akelma-research.service, akelma-research.timer -> $UNIT_DIR"
echo "  2) systemctl daemon-reload"
echo "  3) SERVİS/TİMER ETKİNLEŞTİRİLMEZ ve BAŞLATILMAZ (varsayılan kapalı)."
echo "  4) Onay dosyası olmadan servis çalışmaz: $APPROVAL_DIR/APPROVED"
echo "  Veri/delil silinmez; AWS bağlantısı yapılmaz; ek ücret 0 USD."

if [[ "$APPLY" != "1" ]]; then
  echo "Dry-run: değişiklik yapılmadı. Uygulamak için --apply kullanın (servis yine de başlatılmaz)."
  exit 0
fi

install -d -m 0700 "$UNIT_DIR"
install -d -m 0700 "$APPROVAL_DIR"
install -m 0644 "$ROOT_DIR/systemd/akelma-research.service" "$UNIT_DIR/akelma-research.service"
install -m 0644 "$ROOT_DIR/systemd/akelma-research.timer" "$UNIT_DIR/akelma-research.timer"
if command -v systemctl >/dev/null 2>&1; then
  systemctl daemon-reload
fi
echo "Pasif şablonlar kuruldu. Servis ve timer hâlâ KAPALI; başlatılmadı ve etkinleştirilmedi."
echo "Etkinleştirme yalnız operatör onayından sonra elle yapılmalıdır."
