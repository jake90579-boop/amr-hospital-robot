#!/usr/bin/env bash
# =========================================================================
# aml_app.sh — 병원 안내 로봇 메인 실행(안내 서버 + 환자 화면) 시작·종료
#
#   ★ 전원 ON 자동 시작(2026-12-04): 자동 로그인 → GNOME 자동 시작 항목 → ~/.local/bin/aml-boot → 'aml_app.sh boot'
#     (설치: ./scripts/install_autostart.sh · 자동 로그인: sudo ./scripts/enable_autologin.sh)
#     boot: 묻지 않고 진행 — 브링업 켜질 때까지 대기 → 마이크 비정상이면 화면 안내(90초) → 안내 서버 → 환자 화면.
#           로봇은 원무과(초기 위치)에 세워 둔 채 전원을 켠다고 가정. 기록 logs/aml_boot.log
#           한 번 건너뛰려면(개발 등): 프로젝트 폴더에 .no_autostart 파일을 두면 부팅 때 시작하지 않음.
#
#   사용법:  aml_app.sh start    확인(브링업·포트·마이크·초기 위치) → tmux 'guide' 에서 안내 서버(RViz 없음)
#                                → 준비되면 환자 화면(키오스크)을 전체 화면으로
#            aml_app.sh stop     안내 서버 정상 종료(Ctrl+C 와 같음) + 환자 화면 닫기 (브링업은 계속 켜 둠)
#            aml_app.sh status   실행 기록 창(tmux) 열기
#   아이콘으로 누르면 로봇 화면에 대화상자로, 터미널(SSH 등)에서 실행하면 터미널에서 묻고 진행 상황을 보여 준다.
#   묻지 않고 바로: aml_app.sh stop --yes
#            aml_app.sh boot     전원 ON 자동 시작용(위 설명)
#            aml_app.sh mode [sim|real]   주행 모드 보기·바꾸기(다음 start·전원 ON 부터 적용) — 아래 참고
#   (예전 로봇 화면 앱 아이콘: ./scripts/install_aml_apps.sh — 지금은 자동 시작으로 대신해 설치하지 않음)
#
#   ★ 주행 모드(2026-12-08) — 프로젝트 폴더의 .aml_mode 파일(없으면 real)
#     real : 실제 주행(기존 그대로) — start_guide_norviz.sh: 실제 내비게이션 + 복귀 감시 + 키오스크 프로그램
#            (기존 버전은 git 태그 aml-boot-real-20261208 로도 저장해 둠)
#     sim  : 시뮬 주행 — start_guide_sim.sh: 키오스크 프로그램은 같고 자율 주행만 가상 로봇.
#            실제 로봇은 조이스틱 수동 조작으로만 움직임(브링업·조이스틱·조명은 부팅 서비스 그대로)
# =========================================================================
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MODE_FILE="$ROOT/.aml_mode"
mode()     { local m=""; [ -f "$MODE_FILE" ] && m="$(tr -d '[:space:]' < "$MODE_FILE")"; [ "$m" = sim ] && echo sim || echo real; }
mode_ko()  { [ "$(mode)" = sim ] && echo "시뮬 주행 모드(조이스틱 수동 조작 + 자율 주행은 가상 로봇)" || echo "실제 주행 모드"; }
guide_sh() { [ "$(mode)" = sim ] && echo start_guide_sim.sh || echo start_guide_norviz.sh; }
# reSpeaker 상태: 0=정상 · 2=비정상(125µs, 녹음이 0.1초 만에 멈춤) · 1=없음.
#  카드 번호는 연결 순서로 바뀐다(12-09: 웹캠이 card0, reSpeaker 가 card1 → 예전 card0 검사는 늘 통과해 경고가 안 떴음)
#  → 장치 이름으로 찾는 respeaker_check.sh 로 판정.
mic_state() { "$ROOT/scripts/respeaker_check.sh" >/dev/null 2>&1; echo $?; }
SESSION="guide"
PORT=8000
URL="http://localhost:$PORT/"
KIOSK_URL="${URL}?vkb=1"                  # 환자 화면 창 주소: 터치 화면 한글 키보드 켬(src/js/vkeyboard.js)
KPROF="/mnt/ssd/aml_kiosk/profile"          # 환자 화면 전용 브라우저 프로필(SSD)
TITLE="AML 병원 안내 로봇"

