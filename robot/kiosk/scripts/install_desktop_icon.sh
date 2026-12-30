#!/usr/bin/env bash
# install_desktop_icon.sh — 로봇 바탕화면에 'AML 시작' 아이콘 설치(2026-12-21)
#   환자 화면(키오스크)이 꺼졌을 때 전원을 다시 켜지 않고 두 번 눌러 다시 띄우는 용도 → aml_app.sh start
#   (안내 서버가 돌면 화면만, 꺼졌거나 멈췄으면 서버부터 시작)
#   사용: ./scripts/install_desktop_icon.sh      되돌리기: ./scripts/install_desktop_icon.sh --remove
#   관리자 권한 필요 없음. 바탕화면 = xdg-user-dir DESKTOP(이 보드는 ~/Desktop).
HERE="$(cd "$(dirname "$0")" && pwd)"
DESK="$(xdg-user-dir DESKTOP 2>/dev/null)"; [ -n "$DESK" ] && [ "$DESK" != "$HOME" ] || DESK="$HOME/Desktop"
F="$DESK/aml-start.desktop"
export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=/run/user/$(id -u)/bus}"
if [ "${1:-}" = "--remove" ]; then
  rm -f "$F" && echo "바탕화면 'AML 시작' 아이콘을 지웠습니다."
  exit 0
fi
chmod +x "$HERE/aml_app.sh"
mkdir -p "$DESK"
install -m 755 "$HERE/desktop/aml-start.desktop" "$F"
# GNOME 바탕화면(desktop-icons 확장)은 '실행 허용'된 바로 가기만 실행한다 → 실행 권한 + trusted 표시
gio set "$F" metadata::trusted true 2>/dev/null || echo "⚠ 실행 허용 표시 실패 — 아이콘 오른쪽 클릭 → '실행 허용'을 눌러 주세요."
echo "설치 완료: $F"
echo "로봇 바탕화면의 'AML 시작'을 두 번 누르면 환자 화면이 다시 뜹니다."
