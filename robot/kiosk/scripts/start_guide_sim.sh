#!/usr/bin/env bash
# =========================================================================
# start_guide_sim.sh — 병원 안내 '시뮬 주행 모드' (2026-12-08)
#
#   start_guide.sh(실제 주행)와 같은 병원 키오스크 프로그램(환자 화면·음성·의료진·물품 배송)을 띄우되,
#   **자율 주행만 시뮬레이터(가상 로봇)로 바꾼다.**
#     · 실제 로봇: 브링업(모터·라이다·IMU)·조이스틱 수동 조작·전조등/후미등은 부팅 서비스가 그대로 → 조이스틱으로만 움직임
#                  (실제 내비게이션·복귀 감시기를 띄우지 않으므로 실제 로봇이 스스로 움직이는 일은 없음)
#     · 자율 주행: 가상 로봇 + 실제와 같은 Nav2 설정·지도·복귀 감시기(sim/run_sim_stack.sh, ROS 도메인 77·보드 안 전용)
#                  → 길 안내·물품 배송 지시는 가상 로봇이 수행, 화면(이동 화면·배송 지도·진행률)은 실제처럼 진행
#     · 데이터: 환자·대기명단·직원 명부·로그인은 실제와 같이 씀(data/).
#               배송 기록만 시뮬 폴더 — 실제 모드로 돌아갔을 때 밀린 시뮬 배송이 실제 로봇을 움직이지 않게
#     · 배송함 전자석: 시뮬 배송 단계를 따라 실제 전자석이 잠금·해제(물품 싣기·수령 확인 때만 해제).
#                      안 건드리려면 SIM_REAL_LOCK=0
#
#   사용법:  ./scripts/start_guide_sim.sh [앱포트]   (기본 8000) · 종료 Ctrl+C
#            보통은 aml_app.sh 가 모드(./scripts/aml_app.sh mode)에 따라 이것 또는 start_guide_norviz.sh 를 부른다.
#   기록:    시뮬 폴더 /mnt/ssd/experiments/sim/kiosk (SIM_DIR 로 바꿈) — stack.log·navigation.log·return_home.log 등
#   가상 로봇 보기(선택): RViz 는 띄우지 않음(CPU 절약). 배송 화면의 '로봇 위치' 지도나 환자 화면 이동 화면으로 확인.
# =========================================================================
set -uo pipefail

PORT="${1:-8000}"
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(dirname "$HERE")"
OUT="${SIM_DIR:-/mnt/ssd/experiments/sim/kiosk}"
DOMAIN="${SIM_DOMAIN:-77}"
REAL_LOCK="${SIM_REAL_LOCK:-1}"
REAL_BUS="/mnt/ssd/cart_ros2/src/llm_package/bus"
REAL_LOCK_FILE="$REAL_BUS/lock_cmd.json"          # 실제 조명 노드(lights_node)가 읽는 전자석 지시
BUS="$OUT/bus"
TTS_FLUSH_URL="http://127.0.0.1:${TTS_PORT:-5002}/flush"
STACK=""
_CLEANED=0

hdr() {
  echo
  echo "════════════════════════════════════════════════════════"
  echo " $1"
  echo "════════════════════════════════════════════════════════"
}

