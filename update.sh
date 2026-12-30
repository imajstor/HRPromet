#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

TARGET_DIR=""
MODE="auto"
ZIP_FILE=""
INSTALL_SERVICES="false"
USE_DOCKER="false"
SKIP_BACKUP="false"

print_help() {
  cat <<'EOF'
HC Promet - Skripta za brzo ažuriranje i objavu na Raspberry Pi / Linux poslužitelj

Upotreba:
  sudo ./update.sh /putanja/do/hc-promet.zip [opcije]
  sudo ./update.sh --git [opcije]
  sudo ./update.sh --rebuild [opcije]

Načini rada:
  <putanja.zip>       Ažurira kod iz ZIP arhive (npr. preuzete iz AI Studija)
                      uz potpuno očuvanje postojeće baze (data/) i .env tajni
  --git               Povlači najnoviji kod putem 'git pull --ff-only'
  --rebuild           Ponovno instalira ovisnosti i gradi sučelje iz lokalnog koda

Opcije:
  --dir <putanja>     Ciljna mapa aplikacije (zadano: /opt/hc-promet ako postoji,
                      inače mapa u kojoj se skripta nalazi)
  --install-services  Instalira/ažurira systemd servise (hc-promet-collector i
                      hc-promet) i uključuje njihovo automatsko pokretanje
  --docker            Umjesto systemd servisa ponovno gradi i pokreće Docker Compose
  --no-backup         Preskače automatski sigurnosni backup baze prije ažuriranja
  --help, -h          Prikazuje ovu pomoć

Primjeri za Raspberry Pi:
  # 1) Prvo postavljanje ili ažuriranje iz preuzetog ZIP-a na /opt/hc-promet:
  sudo /opt/hc-promet/update.sh /tmp/hc-promet.zip

  # 2) Prvo postavljanje s automatskom instalacijom systemd servisa:
  sudo ./update.sh /tmp/hc-promet.zip --dir /opt/hc-promet --install-services

  # 3) Ažuriranje iz Git repozitorija:
  sudo /opt/hc-promet/update.sh --git
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --git)
      MODE="git"
      shift
      ;;
    --rebuild)
      MODE="rebuild"
      shift
      ;;
    --dir)
      if [ $# -lt 2 ]; then
        echo "[GREŠKA] Opcija --dir zahtijeva putanju."
        exit 1
      fi
      TARGET_DIR="$2"
      shift 2
      ;;
    --install-services)
      INSTALL_SERVICES="true"
      shift
      ;;
    --docker)
      USE_DOCKER="true"
      shift
      ;;
    --no-backup)
      SKIP_BACKUP="true"
      shift
      ;;
    --help|-h)
      print_help
      exit 0
      ;;
    -*)
      echo "[GREŠKA] Nepoznata opcija: $1"
      echo "Pokrenite ./update.sh --help za upute."
      exit 1
      ;;
    *)
      if [ -z "$ZIP_FILE" ]; then
        ZIP_FILE="$1"
        MODE="zip"
        shift
      else
        echo "[GREŠKA] Suvišan argument: $1"
        exit 1
      fi
      ;;
  esac
done

if [ -z "$TARGET_DIR" ]; then
  if [ -f "/opt/hc-promet/package.json" ] || [ "$INSTALL_SERVICES" = "true" ]; then
    TARGET_DIR="/opt/hc-promet"
  else
    TARGET_DIR="$SCRIPT_DIR"
  fi
fi

if [ "$MODE" = "auto" ]; then
  if [ -d "$TARGET_DIR/.git" ]; then
    MODE="git"
  else
    MODE="rebuild"
  fi
fi

echo "=================================================="
echo "  HC Promet - Ažuriranje na Raspberry Pi / Linux"
echo "=================================================="
echo "Ciljna mapa: $TARGET_DIR"
echo "Način rada:  $MODE"
echo ""

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "[GREŠKA] Node.js ili npm nije pronađen. Instalirajte Node.js 22 LTS."
  exit 1
fi

