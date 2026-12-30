#!/usr/bin/env bash
# enable_autologin.sh — 전원 ON 때 로그인 화면 없이 바로 바탕화면으로(GDM 자동 로그인). 관리자 권한 필요.
#   사용법: sudo ./scripts/enable_autologin.sh            켜기(사용자 = sudo 를 부른 사람)
#           sudo ./scripts/enable_autologin.sh --disable  끄기
#   /etc/gdm3/custom.conf 를 바꾸기 전에 같은 폴더에 .bak_aml_<시각> 으로 백업.
set -e
CONF=/etc/gdm3/custom.conf
[ "$(id -u)" = 0 ] || { echo "관리자 권한이 필요합니다: sudo $0 $*"; exit 1; }
USER_NAME="${SUDO_USER:-robot}"
cp -a "$CONF" "$CONF.bak_aml_$(date +%Y%m%d_%H%M%S)"
python3 - "$CONF" "$USER_NAME" "${1:-}" <<'PY'
import re, sys
conf, user, mode = sys.argv[1], sys.argv[2], sys.argv[3]
lines = open(conf, encoding="utf-8").read().splitlines()
# 기존(주석 아닌) 자동 로그인 줄은 지운다
lines = [l for l in lines if not re.match(r"\s*AutomaticLogin(Enable)?\s*=", l)]
if mode != "--disable":
    i = next(k for k, l in enumerate(lines) if l.strip() == "[daemon]")
    lines[i + 1:i + 1] = ["AutomaticLoginEnable=true", f"AutomaticLogin={user}"]
open(conf, "w", encoding="utf-8").write("\n".join(lines) + "\n")
PY
if [ "${1:-}" = "--disable" ]; then echo "자동 로그인을 껐습니다."; else echo "자동 로그인을 켰습니다(사용자 $USER_NAME). 다음 전원 ON 부터 적용."; fi
grep -nE "^\[daemon\]|AutomaticLogin" "$CONF"
