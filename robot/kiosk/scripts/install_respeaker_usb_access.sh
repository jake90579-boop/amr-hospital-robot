#!/usr/bin/env bash
# =========================================================================
# install_respeaker_usb_access.sh — reSpeaker 운영 중 자동 복구용 '장치 권한' 규칙 설치(한 번만, 관리자 권한)
#
#   사용법:  cd /mnt/ssd/projects/myproject && sudo ./scripts/install_respeaker_usb_access.sh
#
#   왜(2026-12-21): reSpeaker 가 '비정상 125µs' 로 잡히면 칩 재부팅 명령(respeaker_ctl.py fix)으로 고친다.
#     부팅 때는 boot_prep_root.sh 가 root 로 하지만, 운영 중에는 키오스크 서버(사용자 robot)가 해야 하는데
#     USB 장치 파일(/dev/bus/usb/...)이 root 전용이라 명령을 못 보냄 → 이 장치에만 plugdev 그룹 쓰기 권한.
#   하는 일: /etc/udev/rules.d/90-respeaker-usb.rules 한 파일만 만든다(Seeed 판매사 VID 2886 USB 장치, 그룹 plugdev, 0664).
#     소리 동작(PulseAudio·ALSA)·sudoers 는 건드리지 않음. (11-15 에 되돌린 install_respeaker_autofix.sh 와 달리 권한만)
#   되돌리기: sudo rm /etc/udev/rules.d/90-respeaker-usb.rules && sudo udevadm control --reload-rules
#     (revert_audio_1112.sh 도 같은 파일을 지운다)
# =========================================================================
set -euo pipefail
if [ "$(id -u)" != "0" ]; then echo "관리자 권한 필요: sudo $0" >&2; exit 1; fi
HERE="$(cd "$(dirname "$0")" && pwd)"
USER_NAME="${SUDO_USER:-robot}"
RULE=/etc/udev/rules.d/90-respeaker-usb.rules

if ! id -nG "$USER_NAME" | tr ' ' '\n' | grep -qx plugdev; then
  echo "  ✗ 사용자 $USER_NAME 이 plugdev 그룹에 없음 — 설치하지 않음(그룹 추가 후 다시 로그인 필요)" >&2; exit 1
fi

cat > "$RULE" <<'RULE'
# reSpeaker XVF3800(판매사 Seeed, VID 2886) USB 장치 제어 권한 — 운영 중 칩 재부팅 자동 복구(kiosk_server.py → respeaker_ctl.py fix)
# 2026-12-21, scripts/install_respeaker_usb_access.sh 가 설치. 소리 장치(ALSA) 권한은 그대로.
SUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_device", ATTR{idVendor}=="2886", GROUP="plugdev", MODE="0664"
RULE
chmod 644 "$RULE"
echo "  · 규칙 설치: $RULE"
udevadm control --reload-rules
udevadm trigger --action=change --subsystem-match=usb --attr-match=idVendor=2886
udevadm settle --timeout=10 || true

for d in /sys/bus/usb/devices/*; do
  if [ -f "$d/idVendor" ] && [ "$(cat "$d/idVendor")" = 2886 ] && grep -qi reSpeaker "$d/product" 2>/dev/null; then
    node="/dev/bus/usb/$(printf %03d "$(cat "$d/busnum")")/$(printf %03d "$(cat "$d/devnum")")"
    echo "  · 지금 장치 권한: $(ls -l "$node" | awk '{print $1, $3, $4}') $node"
  fi
done

echo "  · 확인(사용자 $USER_NAME 권한으로 펌웨어 버전 읽기 — 장치에 영향 없음):"
if sudo -u "$USER_NAME" /usr/bin/python3 "$HERE/respeaker_ctl.py" version; then
  echo "  ✓ 설치 완료 — 키오스크 서버가 운영 중 '비정상 125' 를 감지하면 칩 재부팅으로 자동 복구합니다."
  echo "    (키오스크 서버를 이번 수정 뒤에 다시 시작해야 감시가 켜짐)"
else
  echo "  ⚠ 사용자 권한으로 읽기 실패 — 마이크 USB 를 한 번 다시 꽂은 뒤 위 확인을 다시 해 보세요:"
  echo "    python3 scripts/respeaker_ctl.py version"
  exit 1
fi
