#!/usr/bin/env bash
# =========================================================================
# joystick.sh — 블루투스 조이스틱 자동 준비(joystick_auto.py) 상태·끄기·켜기
#   평소에는 부팅 때 브링업(agv-bringup 서비스)이 함께 켜 주므로 손댈 일 없음 — 조이스틱 PS 버튼만 누르면 됨.
#   ./scripts/joystick.sh status    켜져 있나 + 조이스틱 연결 + 최근 기록
#   ./scripts/joystick.sh stop      끄기(조이스틱 조작 안 됨)
#   ./scripts/joystick.sh start     다시 켜기(재부팅 없이)
#   ./scripts/joystick.sh restart   설정(config/joystick.conf) 바꾼 뒤 반영
#   ./scripts/joystick.sh log       기록 실시간 보기(Ctrl+C 로 빠져나옴)
#   부팅 때 켜지 않게: 프로젝트 폴더에 .no_joystick 파일(지우면 다음 부팅부터 다시 켬)
#   ※ 손으로 joyaml 을 실행하면 자동 쪽은 비켜 주고, joyaml 을 끄면 다시 이어받는다(겹치지 않음).
# =========================================================================
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOG="$ROOT/logs/joystick.log"
PAT='^[^ ]*python3?[^ ]* (-[^ ]+ )*[^ ]*joystick_auto\.py'   # python3 로 실행된 것만
MAC="$(grep -E '^MAC=' "$ROOT/config/joystick.conf" 2>/dev/null | cut -d= -f2)"

pids() { pgrep -f "$PAT"; }

do_stop() {
  local p; p="$(pids)"
  if [ -z "$p" ]; then echo "자동 조이스틱이 꺼져 있습니다."; return 0; fi
  kill -INT $p 2>/dev/null
  for _ in $(seq 1 40); do [ -z "$(pids)" ] && break; sleep 0.2; done
  if [ -n "$(pids)" ]; then kill $(pids) 2>/dev/null; sleep 1; fi
  [ -z "$(pids)" ] && echo "자동 조이스틱 끔." || { echo "⚠ 끄지 못함: pid $(pids)"; return 1; }
}

do_start() {
  if [ -n "$(pids)" ]; then echo "이미 켜져 있습니다 (pid $(pids | tr '\n' ' '))."; return 0; fi
  mkdir -p "$ROOT/logs"
  # shellcheck disable=SC1091
  source "$ROOT/scripts/ros_env.sh"
  setsid nohup python3 -u "$ROOT/scripts/joystick_auto.py" >>"$LOG" 2>&1 < /dev/null &
  sleep 4
  if [ -n "$(pids)" ]; then echo "자동 조이스틱 켬 (pid $(pids | tr '\n' ' '))."; grep -a "^\[joystick" "$LOG" | tail -n 4
  else echo "⚠ 켜지 못함 — 기록:"; tail -n 15 "$LOG"; return 1; fi
}

case "${1:-status}" in
  status)
    if [ -n "$(pids)" ]; then echo "자동 조이스틱: 켜져 있음 (pid $(pids | tr '\n' ' '))"; else echo "자동 조이스틱: 꺼져 있음"; fi
    [ -f "$ROOT/.no_joystick" ] && echo "  (.no_joystick 있음 → 부팅 때 자동으로 켜지 않음)"
    if [ -n "$MAC" ]; then
      bluetoothctl info "$MAC" 2>/dev/null | grep -q "Connected: yes" && echo "조이스틱: 블루투스 연결됨" || echo "조이스틱: 연결 안 됨 (PS 버튼을 누르면 연결)"
    fi
    pgrep -f "aml_joystick\.sh" >/dev/null && echo "※ 손으로 띄운 joyaml 이 돌고 있음 → 자동 쪽은 비켜 주는 중"
    echo "--- 최근 기록 ($LOG)"
    grep -a "^\[joystick" "$LOG" 2>/dev/null | tail -n 8 || echo "(기록 없음)"
    ;;
  stop)    do_stop ;;
  start)   do_start ;;
  restart) do_stop && do_start ;;
  log)     tail -n 20 -f "$LOG" ;;
  *) echo "사용법: $0 {status|stop|start|restart|log}" >&2; exit 2 ;;
esac
