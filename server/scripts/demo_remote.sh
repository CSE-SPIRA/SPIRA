#!/usr/bin/env bash
# The laptop side of the demo against a deployed server (CSE-SPIRA/SPIRA_deploy, aws/README.md): MQTT, Simulator, hub and demo shell,
# with the same run lines as server/scripts/demo_live.sh but no local server. Ctrl+C stops all of them.
#
#   server/scripts/demo_remote.sh            from the repository root
#   server/scripts/demo_remote.sh --fresh    also forget the Simulator's device states and the hub's plans
#
# server/out/remote.env (mode 600, never committed): the server's out/demo.env (SPIRA_HOUSEHOLD_ID, SPIRA_HUB_KEY,
# SPIRA_APP_TOKEN) plus SPIRA_SERVER_URL. TV pictures and Spotify are on when simulator/.env (or SIM_MEDIA_ENV) names
# SPIRA_TV_IMAGE_MODEL / SPOTIFY_CLIENT_ID and GOOGLE_APPLICATION_CREDENTIALS is set (simulator/README.md).
# PYTHON (python3.12) makes the peers venv. Ports: SIM_PORT (8730), HUB_PORT (8088), SHELL_PORT (8733), MQTT_PORT (1883).

set -euo pipefail
export PYTHONUNBUFFERED=1          # log lines show up as they happen

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
OUT="$ROOT/server/out"
SERVER_VENV="${SERVER_VENV:-$ROOT/server/.venv}"
PEERS_VENV="${PEERS_VENV:-$ROOT/simulator/.venv}"
SIM_PORT="${SIM_PORT:-8730}"
HUB_PORT="${HUB_PORT:-8088}"
SHELL_PORT="${SHELL_PORT:-8733}"
MQTT_PORT="${MQTT_PORT:-1883}"
TMP="${DEMO_TMP:-/private/tmp}"
[ -d "$TMP" ] || TMP=/tmp
ENV_FILE="${DEMO_REMOTE_ENV:-$OUT/remote.env}"
MEDIA_ENV="${SIM_MEDIA_ENV:-$ROOT/simulator/.env}"
FRESH=0; [ "${1:-}" = "--fresh" ] && FRESH=1

say() { printf '\033[1m[remote]\033[0m %s\n' "$*"; }
die() { say "$*"; exit 1; }

[ -f "$ENV_FILE" ] || die "$ENV_FILE 이 없어요: 서버의 out/demo.env 에 SPIRA_SERVER_URL 을 더해 만들어 주세요"
# shellcheck disable=SC1090
source "$ENV_FILE"
SERVER="${SPIRA_SERVER_URL:?SPIRA_SERVER_URL}"
curl -fsS -m 10 "$SERVER/health" >/dev/null || die "서버 /health 가 200이 아니에요: $SERVER"

MOSQUITTO="$(command -v mosquitto || true)"
for p in /opt/homebrew/sbin/mosquitto /usr/local/sbin/mosquitto /usr/sbin/mosquitto; do
  [ -n "$MOSQUITTO" ] || { [ -x "$p" ] && MOSQUITTO="$p"; }
done
[ -n "$MOSQUITTO" ] || die "mosquitto 가 없어요: brew install mosquitto"