# 환자 화면을 띄울 로봇 모니터(터미널·SSH 에서 실행해도 로봇 화면에 뜨게)
export DISPLAY="${DISPLAY:-:1}"
export XAUTHORITY="${XAUTHORITY:-/run/user/$(id -u)/gdm/Xauthority}"
YES=0; [ "${2:-}" = "--yes" ] && YES=1
tty_mode() { [ -t 0 ] && [ -t 1 ]; }       # 터미널에서 실행했나(아이콘으로 누르면 아님)
say()   { echo -e "[AML] $1"; }
info()  { if tty_mode; then say "$1"; else zenity --info --no-wrap --title="$TITLE" --text="$1" 2>/dev/null || notify-send "$TITLE" "$1"; fi; }
warn()  { if tty_mode; then say "⚠ $1"; else zenity --warning --no-wrap --title="$TITLE" --text="$1" 2>/dev/null || notify-send "$TITLE" "$1"; fi; }
ask() {
  [ "$YES" = 1 ] && return 0
  if tty_mode; then
    local a; read -r -p "$(echo -e "[AML] $1") [y/N] " a; [[ "$a" =~ ^([yY]|예|네)$ ]]
  else
    zenity --question --no-wrap --title="$TITLE" --text="$1" 2>/dev/null
  fi
}
progress() {   # 표준입력으로 '# 문구' 줄을 받아 진행 상황 표시
  if tty_mode; then
    while read -r line; do printf '\r%s   ' "${line#\# }"; done; echo
  else
    zenity --progress --pulsate --auto-close --no-cancel --title="$TITLE" --text="$1" 2>/dev/null
  fi
}
running()   { tmux has-session -t "$SESSION" 2>/dev/null; }
# tmux 'guide' 창 안에서 안내 스크립트가 아직 도는지. 스크립트가 끝나면 창은 'Enter 를 누르면 닫힙니다'(read)에서
#  기다리기만 해서 자식 프로세스가 없다 → running 은 참인데 서버는 없는 상태(12-21: 바탕화면 아이콘이 이걸 정리하고 새로 시작)
guide_alive() {
  local pp; pp="$(tmux list-panes -t "$SESSION" -F '#{pane_pid}' 2>/dev/null | head -1)"
  [ -n "$pp" ] && pgrep -P "$pp" >/dev/null
}
server_up() { curl -s -m 1 -o /dev/null "$URL"; }

close_kiosk() { pkill -f "user-data-dir=$KPROF" 2>/dev/null; }
open_kiosk() {
  close_kiosk
  sleep 1
  mkdir -p "$KPROF/Default"
  # 번역 팝업·'페이지 복구' 말풍선이 환자 화면에 뜨지 않게(영어 브라우저는 한국어 페이지에 번역을 권함)
  python3 - "$KPROF/Default/Preferences" <<'EOF'
import json, sys
p = sys.argv[1]
try:
    d = json.load(open(p, encoding="utf-8"))
except Exception:
    d = {}
d.setdefault("translate", {})["enabled"] = False
d["translate_blocked_languages"] = ["ko", "en", "ja", "zh-CN"]
d.setdefault("intl", {}).update({"selected_languages": "ko-KR,ko,en-US,en", "accept_languages": "ko-KR,ko,en-US,en"})
d.setdefault("profile", {}).update({"exit_type": "Normal", "exited_cleanly": True})
json.dump(d, open(p, "w", encoding="utf-8"), ensure_ascii=False)
EOF
  nohup chromium-browser --user-data-dir="$KPROF" --kiosk --noerrdialogs --no-first-run --no-default-browser-check \
    --disable-session-crashed-bubble --disable-features=Translate,TranslateUI --lang=ko-KR --class=AMLKiosk \
    --password-store=basic \
    "$KIOSK_URL" >/dev/null 2>&1 &
}

wait_server() {   # 안내 서버가 응답할 때까지(최대 5분) 진행 표시
  (
    for i in $(seq 1 300); do
      server_up && break
      running || break
      echo "# AML 시작 중… ${i}초 (주행·음성 준비, 보통 1~2분)"
      sleep 1
    done
  ) | progress "AML 시작 중…"
}

