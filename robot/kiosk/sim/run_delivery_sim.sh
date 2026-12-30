#!/usr/bin/env bash
# =========================================================================
# run_delivery_sim.sh — 물품 배송 시뮬레이션을 한 번에 띄운다(실제 로봇은 안 움직임)
#   가짜 로봇·실제 주행 코드(run_sim_stack.sh) + 시험용 서버(같은 폴더) + RViz(보드 화면)
#
#   사용법:  ./sim/run_delivery_sim.sh                 폴더 /mnt/ssd/experiments/sim/delivery · 서버 8000번 · RViz 켬
#            ./sim/run_delivery_sim.sh <폴더>          다른 폴더(기록·직원 명부가 폴더마다 따로)
#            NO_RVIZ=1 ./sim/run_delivery_sim.sh       RViz 없이
#            PORT=8099 ./sim/run_delivery_sim.sh       다른 포트
#            REAL_LOCK=1 ./sim/run_delivery_sim.sh     ★ 실제 전자석(핀 22·13)이 시뮬 배송 단계를 따라 잠금·해제 (로봇은 안 움직임)
#                                                      실제 안내 서버를 먼저 꺼야 함(aml_app.sh stop) — 둘이 같은 지시 파일을 쓰면 섞임
#              (기본 REAL_LOCK=0: 시험용 조명 노드(--dry-run)가 시뮬 안에서 잠금 판단만 — 핀 안 건드림)
#   화면:    http://localhost:8000/delivery.html  (예시 번호: 외과 간호사 1202 · 내과 간호사 1102 · 원무과 1000)
#   끝내기:  Ctrl+C 한 번 → 서버·RViz·가짜 로봇 모두 정리
#   ※ 한 폴더를 서버와 주행 스택이 같이 써야 한다(예전에 둘을 따로 띄우다 폴더가 달라 로봇이 안 움직인 적 있음 → 이 파일로 묶음)
# =========================================================================
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(dirname "$HERE")"
OUT="${1:-/mnt/ssd/experiments/sim/delivery}"
PORT="${PORT:-8000}"
DOMAIN="${SIM_DOMAIN:-77}"
PY_SERVER="/mnt/ssd/cart_ros2/src/stt_package/stt/.venv/bin/python3"
REAL_LOCK="${REAL_LOCK:-0}"
REAL_LOCK_FILE="/mnt/ssd/cart_ros2/src/llm_package/bus/lock_cmd.json"   # 실제 조명 노드(lights_node)가 읽는 지시 파일
DDS_URI="file://$ROOT/config/cyclonedds_local.xml"

if curl -s -m 1 -o /dev/null "http://127.0.0.1:$PORT/"; then
  echo "⚠ $PORT 번 포트를 이미 쓰는 서버가 있습니다(실제 안내 서버일 수 있음). 먼저 끄고 다시 실행하세요." >&2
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
  echo "⚠ 시뮬레이션(도메인 $DOMAIN)이 이미 돌고 있습니다. 먼저 켜 둔 터미널에서 Ctrl+C 로 끄고 다시 실행하세요." >&2
  exit 1
fi

if [ "$REAL_LOCK" = 1 ] && [ -f "$REAL_LOCK_FILE" ] && \
   [ $(( $(date +%s) - $(stat -c %Y "$REAL_LOCK_FILE") )) -lt 6 ]; then
  echo "⚠ 실제 안내 서버가 전자석 지시를 쓰고 있습니다. 먼저 ./scripts/aml_app.sh stop 으로 끄고 다시 실행하세요." >&2
  exit 1
fi

mkdir -p "$OUT"
STACK=""; RVIZ=""; LIGHTS=""
cleanup() {
  trap - EXIT INT TERM
  echo; echo "정리 중…"
  [ -n "$RVIZ" ] && kill "$RVIZ" 2>/dev/null
  [ -n "$LIGHTS" ] && kill -INT "$LIGHTS" 2>/dev/null
  # 배경(&)으로 띄운 스택은 Ctrl+C(SIGINT)를 '무시'로 물려받음 → TERM 으로 정리 신호(12-08 수정)
  [ -n "$STACK" ] && kill -TERM "$STACK" 2>/dev/null && wait "$STACK" 2>/dev/null
  if [ "$REAL_LOCK" = 1 ]; then        # 실제 전자석 바로 잠금(안 써도 10초 뒤 잠기지만)
    sleep 0.5
    python3 - "$REAL_LOCK_FILE" <<'PYEOF'
import json, os, sys, time
p = sys.argv[1]
with open(p + ".tmp", "w", encoding="utf-8") as f:
    json.dump({"unlock": False, "reason": "시뮬레이션 끝", "job": None, "ts": time.time()}, f, ensure_ascii=False)
os.replace(p + ".tmp", p)
PYEOF
    echo "실제 전자석: 잠금으로 돌려놓음"
  fi
  echo "끝."
}
trap cleanup EXIT INT TERM

