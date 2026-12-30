#!/usr/bin/env bash
# 고정 주소(https) — Tailscale (2026-12-08)
#
#   휴대폰 핫스팟 IP 가 바뀌어도 그대로인 주소:  https://aml.<내 tailnet 이름>.ts.net/delivery.html
#   · 진짜 인증서(https)라 안드로이드 크롬에서 '앱 설치'가 바로 됨(크롬 flags 설정 필요 없음).
#   · 같은 Tailscale 계정(tailnet)에 로그인한 기기에서만 열림 — 인터넷에 공개되지 않음(Funnel 은 켜지 않음).
#   · 핫스팟·병원 와이파이·LTE 어디서든 같은 주소. 간호사 /?nurse=1 · 의사 /?doctor=1 · 호출판 /?callboard=1 도 같은 주소로 열림.
#
#   sudo ./scripts/setup_tailscale.sh          처음 한 번: 설치 → 로그인 → https 연결 (다시 실행해도 안전)
#   ./scripts/setup_tailscale.sh status         주소·연결 상태 보기
#   sudo ./scripts/setup_tailscale.sh off       https 연결만 끄기(Tailscale 자체는 유지)
#
#   설치 위치: apt 패키지(eMMC 약 64MB, 내려받은 파일은 설치 뒤 지움). 서버(8000번)는 그대로 — Tailscale 이 https 로 받아 넘겨 줌.
#   부팅하면 tailscaled 서비스가 자동으로 켜지고 https 연결 설정도 유지됨.
set -euo pipefail

NAME="${AML_TS_NAME:-aml}"          # 주소 앞부분(기기 이름)
PORT="${PORT:-8000}"                # 키오스크 서버 포트

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }

need_root() {
  if [ "$(id -u)" != 0 ]; then
    echo "관리자 권한이 필요해요:  sudo $0 ${1:-}"
    exit 1
  fi
}

# tailscale status --json 에서 값 하나 꺼내기 (BackendState / DNSName)
ts_get() {
  tailscale status --json 2>/dev/null | python3 -c '
import json, sys
try:
    d = json.load(sys.stdin)
except Exception:
    print(""); sys.exit()
k = sys.argv[1]
if k == "state":
    print(d.get("BackendState", ""))
elif k == "dns":
    print(((d.get("Self") or {}).get("DNSName") or "").rstrip("."))
' "$1"
}

show_status() {
  if ! command -v tailscale >/dev/null 2>&1; then
    echo "Tailscale 이 아직 설치되지 않았어요 →  sudo $0"
    return 1
  fi
  local st dns
  st="$(ts_get state)"; dns="$(ts_get dns)"
  echo "Tailscale 상태: ${st:-꺼짐}"
  if [ "$st" = "Running" ] && [ -n "$dns" ]; then
    echo
    echo "  물품 배송   https://$dns/delivery.html"
    echo "  간호사      https://$dns/?nurse=1"
    echo "  의사        https://$dns/?doctor=1"
    echo "  호출판      https://$dns/?callboard=1"
    echo
    echo "https 연결:"
    tailscale serve status 2>/dev/null || echo "  (없음 — sudo $0 를 다시 실행)"
  fi
  if ! curl -s -o /dev/null --max-time 3 "http://127.0.0.1:$PORT/delivery.html"; then
    echo
    echo "⚠ 키오스크 서버($PORT 번)가 꺼져 있어요 — 서버를 켜야 주소가 열려요."
  fi
}

case "${1:-setup}" in
  status) show_status; exit $? ;;
  off)
    need_root off
    tailscale serve reset
    echo "https 연결을 껐어요. 다시 켜기: sudo $0"
    exit 0 ;;
  setup) ;;
  *) sed -n 2,16p "$0"; exit 1 ;;
esac

need_root

# 1) 설치 — 우분투 20.04(focal) arm64 공식 저장소
if ! command -v tailscale >/dev/null 2>&1; then
  avail=$(df --output=avail -m / | tail -1 | tr -d ' ')
  if [ "$avail" -lt 500 ]; then
    echo "eMMC(/) 여유가 ${avail}MB 라 멈춰요(500MB 이상 필요). 공간을 먼저 확보해 주세요."
    exit 1
  fi
  say "[1/3] Tailscale 설치 (내려받기 약 33MB · 설치 약 64MB · eMMC 여유 ${avail}MB)"
  curl -fsSL https://pkgs.tailscale.com/stable/ubuntu/focal.noarmor.gpg \
    -o /usr/share/keyrings/tailscale-archive-keyring.gpg
  curl -fsSL https://pkgs.tailscale.com/stable/ubuntu/focal.tailscale-keyring.list \
    -o /etc/apt/sources.list.d/tailscale.list
  # Tailscale 저장소 목록만 새로 받음(ROS·NVIDIA 목록까지 다시 받지 않게)
  apt-get update -o Dir::Etc::sourcelist=sources.list.d/tailscale.list \
                 -o Dir::Etc::sourceparts=- -o APT::Get::List-Cleanup=0
  apt-get install -y tailscale
  apt-get clean                      # 내려받은 .deb 지워 eMMC 아끼기
else
  say "[1/3] Tailscale 이미 설치됨 ($(tailscale version | head -1))"
fi
systemctl enable --now tailscaled >/dev/null 2>&1 || true
for _ in $(seq 1 10); do tailscale status --json >/dev/null 2>&1 && break; sleep 1; done

# 2) 로그인 — 처음 한 번. 나오는 주소를 노트북·휴대폰 브라우저에서 열어 로그인(구글 계정 등)
if [ "$(ts_get state)" != "Running" ]; then
  say "[2/3] 로그인 — 아래에 나오는 https://login.tailscale.com/... 주소를 노트북이나 휴대폰 브라우저로 열어 로그인하세요"
  echo "      (로그인을 마칠 때까지 여기서 기다려요)"
  tailscale up --hostname="$NAME"
else
  say "[2/3] 이미 로그인됨"
fi

# 3) https 연결 — https://<이름>.ts.net (443) → 이 보드 127.0.0.1:$PORT
#    처음이면 'https 인증서 켜기' 주소가 나올 수 있음 → 그 주소를 열어 Enable 누르면 이어서 진행됨
say "[3/3] https 연결 (https://${NAME}.….ts.net → 이 보드 ${PORT}번)"
tailscale serve --bg "$PORT"

say "완료"
show_status || true
echo
echo "처음 접속할 때 인증서를 받느라 10~30초쯤 걸릴 수 있어요."