case "${1:-}" in
boot)
  mkdir -p "$ROOT/logs"
  exec >> "$ROOT/logs/aml_boot.log" 2>&1
  echo "==== $(date '+%F %T') 전원 ON 자동 시작 (화면 $DISPLAY) · $(mode_ko) ===="
  if [ -f "$ROOT/.no_autostart" ]; then
    echo "자동 시작 꺼 둠(.no_autostart) → 시작하지 않음"
    exit 0
  fi
  # 4분: 부팅 준비에 마이크 자동 복구(최대 40초, 12-21)가 더해져 여유를 둠
  for _ in $(seq 1 240); do systemctl is-active --quiet agv-bringup.service && break; sleep 1; done
  if ! systemctl is-active --quiet agv-bringup.service; then
    echo "브링업이 4분 안에 안 켜짐 → 중단"
    warn "로봇 기본 장치(브링업: 라이다·모터·IMU)가 켜지지 않았습니다.\n전원을 다시 켜 주세요. (기록: logs/aml_boot.log)"
    exit 1
  fi
  echo "브링업 켜짐 → 장치 안정화 10초"
  sleep 10
  if running || server_up; then
    echo "이미 실행 중 → 환자 화면만"
    wait_server; server_up && open_kiosk
    exit 0
  fi
  # 부팅 준비(boot_prep_root.sh, root)가 마이크 비정상이면 칩 재부팅으로 먼저 고쳐 본다(12-21) — 그 결과를 기록·안내에 반영
  FIXR="$(cat /run/aml-respeaker-fix 2>/dev/null)"
  [ -n "$FIXR" ] && echo "부팅 준비의 마이크 자동 확인: $FIXR (자세히 logs/boot_prep.log)"
  case "$(mic_state)" in
  2)
    echo "마이크 비정상 모드(125µs) → 화면 안내"
    TRIED=""; case "$FIXR" in *"칩 재부팅"*) TRIED="자동 복구(칩 재부팅)로도 고쳐지지 않았습니다.\n" ;; esac
    zenity --warning --timeout=90 --no-wrap --title="$TITLE" \
      --text="마이크(reSpeaker)가 비정상 모드로 켜졌습니다.\n${TRIED}허브 A-1 의 마이크 USB 를 뽑았다 다시 꽂아 주세요.\n(확인을 누르거나 90초가 지나면 계속 진행합니다)" 2>/dev/null
    [ "$(mic_state)" = 0 ] && echo "  정상으로 돌아옴" || echo "  여전히 비정상 — 음성 인식이 안 될 수 있음(나중에 다시 꽂아도 됨)"
    ;;
  1) echo "마이크(reSpeaker) 없음 — 다른 마이크(웹캠 등)로 진행" ;;
  *) echo "마이크(reSpeaker) 정상" ;;
  esac
  tmux new-session -d -s "$SESSION" \
    "cd '$ROOT' && ./scripts/$(guide_sh); echo; echo '[AML] 안내 서버가 멈췄습니다. 이 창은 Enter 를 누르면 닫힙니다.'; read -r _"
  echo "안내 서버 시작(tmux $SESSION · $(guide_sh))"
  wait_server
  if server_up; then
    open_kiosk
    echo "준비 완료 → 환자 화면"
  else
    echo "안내 서버가 응답하지 않음 → 실패"
    warn "안내 서버를 시작하지 못했습니다.\n기록: logs/aml_boot.log · 'tmux attach -t $SESSION'"
  fi
  ;;