SIM_DOMAIN="$DOMAIN" "$HERE/run_sim_stack.sh" "$OUT" > "$OUT/stack.log" 2>&1 &
STACK=$!
echo "가짜 로봇·주행 준비 중… (30초쯤, 폴더 $OUT)"
for _ in $(seq 1 120); do
  grep -q "준비됨" "$OUT/stack.log" 2>/dev/null && break
  kill -0 "$STACK" 2>/dev/null || break
  sleep 1
done
if ! grep -q "준비됨" "$OUT/stack.log" 2>/dev/null; then
  echo "⚠ 주행 스택이 준비되지 않았습니다. 기록: $OUT/stack.log" >&2
  exit 1
fi
grep -q "초기 위치 지정 완료" "$OUT/stack.log" || echo "⚠ 초기 위치 지정 실패 — $OUT/set_initial_pose.log 확인" >&2

if [ "$REAL_LOCK" != 1 ]; then          # 시험용 조명 노드: 시뮬 안에서 잠금 판단만(핀 안 건드림) → 배송 화면에 문 상태 표시
  (
    set +u
    source /opt/ros/galactic/setup.bash
    export ROS_DOMAIN_ID="$DOMAIN" ROS_LOCALHOST_ONLY=1 ROS_LOG_DIR="$OUT/roslog" CYCLONEDDS_URI="$DDS_URI"
    exec python3 -u "$ROOT/scripts/lights_node.py" --dry-run --lock-cmd "$OUT/bus/lock_cmd.json"
  ) > "$OUT/lights_sim.log" 2>&1 &
  LIGHTS=$!
fi

if [ -z "${NO_RVIZ:-}" ]; then
  (
    set +u
    source /opt/ros/galactic/setup.bash
    export ROS_DOMAIN_ID="$DOMAIN" ROS_LOCALHOST_ONLY=1 ROS_LOG_DIR="$OUT/roslog" CYCLONEDDS_URI="$DDS_URI"
    export DISPLAY="${SIM_DISPLAY:-:1}" XAUTHORITY="${XAUTHORITY:-/run/user/$(id -u)/gdm/Xauthority}"
    exec rviz2 -d "$HERE/sim_view.rviz"
  ) > "$OUT/rviz.log" 2>&1 &
  RVIZ=$!
  echo "RViz: 보드 화면에 뜹니다(파란 상자 = 가짜 로봇, 노란 화살표 = 앞쪽)"
fi

echo "======================================================================"
echo " 배송 화면: http://localhost:$PORT/delivery.html"
echo " 예시 번호: 외과 간호사 1202 · 내과 간호사 1102 · 원무과 1000"
if [ "$REAL_LOCK" = 1 ]; then
  echo " 전자석: ★ 실제 전자석이 시뮬 배송을 따라 잠금·해제 (실제 상태: ./scripts/lights.sh status)"
else
  echo " 전자석: 시험용(핀 안 건드림) · 기록 $OUT/lights_sim.log  — 실제 전자석까지: REAL_LOCK=1"
fi
echo " 끝내기: Ctrl+C"
echo "======================================================================"
DELIVERY_LOCK_FILE="$([ "$REAL_LOCK" = 1 ] && echo "$REAL_LOCK_FILE")" \
NAV_BUS_DIR="$OUT/bus" DELIVERY_DB="$OUT/deliveries.json" VAD_THRESHOLD=500 STT_VAD=energy \
  "$PY_SERVER" "$ROOT/scripts/kiosk_server.py" "$PORT" 2>&1 | grep --line-buffered -E "배송|전자석|물품 배송 화면|Traceback|Error"
