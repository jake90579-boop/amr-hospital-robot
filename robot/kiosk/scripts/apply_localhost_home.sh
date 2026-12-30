#!/usr/bin/env bash
# =========================================================================
# apply_localhost_home.sh — 홈 폴더의 ROS 통신 설정을 로봇 서비스(scripts/ros_env.sh)와 같게 맞춤 (2026-12-06)
#   바꾸는 것(백업 후, 이미 바뀌어 있으면 건너뜀):
#     ~/.bashrc            ROS_LOCALHOST_ONLY=0 → 1, CYCLONEDDS_URI = config/cyclonedds_local.xml
#     ~/aml_joystick.sh    (joyaml) 시작할 때 scripts/ros_env.sh 를 불러 로봇과 같은 설정을 쓰게
#   왜: 보드 안 프로그램끼리 와이파이 주소로 통신하던 것을 localhost 로 고정 → 핫스팟 재연결에도 안 끊김.
#       서비스만 바뀌고 터미널·조이스틱이 예전 설정이면 서로 통신을 못 하므로 같이 바꿔야 함.
#   사용법: ./scripts/apply_localhost_home.sh   → 그다음 재부팅(sudo reboot)
#   되돌리기: 백업 파일(~/.bashrc.bak_before_localhost_*, ~/aml_joystick.sh.bak_before_localhost_*)을 덮어쓰기
# =========================================================================
set -e
STAMP=$(date +%Y%m%d_%H%M%S)
URI_LINE='export CYCLONEDDS_URI=file:///mnt/ssd/projects/myproject/config/cyclonedds_local.xml'

B="$HOME/.bashrc"
if grep -q "^export ROS_LOCALHOST_ONLY=1$" "$B" && grep -qF "$URI_LINE" "$B" && ! grep -q "^export ROS_LOCALHOST_ONLY=0$" "$B"; then
  echo "~/.bashrc: 이미 바뀌어 있음"
else
  cp "$B" "$B.bak_before_localhost_$STAMP"
  python3 - "$B" "$URI_LINE" <<'EOF'
import sys
p, uri = sys.argv[1], sys.argv[2]
s = open(p, encoding="utf-8").read()
old = "export ROS_DOMAIN_ID=30\nexport ROS_LOCALHOST_ONLY=0\n"
if old not in s:
    sys.exit("~/.bashrc 에서 'export ROS_DOMAIN_ID=30 / export ROS_LOCALHOST_ONLY=0' 두 줄을 찾지 못함 — 손으로 고쳐 주세요")
new = ("# 로봇 ROS 통신: 보드 안(localhost)만 — 와이파이 바뀌어도 안 끊김(2026-12-06). scripts/ros_env.sh 와 같은 값.\n"
       "#   터미널에서 CYCLONEDDS_URI 를 unset 하지 말 것(참가자 한도 설정이 빠져 일부 노드가 통신에 못 들어옴)\n"
       "export ROS_DOMAIN_ID=30\nexport ROS_LOCALHOST_ONLY=1\n" + uri + "\n")
open(p, "w", encoding="utf-8").write(s.replace(old, new, 1))
EOF
  echo "~/.bashrc: 바꿈 (백업 $B.bak_before_localhost_$STAMP)"
fi

J="$HOME/aml_joystick.sh"
if [ ! -f "$J" ]; then
  echo "~/aml_joystick.sh 없음 — 건너뜀"
elif grep -q "scripts/ros_env.sh" "$J"; then
  echo "~/aml_joystick.sh: 이미 바뀌어 있음"
else
  cp "$J" "$J.bak_before_localhost_$STAMP"
  python3 - "$J" <<'EOF'
import sys
p = sys.argv[1]
s = open(p, encoding="utf-8").read()
old = "source /opt/ros/galactic/setup.bash\n"
if old not in s:
    sys.exit("~/aml_joystick.sh 에서 'source /opt/ros/galactic/setup.bash' 줄을 찾지 못함 — 손으로 고쳐 주세요")
new = old + ("# 2026-12-06: 로봇 서비스와 같은 ROS 통신 설정(보드 안 localhost 전용)을 반드시 쓰도록\n"
             "source /mnt/ssd/projects/myproject/scripts/ros_env.sh\n")
open(p, "w", encoding="utf-8").write(s.replace(old, new, 1))
EOF
  echo "~/aml_joystick.sh: 바꿈 (백업 $J.bak_before_localhost_$STAMP)"
fi

echo
echo "확인(새 터미널 기준):"
bash -ic 'echo "  DOMAIN=$ROS_DOMAIN_ID  LOCALHOST_ONLY=$ROS_LOCALHOST_ONLY  CYCLONEDDS_URI=$CYCLONEDDS_URI"' 2>/dev/null | tail -1
echo
echo "이제 재부팅하세요:  sudo reboot   (지금 켜져 있는 ROS 프로그램들은 예전 설정이라 전부 다시 켜야 함)"