# 이전 실행의 밀린 요청 정리(start_guide.sh 와 같음, 시뮬 버스 기준) — 가상 로봇이 갑자기 출발하거나 갑자기 말하는 것 방지
clear_pending() {
  local n=0 f ts
  ts="$(date +%Y%m%d_%H%M%S)"
  if compgen -G "$BUS/nav_request/*.json" > /dev/null; then
    mkdir -p "$BUS/nav_request_discarded"
    for f in "$BUS"/nav_request/*.json; do
      mv -f "$f" "$BUS/nav_request_discarded/${ts}_$(basename "$f")" && n=$((n+1))
    done
  fi
  echo "  · 주행 미처리 요청 정리: ${n}건"
  rm -f "$BUS/delivery_go.json"
  curl -s -m 3 -X POST "$TTS_FLUSH_URL" 2>/dev/null | grep -q '"flushed"' && echo "  · TTS 대기 문장 비움"
  pkill -f "[b]in/stt --device" 2>/dev/null && echo "  · STT 녹음 프로세스 종료"
  mkdir -p "$BUS"
  printf '{"state": "idle", "place": "", "updated_at": %s}\n' "$(date +%s.%N)" \
    > "$BUS/kiosk_status.json.tmp" && mv -f "$BUS/kiosk_status.json.tmp" "$BUS/kiosk_status.json"
  return 0
}

lock_now() {   # 실제 전자석 바로 잠금(안 써도 10초 뒤 잠기지만)
  [ "$REAL_LOCK" = 1 ] || return 0
  python3 - "$REAL_LOCK_FILE" "$1" <<'PYEOF'
import json, os, sys, time
p, why = sys.argv[1], sys.argv[2]
with open(p + ".tmp", "w", encoding="utf-8") as f:
    json.dump({"unlock": False, "reason": why, "job": None, "ts": time.time()}, f, ensure_ascii=False)
os.replace(p + ".tmp", p)
PYEOF
}

cleanup() {
  [ "$_CLEANED" = 1 ] && return
  _CLEANED=1
  trap - EXIT INT TERM
  echo
  echo "── 종료: 이 스크립트가 띄운 것 정리 ──"
  if [ -n "$STACK" ] && kill -0 "$STACK" 2>/dev/null; then
    echo "  · 가상 로봇·시뮬 주행 종료 중..."
    # 배경(&)으로 띄운 스택은 Ctrl+C(SIGINT)를 '무시'로 물려받음 → TERM 으로 정리 신호
    kill -TERM "$STACK" 2>/dev/null
    for _ in $(seq 1 20); do kill -0 "$STACK" 2>/dev/null || break; sleep 0.5; done
  fi
  clear_pending
  lock_now "시뮬 주행 모드 종료" && [ "$REAL_LOCK" = 1 ] && echo "  · 실제 전자석: 잠금으로 돌려놓음"
  echo "  · 브링업·조이스틱·조명은 유지(부팅 서비스). STT/TTS 서버도 유지(다음 실행 가속)."
  echo "  완료."
}
trap cleanup EXIT
trap 'cleanup; exit 130' INT TERM          # 준비 도중 Ctrl+C 여도 정리 후 끝냄(다음 단계로 넘어가지 않게)

# ── [0] 확인 ─────────────────────────────────────────────────────────────
hdr "[0/3] 확인 · 이전 실행의 밀린 요청 정리"
if curl -s -m 1 -o /dev/null "http://127.0.0.1:$PORT/"; then
  echo "  ✗ $PORT 번에 이미 서버가 있습니다(실제 안내·배송 시뮬 등). 먼저 끄고 다시 실행하세요." >&2
  exit 1
fi
if python3 - "$DOMAIN" <<'EOF'
import sys
from pathlib import Path
want = f"ROS_DOMAIN_ID={sys.argv[1]}".encode()
for p in Path("/proc").iterdir():
    if p.name.isdigit():
        try:
            if want in (p / "environ").read_bytes().split(b"\0") and b"python3" in (p / "cmdline").read_bytes()[:200]:
                sys.exit(0)
        except OSError:
            pass
sys.exit(1)
EOF
then
  echo "  ✗ 다른 시뮬레이션(도메인 $DOMAIN)이 이미 돌고 있습니다(예: tmux sim 의 배송 시뮬). 먼저 끄고 다시 실행하세요." >&2
  exit 1
fi
if pgrep -f "[n]av2_amcl/amcl" >/dev/null; then      # (위에서 다른 시뮬이 없음을 확인했으니 이건 실제 내비게이션)
  echo "  ⚠ 실제 내비게이션이 떠 있습니다 — 이 모드에선 쓰지 않습니다. 실제 로봇이 스스로 움직일 수 있으니 끄는 것을 권장"
  echo "    (실제 안내를 aml_app.sh stop 으로 끄면 같이 꺼짐)"
fi
mkdir -p "$OUT"
clear_pending

# ── [1] 가상 로봇 + 시뮬 주행 ───────────────────────────────────────────
hdr "[1/3] 가상 로봇 + 시뮬 주행(Nav2·복귀 감시) — 도메인 $DOMAIN · 기록 $OUT"
SIM_DOMAIN="$DOMAIN" "$ROOT/sim/run_sim_stack.sh" "$OUT" > "$OUT/stack.log" 2>&1 &
STACK=$!
echo -n "  · 준비 대기(보통 30초)"
for _ in $(seq 1 150); do
  grep -q "준비됨" "$OUT/stack.log" 2>/dev/null && break
  kill -0 "$STACK" 2>/dev/null || break
  echo -n "."; sleep 1
done
echo
if ! grep -q "준비됨" "$OUT/stack.log" 2>/dev/null; then
  echo "  ✗ 시뮬 주행이 준비되지 않았습니다. 기록: $OUT/stack.log · $OUT/navigation.log" >&2
  tail -5 "$OUT/stack.log" >&2
  exit 1
fi
if grep -q "초기 위치 지정 완료" "$OUT/stack.log"; then
  echo "  · 가상 로봇: 원무과(초기 위치)에서 시작 (OK)"
else
  echo "  ⚠ 가상 로봇 초기 위치 지정 실패 — 길 안내가 안 될 수 있음($OUT/set_initial_pose.log)"
fi

# ── [2] 앱 환경 + STT/TTS/앱 서버 (start_guide.sh 와 같음) ───────────────
hdr "[2/3] 앱 환경(LLM·PIN) — 시뮬 주행 연결"
export LLM_MATCH_ENABLE=1
echo "  · LLM: 보드 안 Gemma 4 E4B(무료) — 문진·트리아지·장소매칭. 유료 OpenAI 는 쓰지 않음(2026-12-23, 아래 [2.7/4] 에서 켬)"
if [ -z "${ADMIN_PIN:-}" ]; then
  if [ -f "$ROOT/.admin_pin" ]; then export ADMIN_PIN="$(tr -d '[:space:]' < "$ROOT/.admin_pin")"; else export ADMIN_PIN="0000"; fi
fi
echo "  · 관리자 PIN 설정됨(?nurse=1 · ?doctor=1)"
export TTS_ONLY_FILE="$ROOT/tts_enabled.txt"
# 주행 지시·로봇 상태 = 시뮬 버스 · 배송 기록 = 시뮬 폴더 · 직원 명부·로그인 = 실제와 같이
export NAV_BUS_DIR="$BUS"
export DELIVERY_DB="$OUT/deliveries.json"
export DELIVERY_STAFF="$ROOT/data/staff.json"
export DELIVERY_SESSIONS="$ROOT/data/staff_sessions.json"
if [ "$REAL_LOCK" = 1 ]; then
  export DELIVERY_LOCK_FILE="$REAL_LOCK_FILE"
  echo "  · 배송함 전자석: 실제 전자석이 시뮬 배송 단계를 따라 잠금·해제"
else
  unset DELIVERY_LOCK_FILE
  echo "  · 배송함 전자석: 건드리지 않음(SIM_REAL_LOCK=0 — 늘 잠금)"
fi
echo "  · 주행: 가상 로봇(시뮬) · 실제 로봇은 조이스틱으로만"

hdr "[3/3] STT → TTS → 앱 서버"
# exec 하지 않는다 — trap(정리)이 동작해야 하므로 포그라운드 자식으로 실행.
"$HERE/run_app.sh" "$PORT"
