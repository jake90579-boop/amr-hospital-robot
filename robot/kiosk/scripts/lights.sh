#!/usr/bin/env bash
# =========================================================================
# lights.sh — 전조등·후미등 자동 제어(lights_node.py) 상태·끄기·켜기
#   평소에는 부팅 때 브링업(agv-bringup 서비스)이 함께 켜 주므로 손댈 일 없음.
#   ./scripts/lights.sh status    켜져 있나 + 최근 기록
#   ./scripts/lights.sh stop      끄기(전조등·후미등 끔, 핀 놓음 — 릴레이 시험할 때)
#   ./scripts/lights.sh start     다시 켜기(재부팅 없이)
#   ./scripts/lights.sh restart   설정(config/relay.conf) 바꾼 뒤 반영
#   ./scripts/lights.sh log       기록 실시간 보기(Ctrl+C 로 빠져나옴)
#   부팅 때 켜지 않게: 프로젝트 폴더에 .no_lights 파일을 둠(지우면 다음 부팅부터 다시 켬)
# =========================================================================
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOG="$ROOT/logs/lights.log"
PAT='^[^ ]*python3?[^ ]* (-[^ ]+ )*[^ ]*lights_node\.py'   # python3 로 실행된 것만(다른 명령줄에 글자가 섞인 경우 제외)

pids() { pgrep -f "$PAT"; }

do_stop() {
  local p; p="$(pids)"
  if [ -z "$p" ]; then echo "자동 조명이 꺼져 있습니다."; return 0; fi
  kill -INT $p 2>/dev/null
  for _ in $(seq 1 25); do [ -z "$(pids)" ] && break; sleep 0.2; done
  if [ -n "$(pids)" ]; then kill $(pids) 2>/dev/null; sleep 0.5; fi
  [ -z "$(pids)" ] && echo "자동 조명 끔(전조등·후미등 꺼짐, 핀 놓음)." || { echo "⚠ 끄지 못함: pid $(pids)"; return 1; }
}

do_start() {
  if [ -n "$(pids)" ]; then echo "이미 켜져 있습니다 (pid $(pids | tr '\n' ' '))."; return 0; fi
  mkdir -p "$ROOT/logs"
  # shellcheck disable=SC1091
  source "$ROOT/scripts/ros_env.sh"
  setsid nohup python3 -u "$ROOT/scripts/lights_node.py" >>"$LOG" 2>&1 < /dev/null &
  sleep 3
  if [ -n "$(pids)" ]; then echo "자동 조명 켬 (pid $(pids | tr '\n' ' '))."; tail -n 3 "$LOG"
  else echo "⚠ 켜지 못함 — 기록:"; tail -n 15 "$LOG"; return 1; fi
}

case "${1:-status}" in
  status)
    if [ -n "$(pids)" ]; then echo "자동 조명: 켜져 있음 (pid $(pids | tr '\n' ' '))"; else echo "자동 조명: 꺼져 있음"; fi
    [ -f "$ROOT/.no_lights" ] && echo "  (.no_lights 있음 → 부팅 때 자동으로 켜지 않음)"
    echo "설정: $(grep -E '^[A-Z_]+=' "$ROOT/config/relay.conf" 2>/dev/null | tr '\n' ' ')"
    LCMD=$(grep -E '^LOCK_CMD_FILE=' "$ROOT/config/relay.conf" 2>/dev/null | cut -d= -f2-)
    LCMD=${LCMD:-/mnt/ssd/cart_ros2/src/llm_package/bus/lock_cmd.json}
    echo "전자석 지시(배송): $(cat "$LCMD" 2>/dev/null || echo 없음)"
    echo "전자석 실제 상태 : $(cat "$(dirname "$LCMD")/lock_state.json" 2>/dev/null || echo '없음 — 조명 노드가 꺼졌거나 잠금 기능 전 버전(재시작 필요)')"
    echo "--- 최근 기록 ($LOG)"
    tail -n 8 "$LOG" 2>/dev/null || echo "(기록 없음)"
    ;;
  stop)    do_stop ;;
  start)   do_start ;;
  restart) do_stop && do_start ;;
  log)     tail -n 20 -f "$LOG" ;;
  *) echo "사용법: $0 {status|stop|start|restart|log}" >&2; exit 2 ;;
esac
