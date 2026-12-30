#!/usr/bin/env bash
# install_autostart.sh — 전원 ON 하면 메인 실행(안내 서버 + 환자 화면)이 자동으로 되게 설치
#   하는 일: ① ~/.local/bin/aml-boot + ~/.config/autostart/aml-boot.desktop (로그인 직후 aml_app.sh boot)
#            ② 화면 잠금 끄기(키오스크) ③ 로봇 화면 AML 앱 아이콘 제거(자동 시작으로 대신)
#   자동 로그인은 관리자 권한이 필요해 따로: sudo ./scripts/enable_autologin.sh
#   되돌리기: ./scripts/install_autostart.sh --remove
HERE="$(cd "$(dirname "$0")" && pwd)"
export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=/run/user/$(id -u)/bus}"
BIN="$HOME/.local/bin/aml-boot"
AUTO="$HOME/.config/autostart/aml-boot.desktop"
if [ "${1:-}" = "--remove" ]; then
  rm -f "$BIN" "$AUTO"
  echo "전원 ON 자동 시작을 지웠습니다(자동 로그인은 그대로 — 끄려면 sudo ./scripts/enable_autologin.sh --disable)."
  exit 0
fi
mkdir -p "$HOME/.local/bin" "$HOME/.config/autostart"
install -m 755 "$HERE/desktop/aml-boot" "$BIN"
cat > "$AUTO" <<EOD
[Desktop Entry]
Type=Application
Name=AML 자동 시작
Comment=전원 ON → 안내 서버 + 환자 화면 자동 실행 (aml_app.sh boot)
Exec=$BIN
Terminal=false
NoDisplay=true
X-GNOME-Autostart-enabled=true
X-GNOME-Autostart-Delay=5
EOD
gsettings set org.gnome.desktop.screensaver lock-enabled false 2>/dev/null
gsettings set org.gnome.desktop.session idle-delay 0 2>/dev/null
"$HERE/install_aml_apps.sh" --remove >/dev/null 2>&1
echo "설치 완료: 로그인 직후 자동으로 안내 서버 + 환자 화면이 뜹니다."
if grep -qE "^[[:space:]]*AutomaticLoginEnable[[:space:]]*=[[:space:]]*true" /etc/gdm3/custom.conf 2>/dev/null; then
  echo "자동 로그인: 켜져 있음"
else
  echo "⚠ 자동 로그인이 꺼져 있어 전원을 켜면 로그인 화면에서 멈춥니다. 켜기: sudo $HERE/enable_autologin.sh"
fi
