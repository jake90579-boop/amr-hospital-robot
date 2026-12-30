#!/usr/bin/env bash
# install_aml_apps.sh — 로봇 화면(우분투)에 'AML 시작 · AML 종료 · AML 상태' 앱 아이콘 설치
#   앱 목록(~/.local/share/applications)과 왼쪽 즐겨찾기(독)에 추가. 되돌리기: ./scripts/install_aml_apps.sh --remove
HERE="$(cd "$(dirname "$0")" && pwd)"
DEST="$HOME/.local/share/applications"
APPS="aml-start aml-stop aml-status"
chmod +x "$HERE/aml_app.sh"
export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=/run/user/$(id -u)/bus}"
fav=$(gsettings get org.gnome.shell favorite-apps 2>/dev/null)
if [ "${1:-}" = "--remove" ]; then
  for a in $APPS; do rm -f "$DEST/$a.desktop"; fav=$(echo "$fav" | sed -E "s/, *'$a.desktop'//; s/'$a.desktop', *//; s/'$a.desktop'//"); done
  [ -n "$fav" ] && gsettings set org.gnome.shell favorite-apps "$fav" 2>/dev/null
  echo "AML 앱 아이콘을 지웠습니다."
  exit 0
fi
mkdir -p "$DEST"
for a in $APPS; do
  install -m 755 "$HERE/desktop/$a.desktop" "$DEST/$a.desktop"
  if [ -n "$fav" ] && ! echo "$fav" | grep -q "'$a.desktop'"; then
    fav=$(echo "$fav" | sed -E "s/\]$/, '$a.desktop']/; s/^\[, /[/; s/^@as \[\]$/['$a.desktop']/")
  fi
done
[ -n "$fav" ] && gsettings set org.gnome.shell favorite-apps "$fav" 2>/dev/null
update-desktop-database "$DEST" >/dev/null 2>&1 || true
echo "설치 완료 — 앱 목록과 왼쪽 즐겨찾기에 'AML 시작 · AML 종료 · AML 상태'"
