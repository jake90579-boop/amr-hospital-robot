#!/usr/bin/env bash
# =========================================================================
# boot_prep_root.sh — 부팅 시 브링업 전 준비 (root 로 실행: agv-bringup.service 의 ExecStartPre=+)
#   · 전원 모드 고정(기본 3 = MODE_30W_ALL) — MAXN 에서 모터 구동 시 젯슨이 꺼지던 문제 대응.
#     2026-11-11: 4(30W_6CORE)는 주행+음성 동시 실행 시 CPU 포화(TTS 한 문장 3~10초) → 같은 30W에 8코어인 3으로.
#     3으로 주행 시험해 보드 꺼짐 없음 확인(사용자). 되돌리려면 AGV_POWER_MODE=4
#   · 팬/클럭(jetson_clocks --fan)
#   · 장치 권한(ttyMD / ttyLidar_F / ttyLidar_R / ttyIMU) — USB 인식 지연 대비 최대 30초 대기
#   · reSpeaker 마이크 비정상(125µs)이면 칩 재부팅으로 자동 복구(2026-12-21, respeaker_ctl.py fix — 최대 40초)
#   실패해도 브링업을 막지 않도록 항상 exit 0 (단, 장치 누락은 로그로 남김)
# =========================================================================
set -u
# journal(systemctl status) + logs/boot_prep.log 양쪽에 남긴다
PLOG="$(cd "$(dirname "$0")" && pwd)/../logs/boot_prep.log"
exec > >(tee -a "$PLOG") 2>&1
log(){ echo "[boot_prep $(date '+%F %T')] $*"; }

# 1) 전원 모드 — 이미 같으면 건드리지 않음(불필요한 전환/재부팅 요구 방지)
WANT="${AGV_POWER_MODE:-3}"
CUR="$(nvpmodel -q 2>/dev/null | sed -n '2p' | tr -d '[:space:]')"
if [ -n "$WANT" ] && [ "$CUR" != "$WANT" ]; then
  log "전원 모드 $CUR → $WANT 로 변경"
  nvpmodel -m "$WANT" </dev/null || log "⚠ nvpmodel -m $WANT 실패(무시)"
else
  log "전원 모드 유지: $CUR"
fi

# 2) 팬/클럭 (전원 모드 설정 뒤에 — 해당 모드 한도 안에서 적용됨)
/usr/bin/jetson_clocks --fan && log "jetson_clocks --fan 완료" || log "⚠ jetson_clocks 실패(무시)"

# 3) 장치 권한 — 장치가 나타날 때까지 대기
DEVS="/dev/ttyMD /dev/ttyLidar_F /dev/ttyLidar_R /dev/ttyIMU"
for _ in $(seq 1 30); do
  missing=0
  for d in $DEVS; do [ -e "$d" ] || missing=1; done
  [ "$missing" = 0 ] && break
  sleep 1
done
for d in $DEVS; do
  if [ -e "$d" ]; then chmod 766 "$d" && log "권한 부여: $d"
  else log "⚠ 장치 없음: $d (연결 확인 필요)"; fi
done

# 4) reSpeaker 마이크 '비정상 125µs' 자동 복구(2026-12-21) — 보드와 함께 켜질 때 가끔 잘못 잡혀 녹음이 0.1초 만에 멈추는 문제.
#    respeaker_ctl.py fix: 정상이면 상태만 보고 끝. 비정상이면 칩 재부팅(최대 2번, 1번에 약 8초) — 손으로 다시 꽂기 대신.
#    시간 제한 40초: 이 스크립트 전체가 서비스 시작 제한(90초) 안에 끝나야 함(위 장치 대기 최대 30초 포함).
#    aml_app.sh boot 는 이 서비스가 active 가 된 뒤(= 이 단계가 끝난 뒤) 마이크를 보므로 재부팅 중 '없음' 오판이 없다.
#    결과를 /run/aml-respeaker-fix 에 한 줄로 남김("코드 내용", 코드 0 정상 · 2 비정상 · 1 없음 · 124 시간 초과) → aml_app.sh 기록·안내.
HERE="$(cd "$(dirname "$0")" && pwd)"
for _ in 1 2 3 4 5; do grep -qsi reSpeaker /sys/bus/usb/devices/*/product && break; sleep 1; done
log "reSpeaker 마이크 확인(비정상이면 칩 재부팅)"
OUT="$(timeout 40 /usr/bin/python3 -u "$HERE/respeaker_ctl.py" fix 2>&1)"; RC=$?
printf '%s\n' "$OUT" | sed 's/^/    /'
case "$OUT" in
  *복구됨*)     WHAT="비정상이었으나 칩 재부팅으로 정상 복구" ;;
  *"칩 재부팅"*) WHAT="비정상 — 칩 재부팅으로도 안 됨(손으로 다시 꽂기 필요)" ;;
  *)            WHAT="재부팅 안 함(처음부터 정상이거나 장치 없음)" ;;
esac
[ "$RC" = 124 ] && WHAT="시간 초과(40초) — 확인 못 함"
log "reSpeaker 확인 끝: 코드 $RC · $WHAT"
echo "$RC $WHAT" > /run/aml-respeaker-fix 2>/dev/null || true
exit 0