TMP_DIR=""
cleanup() {
  if [ -n "$TMP_DIR" ] && [ -d "$TMP_DIR" ]; then
    rm -rf "$TMP_DIR"
  fi
}
trap cleanup EXIT

SRC_DIR=""

if [ "$MODE" = "zip" ]; then
  if [ ! -f "$ZIP_FILE" ]; then
    echo "[GREŠKA] ZIP datoteka nije pronađena: $ZIP_FILE"
    exit 1
  fi
  if ! command -v unzip >/dev/null 2>&1; then
    echo "[GREŠKA] Alat 'unzip' nije instaliran. Pokrenite: sudo apt install -y unzip"
    exit 1
  fi

  TMP_DIR="$(mktemp -d)"
  echo "[1/6] Raspakiravanje i provjera ZIP arhive..."
  unzip -q "$ZIP_FILE" -d "$TMP_DIR"

  if [ -f "$TMP_DIR/package.json" ]; then
    SRC_DIR="$TMP_DIR"
  else
    SUBDIR_COUNT="$(find "$TMP_DIR" -mindepth 1 -maxdepth 1 -type d | wc -l | tr -d ' ')"
    if [ "$SUBDIR_COUNT" = "1" ]; then
      CANDIDATE="$(find "$TMP_DIR" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
      if [ -f "$CANDIDATE/package.json" ]; then
        SRC_DIR="$CANDIDATE"
      fi
    fi
  fi

  if [ -z "$SRC_DIR" ] || [ ! -f "$SRC_DIR/package.json" ]; then
    echo "[GREŠKA] ZIP arhiva ne sadrži valjani HC Promet projekt (nedostaje package.json)."
    exit 1
  fi
  echo "      Provjera uspješna."
else
  if [ ! -f "$TARGET_DIR/package.json" ]; then
    echo "[GREŠKA] U mapi $TARGET_DIR nije pronađen package.json."
    exit 1
  fi
fi

mkdir -p "$TARGET_DIR" "$TARGET_DIR/data" "$TARGET_DIR/seed"

# Sigurnosna kopija postojeće baze prije bilo kakve promjene
DB_FILE="$TARGET_DIR/data/hc_traffic.db"
if [ "$SKIP_BACKUP" = "false" ] && [ -f "$DB_FILE" ] && [ -s "$DB_FILE" ]; then
  BACKUP_DIR="$TARGET_DIR/data/backups"
  mkdir -p "$BACKUP_DIR"
  STAMP="$(date +%Y%m%d_%H%M%S)"
  BACKUP_FILE="$BACKUP_DIR/hc_traffic_pre_update_${STAMP}.db"
  echo "[2/6] Izrada sigurnosne kopije postojeće baze..."
  if command -v sqlite3 >/dev/null 2>&1; then
    sqlite3 "$DB_FILE" ".backup '$BACKUP_FILE'"
  else
    cp -p "$DB_FILE" "$BACKUP_FILE"
  fi
  echo "      Spremljeno u: $BACKUP_FILE"
  # Zadrži zadnjih 5 automatskih backupa da se ne puni SD kartica
  find "$BACKUP_DIR" -maxdepth 1 -name 'hc_traffic_pre_update_*.db' -type f | sort -r | tail -n +6 | xargs -r rm -f
else
  echo "[2/6] Sigurnosna kopija preskočena (baza još ne postoji ili je odabrano --no-backup)."
fi

SYSTEMD_PRESENT="false"
if command -v systemctl >/dev/null 2>&1; then
  if [ -f "/etc/systemd/system/hc-promet.service" ] || [ -f "/etc/systemd/system/hc-promet-collector.service" ]; then
    SYSTEMD_PRESENT="true"
  fi
fi

if [ "$USE_DOCKER" = "false" ] && [ "$SYSTEMD_PRESENT" = "true" ]; then
  echo "[3/6] Zaustavljanje aktivnih systemd servisa..."
  systemctl stop hc-promet.service hc-promet-collector.service 2>/dev/null || true
else
  echo "[3/6] Priprema ažuriranja koda..."
fi