start)
  # 바탕화면 'AML 시작' 아이콘(12-21)이 부르는 곳 — 서버가 돌면 환자 화면만 다시 띄우고, 꺼져 있으면 서버부터 시작
  if running; then
    if server_up; then open_kiosk; exit 0; fi
    if guide_alive; then
      info "이미 시작하는 중입니다. 1~2분 뒤 다시 눌러 주세요."
      exit 0
    fi
    # 안내 서버가 멈추고 창만 남음 → 그 창을 닫고 아래에서 새로 시작(예전엔 '시작하는 중' 만 반복돼 전원을 다시 켜야 했음)
    tmux kill-session -t "$SESSION" 2>/dev/null
    sleep 1
  fi
  if server_up; then
    warn "8000번에서 다른 서버(개발용 음성 화면·시뮬레이션 등)가 돌고 있습니다.\n그 터미널에서 Ctrl+C 로 끈 뒤 다시 시작하세요."
    exit 1
  fi
  if ! systemctl is-active --quiet agv-bringup.service; then
    warn "로봇 기본 장치(브링업: 라이다·모터·IMU)가 꺼져 있습니다.\n전원을 다시 켜거나 'sudo systemctl start agv-bringup' 후 시작하세요."
    exit 1
  fi
  while [ "$(mic_state)" = 2 ]; do
    ask "마이크(reSpeaker)가 비정상 모드로 켜져 있습니다.\n허브 A-1 의 마이크 USB 를 뽑았다 다시 꽂은 뒤 '예'를 누르세요.\n('아니요' = 그대로 시작 — 음성 인식이 안 될 수 있음)" || break
    sleep 3
  done
  if [ "$(mode)" = sim ]; then          # 시뮬 주행: 가상 로봇이 원무과에서 시작 — 실제 로봇 자리는 상관없음
    tty_mode && say "$(mode_ko)로 시작합니다"
  else
    ask "로봇을 원무과(초기 위치)에 바르게 세워 두었나요?\n시작하면 지금 자리를 기준으로 위치를 잡습니다." || exit 0
  fi
  tmux new-session -d -s "$SESSION" \
    "cd '$ROOT' && ./scripts/$(guide_sh); echo; echo '[AML] 안내 서버가 멈췄습니다. 이 창은 Enter 를 누르면 닫힙니다.'; read -r _"
  wait_server
  if server_up; then
    open_kiosk
    notify-send "$TITLE" "준비 완료 — 환자 화면을 띄웠습니다" 2>/dev/null
    tty_mode && say "준비 완료 — 로봇 화면에 환자 화면을 띄웠습니다"
  else
    warn "시작하지 못했습니다.\n다시 눌러도 안 되면 로봇 전원을 껐다 켜 주세요.\n(관리자: SSH 에서 'tmux attach -t $SESSION' 으로 기록 확인)"
  fi
  ;;
stop)
  if ! running; then
    close_kiosk
    info "AML 이 실행 중이 아닙니다."
    exit 0
  fi
  ask "AML 을 종료할까요?\n로봇 길 안내·물품 배송이 멈춥니다(로봇 기본 장치는 켜진 채로 둡니다)." || exit 0
  close_kiosk
  tmux send-keys -t "$SESSION" C-c
  # 안내 스크립트가 스스로 정리(복귀 감시·내비게이션 종료, 각 최대 10초)를 끝낼 때까지 기다린 뒤 창을 닫는다.
  #  (12-08 수정: 예전엔 서버만 꺼지면 2초 뒤 창을 닫아 정리가 중간에 끊김 → 내비게이션·카메라 장애물 노드가 남아 CPU 를 계속 씀)
  (
    for i in $(seq 1 60); do
      pgrep -f '[s]cripts/start_guide(_sim)?\.sh' >/dev/null || break
      echo "# 종료 중… ${i}초"
      sleep 1
    done
  ) | progress "종료 중…"
  tmux kill-session -t "$SESSION" 2>/dev/null
  notify-send "$TITLE" "종료했습니다" 2>/dev/null
  tty_mode && say "종료했습니다(로봇 기본 장치는 켜져 있음)"
  ;;
status)
  if running && tty_mode; then
    say "실행 기록 창입니다. 빠져나오기: Ctrl+B 누른 뒤 D (Ctrl+C 는 종료이니 누르지 마세요)"; sleep 2
    exec tmux attach -t "$SESSION"
  elif running; then
    gnome-terminal --title="AML 상태 (닫아도 계속 실행됨)" -- tmux attach -t "$SESSION"
  else
    info "AML 이 실행 중이 아닙니다."
  fi
  ;;
mode)
  case "${2:-}" in
    sim|real)
      before="$(mode)"
      if [ "$2" = real ]; then rm -f "$MODE_FILE"; else echo sim > "$MODE_FILE"; fi
      say "주행 모드: $(mode_ko)$([ "$before" = "$(mode)" ] && echo ' (그대로)')"
      if running; then
        say "지금 켜져 있는 안내는 이전 모드입니다. 바꾼 모드로 켜려면: $0 stop → $0 start (또는 전원 다시 켜기)"
      else
        say "다음 '$0 start' 나 전원 ON 부터 적용됩니다."
      fi
      [ "$2" = real ] && [ "$before" = sim ] && say "⚠ 실제 주행으로 켜기 전에 로봇을 원무과(초기 위치)에 바르게 세워 두세요(조이스틱으로 옮겼을 수 있음)."
      ;;
    "")
      say "지금 주행 모드: $(mode_ko)"
      say "바꾸기: $0 mode sim (시뮬 주행) · $0 mode real (실제 주행)"
      ;;
    *) echo "사용법: $0 mode [sim|real]" >&2; exit 2 ;;
  esac
  ;;
*)
  echo "사용법: $0 {boot|start|stop|status|mode [sim|real]}" >&2
  exit 2
  ;;
esac
