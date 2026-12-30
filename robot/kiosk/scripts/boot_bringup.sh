#!/usr/bin/env bash
# =========================================================================
# boot_bringup.sh — 부팅 시 브링업 실행 (robot 로 실행: agv-bringup.service 의 ExecStart)
#   start_all.sh 는 이 브링업을 재사용하고 내비게이션부터 이어서 띄운다.
#   start_all.sh 를 Ctrl+C 로 꺼도 이 브링업은 계속 살아 있다(서비스 소유).
#   수동 제어:  sudo systemctl stop|start|restart agv-bringup
# =========================================================================
HERE="$(cd "$(dirname "$0")" && pwd)"
LOG="$HERE/../logs/bringup.log"
mkdir -p "$(dirname "$LOG")"
exec >>"$LOG" 2>&1
echo "[boot_bringup $(date '+%F %T')] 브링업 시작"
# shellcheck disable=SC1091
source "$HERE/ros_env.sh"
# 전조등·후미등 자동 제어(2026-12-05) — 같은 서비스 안에서 돌아 브링업과 함께 켜지고 꺼진다(정지 신호 받으면 둘 다 끔).
#   상태·끄기·켜기: ./scripts/lights.sh · 설정: config/relay.conf · 부팅 때 안 켜려면 프로젝트 폴더에 .no_lights
if [ ! -f "$HERE/../.no_lights" ] && [ -f "$HERE/lights_node.py" ]; then
  "$HERE/lights.sh" stop >/dev/null 2>&1      # 손으로 켜 둔 것이 남아 있으면 정리(핀 중복 방지)
  echo "[boot_bringup $(date '+%F %T')] 자동 조명 시작(기록 logs/lights.log)"
  python3 -u "$HERE/lights_node.py" >>"$HERE/../logs/lights.log" 2>&1 < /dev/null &
fi
# 블루투스 조이스틱 수동 조작 자동 준비(2026-12-08) — joyaml 과 같은 동작을 부팅 때부터. 조이스틱은 PS 버튼만 누르면 연결.
#   상태·끄기·켜기: ./scripts/joystick.sh · 설정: config/joystick.conf · 부팅 때 안 켜려면 프로젝트 폴더에 .no_joystick
if [ ! -f "$HERE/../.no_joystick" ] && [ -f "$HERE/joystick_auto.py" ]; then
  "$HERE/joystick.sh" stop >/dev/null 2>&1   # 손으로 켜 둔 것이 남아 있으면 정리(중복 방지)
  echo "[boot_bringup $(date '+%F %T')] 자동 조이스틱 시작(기록 logs/joystick.log)"
  python3 -u "$HERE/joystick_auto.py" >>"$HERE/../logs/joystick.log" 2>&1 < /dev/null &
fi
exec ros2 launch agv_body agv_bringup.launch.py
