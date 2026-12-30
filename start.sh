#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

MODE="production"
REBUILD="false"

for arg in "$@"; do
  case "$arg" in
    --dev|-d)
      MODE="dev"
      ;;
    --rebuild|-r)
      REBUILD="true"
      ;;
    --collector|-c)
      MODE="collector"
      ;;
    --help|-h)
      echo "Upotreba: ./start.sh [--rebuild | --dev | --collector]"
      echo "  --rebuild, -r    Ponovno izgradi produkcijsko sucelje (npm run build)"
      echo "  --dev, -d        Pokreni u razvojnom nacinu (npm run dev)"
      echo "  --collector, -c  Pokreni samo proces prikupljanja i ETL obrade"
      exit 0
      ;;
    *)
      echo "[UPOZORENJE] Nepoznata opcija: $arg"
      ;;
  esac
done

echo "=================================================="
echo "  HC Promet - Lokalno i interno pokretanje"
echo "=================================================="

if ! command -v node >/dev/null 2>&1; then
  echo "[GRESKA] Node.js nije instaliran. Preporucena verzija je Node.js 22 LTS."
  exit 1
fi

if ! command -v npm >/dev/null 2>&1; then
  echo "[GRESKA] npm nije instaliran."
  exit 1
fi

echo "[OK] Node.js $(node -v)"

# Priprema .env datoteke ako ne postoji
if [ ! -f ".env" ]; then
  if [ -f ".env.example" ]; then
    cp .env.example .env
    echo ""
    echo "[INFO] Kreirana je .env datoteka iz predloska .env.example."
    echo "       Upisite PROMET_INFO_USERNAME i PROMET_INFO_PASSWORD u .env"
    echo "       za automatsko 5-minutno preuzimanje s b2b.promet-info.hr."
    echo ""
  fi
fi

# Ucitavanje porta iz .env ako postoji
PORT_VAL="3000"
if [ -f ".env" ]; then
  RAW_PORT="$(grep -E '^[[:space:]]*PORT=' .env | tail -n 1 | cut -d '=' -f2- | tr -d '"\r\n ' || true)"
  if [[ "$RAW_PORT" =~ ^[0-9]+$ ]]; then
    PORT_VAL="$RAW_PORT"
  fi
fi

# Instalacija ovisnosti ako nedostaju
if [ ! -d "node_modules" ]; then
  echo "[INFO] Instaliranje npm ovisnosti (prvo pokretanje)..."
  npm install
fi

RUNNER_CMD="node"
if [ -x "./node_modules/.bin/tsx" ]; then
  RUNNER_CMD="./node_modules/.bin/tsx"
fi

if [ "$MODE" = "collector" ]; then
  export NODE_ENV="production"
  echo "[NACIN] Samo proces prikupljanja i ETL obrade (collector-worker.ts)"
  exec "$RUNNER_CMD" collector-worker.ts
fi

# Produkcijski build (osim u --dev nacinu)
if [ "$MODE" = "production" ]; then
  if [ "$REBUILD" = "true" ] || [ ! -f "dist/index.html" ]; then
    echo "[INFO] Gradnja produkcijskog sucelja (npm run build)..."
    npm run build
  else
    echo "[OK] Pronaden postojeci produkcijski build (dist/)."
    echo "     Za ponovnu gradnju pokrenite: ./start.sh --rebuild"
  fi
fi

# Odredivanje lokalne LAN IP adrese (informativno)
LAN_IP=""
if command -v hostname >/dev/null 2>&1; then
  LAN_IP="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
fi
if [ -z "$LAN_IP" ] && command -v ipconfig >/dev/null 2>&1; then
  LAN_IP="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || true)"
fi

echo ""
echo "Pokretanje HC Promet sustava (2 odvojena procesa)..."
echo "  1) Collector / ETL proces (5 min, 15m/1h/24h podbaze, V85)"
echo "  2) Web sucelje:"
echo "     Lokalno:  http://localhost:${PORT_VAL}"
if [ -n "$LAN_IP" ]; then
  echo "     Mreza:    http://${LAN_IP}:${PORT_VAL}"
fi
echo "  Baza:     ${SCRIPT_DIR}/data/hc_traffic.db"
echo "  Prekid:   Ctrl + C"
echo ""

if [ "$MODE" = "dev" ]; then
  export NODE_ENV="development"
  echo "[NACIN] Razvojni nacin (npm run dev)"
  exec npm run dev
else
  export NODE_ENV="production"
  export EXTERNAL_WORKER="true"
  echo "[NACIN] Produkcijski nacin (odvojeni Collector/ETL + Web vizualizacija)"

  "$RUNNER_CMD" collector-worker.ts &
  WORKER_PID=$!
  echo "[OK] Pokrenut Collector/ETL proces (PID ${WORKER_PID})"

  cleanup() {
    if kill -0 "$WORKER_PID" 2>/dev/null; then
      echo ""
      echo "[INFO] Zaustavljanje Collector/ETL procesa (PID ${WORKER_PID})..."
      kill -TERM "$WORKER_PID" 2>/dev/null || true
      wait "$WORKER_PID" 2>/dev/null || true
    fi
  }
  trap cleanup EXIT INT TERM

  "$RUNNER_CMD" server.ts
fi