busy() { (echo >"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
for port in "$SIM_PORT" "$HUB_PORT" "$SHELL_PORT"; do
  busy "$port" && die "포트 $port 를 이미 쓰고 있어요. 로컬 데모 스택을 먼저 꺼 주세요"
done

if [ ! -x "$PEERS_VENV/bin/python" ]; then
  say "처음 한 번: 시뮬레이터·허브·demo-shell 가상환경 (몇 분)"
  "${PYTHON:-python3.12}" -m venv "$PEERS_VENV"
fi
"$PEERS_VENV/bin/pip" install -q -e contracts/generated/python -e 'simulator[dev,wallpaper]' \
  -r demo-shell/design/requirements.txt -r hub/requirements.txt -r demo-shell/requirements.txt
mkdir -p "$OUT"
[ -f "$OUT/operator.token" ] || { umask 077; openssl rand -hex 16 > "$OUT/operator.token"; }
OPERATOR_TOKEN="$(cat "$OUT/operator.token")"

SIM_DB="$TMP/spira-remote-$SPIRA_HOUSEHOLD_ID.db"
HUB_DB="$TMP/spira-remote-hub-$SPIRA_HOUSEHOLD_ID.sqlite3"
if [ "$FRESH" = 1 ]; then
  say "집 상태를 처음으로: 시뮬레이터·허브 저장 파일을 지워요"
  rm -f "$SIM_DB" "$SIM_DB"-* "$HUB_DB" "$HUB_DB"-* "$HUB_DB.lock"
fi

# The server seeded dev/home.demo.yaml (DEMO_HOME); the hub and Simulator must name the same devices.
(cd server && "$SERVER_VENV/bin/python" scripts/demo_peers.py --home dev/home.demo.yaml --household "$SPIRA_HOUSEHOLD_ID")

LOGS="$OUT/live"; mkdir -p "$LOGS"
trap 'trap - INT TERM EXIT; say "모두 끄는 중"; kill 0 2>/dev/null; wait 2>/dev/null' INT TERM EXIT
run() { ("$2" 2>&1 | while IFS= read -r line; do printf '[%s] %s\n' "$1" "$line"; done | tee "$LOGS/$1.log") & }

mqtt() { exec "$MOSQUITTO" -p "$MQTT_PORT"; }
sim() {
  # shellcheck disable=SC1090
  [ -f "$MEDIA_ENV" ] && { set -a; source "$MEDIA_ENV"; set +a; }
  cd simulator && WORLD_PROFILE="$OUT/peers/profile.json" WORLD_DB="$SIM_DB" WORLD_OPERATOR=1 \
    WORLD_OPERATOR_TOKEN="$OPERATOR_TOKEN" MQTT_PORT="$MQTT_PORT" \
    WORLD_PLANS_URL="$SERVER/v1/hub/plans?household=$SPIRA_HOUSEHOLD_ID" WORLD_PLANS_TOKEN="$SPIRA_HUB_KEY" \
    WORLD_HUB_STATE_URL="http://127.0.0.1:$HUB_PORT/state" \
    exec "$PEERS_VENV/bin/uvicorn" spira_simulator.api:app --host 127.0.0.1 --port "$SIM_PORT"
}
hub() {
  SPIRA_SERVER_URL="$SERVER" SPIRA_HOUSEHOLD="$SPIRA_HOUSEHOLD_ID" SPIRA_HUB_KEY="$SPIRA_HUB_KEY" \
    SPIRA_DEMO_CLOCK_URL="$SERVER/v1/demo/clock" SPIRA_MQTT_PORT="$MQTT_PORT" PYTHONPATH=contracts/generated/python \
    exec "$PEERS_VENV/bin/python" -m hub.spira_hub --installation "$OUT/peers/installation.json" --db "$HUB_DB" \
    --port "$HUB_PORT"
}
shell() {
  DEMO_SERVER_URL="$SERVER" DEMO_APP_TOKEN="$SPIRA_APP_TOKEN" DEMO_HOUSEHOLD="$SPIRA_HOUSEHOLD_ID" \
    DEMO_HUB_URL="http://127.0.0.1:$HUB_PORT" DEMO_SIMULATOR_URL="http://127.0.0.1:$SIM_PORT" \
    DEMO_OPERATOR_TOKEN="$OPERATOR_TOKEN" DEMO_NUMBERS_PATH="$ROOT/server/config/numbers.yaml" DEMO_APP_LAN=0 \
    exec "$PEERS_VENV/bin/uvicorn" demo:app --app-dir demo-shell --host 127.0.0.1 --port "$SHELL_PORT"
}

if busy "$MQTT_PORT"; then say "MQTT 는 이미 켜져 있어요"; else run mqtt mqtt; fi
run sim sim
run hub hub
run shell shell
for _ in $(seq 1 30); do busy "$SHELL_PORT" && break; sleep 1; done
say "준비됐어요: 서버 $SERVER · demo shell http://127.0.0.1:$SHELL_PORT/demo · Simulator http://127.0.0.1:$SIM_PORT (끄기: Ctrl+C, 로그: $LOGS)"
wait