echo "[4/6] Ažuriranje datoteka (čuvaju se .env i data/)..."
if [ "$MODE" = "zip" ]; then
  # Nikada ne diraj postojeći .env ni data/ ni node_modules/
  rm -rf "$SRC_DIR/.env" "$SRC_DIR/data" "$SRC_DIR/node_modules" "$SRC_DIR/dist"
  if [ -d "$SRC_DIR/src" ]; then
    rm -rf "$TARGET_DIR/src"
  fi
  if [ -d "$SRC_DIR/server" ]; then
    rm -rf "$TARGET_DIR/server"
  fi
  if [ -d "$SRC_DIR/deploy" ]; then
    rm -rf "$TARGET_DIR/deploy"
  fi
  cp -a "$SRC_DIR/." "$TARGET_DIR/"
elif [ "$MODE" = "git" ]; then
  if ! command -v git >/dev/null 2>&1; then
    echo "[GREŠKA] Alat 'git' nije instaliran."
    exit 1
  fi
  git -C "$TARGET_DIR" pull --ff-only
fi

cd "$TARGET_DIR"

if [ ! -f "$TARGET_DIR/.env" ] && [ -f "$TARGET_DIR/.env.example" ]; then
  cp "$TARGET_DIR/.env.example" "$TARGET_DIR/.env"
  echo "      [INFO] Kreiran je početni .env iz .env.example — upišite B2B tajne u $TARGET_DIR/.env."
fi

chmod +x "$TARGET_DIR/start.sh" "$TARGET_DIR/update.sh" 2>/dev/null || true

if [ "$USE_DOCKER" = "true" ]; then
  if ! command -v docker >/dev/null 2>&1; then
    echo "[GREŠKA] Docker nije instaliran."
    exit 1
  fi
  echo "[5/6] Ponovna gradnja i pokretanje Docker Compose spremnika..."
  docker compose up -d --build
  echo "[6/6] Status spremnika:"
  docker compose ps
  echo ""
  echo "Gotovo! Provjera logova: docker compose logs -f hc-promet-collector"
  exit 0
fi

echo "[5/6] Instalacija npm paketa i gradnja produkcijskog sučelja (npm run build)..."
npm install --no-audit --no-fund
npm run build

if [ "$INSTALL_SERVICES" = "true" ] && command -v systemctl >/dev/null 2>&1; then
  echo "      Instalacija/ažuriranje systemd servisa..."
  cp "$TARGET_DIR/deploy/hc-promet-collector.service" /etc/systemd/system/hc-promet-collector.service
  cp "$TARGET_DIR/deploy/hc-promet.service" /etc/systemd/system/hc-promet.service
  systemctl daemon-reload
  systemctl enable hc-promet-collector.service hc-promet.service
  SYSTEMD_PRESENT="true"
fi

if [ "$(id -u)" -eq 0 ] && id -u www-data >/dev/null 2>&1 && [ "$SYSTEMD_PRESENT" = "true" ]; then
  chown -R www-data:www-data "$TARGET_DIR"
  if [ -f "$TARGET_DIR/.env" ]; then
    chmod 600 "$TARGET_DIR/.env"
  fi
fi

if [ "$SYSTEMD_PRESENT" = "true" ]; then
  echo "[6/6] Pokretanje systemd servisa..."
  systemctl start hc-promet-collector.service
  systemctl start hc-promet.service
  sleep 2
  COLLECTOR_STATE="$(systemctl is-active hc-promet-collector.service || true)"
  WEB_STATE="$(systemctl is-active hc-promet.service || true)"
  echo "      hc-promet-collector: $COLLECTOR_STATE"
  echo "      hc-promet (web):     $WEB_STATE"
  echo ""
  echo "Ažuriranje završeno! Korisne naredbe za provjeru:"
  echo "  sudo journalctl -u hc-promet-collector -n 30 --no-pager"
  echo "  sudo journalctl -u hc-promet -n 30 --no-pager"
else
  echo "[6/6] Build završen."
  echo ""
  echo "Ažuriranje završeno! Pokrenite sustav s: $TARGET_DIR/start.sh"
fi
