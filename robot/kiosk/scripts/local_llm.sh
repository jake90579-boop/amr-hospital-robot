#!/usr/bin/env bash
# =========================================================================
# local_llm.sh — 보드 안 무료 LLM(Gemma 4 E4B, llama.cpp llama-server) 켜기·끄기·상태 (2026-12-23)
#
#   사용법:  ./scripts/local_llm.sh start | stop | status
#
#   · start : 이미 돌고 있으면 그대로 둠. 아니면 뒤에서(setsid) 띄운다 — 바로 돌아옴(키오스크는 먼저 뜸).
#             TTS 서버(5002)가 준비될 때까지(최대 3분) 기다린 뒤, 남은 메모리가 LOCAL_LLM_MIN_FREE_MB(기본 8000)
#             이상일 때만 실행한다. 부족하면 띄우지 않음 → 키오스크는 규칙매칭만(AI 문진 없음).
#   · stop  : 이 스크립트가 띄운 llama-server(포트 LOCAL_LLM_PORT)만 끈다.
#   · status: 응답 여부·메모리.
#
#   run_app.sh 가 start 를 부르고 LOCAL_LLM_URL 을 키오스크 서버에 넘긴다(모든 start_*.sh 가 run_app.sh 를 거침).
#   앱을 Ctrl+C 해도 이 서버는 남는다(STT·TTS 서버와 같은 방식 — 다음 실행 때 다시 로딩 안 함).
#   끄고 시작하려면:  LOCAL_LLM=0 ./scripts/start_guide_sim.sh   (그러면 규칙매칭만(AI 문진 없음))
#   로그: logs/local_llm.log · 비교 시험 결과: HANDOFF.md §28
# =========================================================================
set -u

HERE="$(cd "$(dirname "$0")" && pwd)"
LLAMA_DIR="${LOCAL_LLM_DIR:-/mnt/ssd/tools/llama.cpp}"
BIN="$LLAMA_DIR/build/bin/llama-server"
MODEL="${LOCAL_LLM_MODEL:-/mnt/ssd/models/llm/gemma-4-e4b/gemma-4-E4B_q4_0-it.gguf}"
PORT="${LOCAL_LLM_PORT:-8095}"
MIN_FREE_MB="${LOCAL_LLM_MIN_FREE_MB:-8000}"
LOG_DIR="$HERE/../logs"
LOG="$LOG_DIR/local_llm.log"
URL="http://127.0.0.1:$PORT"

healthy() { curl -sf -m 2 "$URL/health" >/dev/null 2>&1; }
avail_mb() { awk '/^MemAvailable:/ {print int($2/1024)}' /proc/meminfo; }
# 이 포트의 llama-server 만(명령줄에 같은 글자가 든 다른 프로세스는 제외 — 실행 파일 이름으로 거름)
server_pids() {
  local p
  for p in $(pgrep -f -- "--port $PORT" 2>/dev/null); do
    [ "$(cat /proc/$p/comm 2>/dev/null)" = "llama-server" ] && echo "$p"
  done
}
waiter_pids() {
  local p
  for p in $(pgrep -f -- "local_llm.sh _run" 2>/dev/null); do
    [ "$p" != "$$" ] && echo "$p"
  done
}

case "${1:-status}" in
  start)
    if [ ! -x "$BIN" ] || [ ! -f "$MODEL" ]; then
      echo "  ⚠ 보드 안 LLM 없음(실행 파일 $BIN 또는 모델 $MODEL) → 규칙매칭만(AI 문진 없음)"
      exit 2
    fi
    if healthy; then echo "  · 보드 안 LLM 이미 실행 중(OK, $URL)"; exit 0; fi
    if [ -n "$(server_pids)" ]; then echo "  · 보드 안 LLM 로딩 중(그동안은 규칙매칭만(AI 문진 없음))"; exit 0; fi
    if [ -n "$(waiter_pids)" ]; then echo "  · 보드 안 LLM 시작 대기 중(그동안은 규칙매칭만(AI 문진 없음))"; exit 0; fi
    mkdir -p "$LOG_DIR"
    setsid "$HERE/local_llm.sh" _run > "$LOG" 2>&1 < /dev/null &
    echo "  · 보드 안 LLM(Gemma 4 E4B) 뒤에서 시작 — TTS 준비 후 메모리 확인하고 로딩(약 1분). 그동안은 규칙매칭만(AI 문진 없음)"
    exit 0
    ;;

  _run)   # start 가 뒤에서 부르는 단계(직접 쓰지 않음)
    echo "[$(date '+%F %T')] TTS 서버 준비 대기(최대 180초)"
    for i in $(seq 1 90); do
      curl -s -o /dev/null -m 2 "http://127.0.0.1:5002/" 2>/dev/null && break
      sleep 2
    done
    sleep 3                                   # TTS 워밍업 직후 메모리가 자리 잡을 때까지
    if healthy || [ -n "$(server_pids)" ]; then echo "이미 실행 중 — 종료"; exit 0; fi
    free_mb="$(avail_mb)"
    echo "[$(date '+%F %T')] 남은 메모리 ${free_mb}MB (필요 ${MIN_FREE_MB}MB 이상)"
    if [ "${free_mb:-0}" -lt "$MIN_FREE_MB" ]; then
      echo "메모리 부족 → 보드 안 LLM 을 띄우지 않음(키오스크는 규칙매칭만(AI 문진 없음))"
      exit 1
    fi
    cd "$LLAMA_DIR" || exit 1
    # --cache-ram 512: 프롬프트 캐시를 512MB 로 제한(기본 8GB — 이 보드는 CPU·GPU 메모리 공용이라 위험)
    # --reasoning-budget 0: 생각 과정 없이 바로 답(시험과 같은 설정)
    exec "$BIN" -m "$MODEL" -ngl 99 -c 8192 -fa on --jinja --reasoning-budget 0 -np 1 \
      --cache-ram 512 --alias gemma-4-e4b --host 127.0.0.1 --port "$PORT"
    ;;

  stop)
    w="$(waiter_pids)"; [ -n "$w" ] && kill $w 2>/dev/null
    p="$(server_pids)"
    if [ -z "$p" ]; then echo "  · 보드 안 LLM 꺼져 있음"; exit 0; fi
    kill $p 2>/dev/null
    for i in $(seq 1 10); do [ -z "$(server_pids)" ] && break; sleep 1; done
    echo "  · 보드 안 LLM 끔(PID $p) — 키오스크는 규칙매칭만(AI 문진 없음)"
    ;;

  status)
    p="$(server_pids)"
    if healthy; then
      rss="$(ps -o rss= -p ${p:-0} 2>/dev/null | awk '{print int($1/1024)}')"
      echo "  · 보드 안 LLM 실행 중: $URL (PID ${p:-?}, 메모리 약 ${rss:-?}MB) · 남은 메모리 $(avail_mb)MB"
    elif [ -n "$p" ]; then echo "  · 로딩 중(PID $p)"
    elif [ -n "$(waiter_pids)" ]; then echo "  · 시작 대기 중(TTS 준비·메모리 확인)"
    else echo "  · 꺼져 있음 — 로그: $LOG"; fi
    ;;

  *) echo "사용법: $0 start | stop | status"; exit 1 ;;
esac
