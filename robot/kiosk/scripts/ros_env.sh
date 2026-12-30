#!/usr/bin/env bash
# =========================================================================
# ros_env.sh — ROS2 환경 설정 (사용자의 수동 실행 절차와 동일하게 맞춘 것)
#
#   다른 스크립트에서:  source "$(dirname "$0")/ros_env.sh"
#
# ※ 보드 안(localhost) 통신 전용 (2026-12-06 변경):
#   예전엔 ROS_LOCALHOST_ONLY=0 이라 같은 보드 안 프로그램끼리도 와이파이 주소로 통신했다.
#   → 와이파이가 바뀌면(핫스팟 재연결 등) 부팅 때 켜진 노드들이 옛 주소에 묶여 서로 못 찾음
#     (12-06 18:32 핫스팟 재연결 뒤 조명·주행 명령 끊김). 모든 노드가 이 보드에 있으므로 localhost 로 고정.
#   보드 안 통신은 멀티캐스트가 없어 참가자 수 한도(기본 약 10개)를 config/cyclonedds_local.xml 로 200 까지 올림
#   (없으면 20개 넘는 노드 중 일부가 'Failed to find a free participant index' 로 못 들어옴 — 25개 시험으로 확인).
#   ~/.bashrc 도 같은 값. 섞이면(한쪽만 0) 서로 통신 못 하니, 바꿀 땐 둘 다 바꾸고 ROS 를 전부 다시 켤 것(재부팅).
#   되돌리기: ROS_LOCALHOST_ONLY=0 + unset CYCLONEDDS_URI (예전 방식)
# =========================================================================

# ROS setup 스크립트들은 미설정 변수를 참조하므로 set -u 환경에서 잠시 해제한다.
_ros_env_had_u=0
case "$-" in *u*) _ros_env_had_u=1; set +u ;; esac

# shellcheck disable=SC1091
source /opt/ros/galactic/setup.bash
if [ -f /mnt/ssd/cart_ros2/install/setup.bash ]; then
  # shellcheck disable=SC1091
  source /mnt/ssd/cart_ros2/install/setup.bash
fi

export ROS_DOMAIN_ID=30
export ROS_LOCALHOST_ONLY=1
export RMW_IMPLEMENTATION=rmw_cyclonedds_cpp
export CYCLONEDDS_URI=file:///mnt/ssd/projects/myproject/config/cyclonedds_local.xml

[ "$_ros_env_had_u" = "1" ] && set -u
unset _ros_env_had_u
