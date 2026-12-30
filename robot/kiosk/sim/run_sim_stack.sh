#!/usr/bin/env bash
# =========================================================================
# run_sim_stack.sh — 시뮬레이션 주행 스택만 띄운다(자동 평가 없음). Ctrl+C 로 끝.
#   가짜 로봇·라이다(fake_robot.py) + 실제 Nav2 설정(agv.yaml)·지도(my_map) + 실제 주행 요청 감시기
#   + 실제 복귀·정렬·배송 감시기(return_home_watcher.py) + 초기 위치 지정(set_initial_pose.py)
#
#   사용법:  ./sim/run_sim_stack.sh [결과폴더]
#   그다음 다른 터미널에서 키오스크 서버를 시뮬 버스로 띄우면 안내·배송을 로봇 없이 시험할 수 있다:
#     NAV_BUS_DIR=<결과폴더>/bus DELIVERY_DB=<결과폴더>/deliveries.json \
#       /mnt/ssd/cart_ros2/src/stt_package/stt/.venv/bin/python3 scripts/kiosk_server.py 8099
#   안전: ROS_DOMAIN_ID=77·로컬 전용 + 시뮬 전용 요청 폴더 → 실제 로봇과 섞이지 않음.
# =========================================================================
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(dirname "$HERE")"
CART="${CART:-/mnt/ssd/cart_ros2}"
OUT="${1:-/mnt/ssd/experiments/sim/stack_$(date +%Y%m%d_%H%M%S)}"
export ROS_DOMAIN_ID="${SIM_DOMAIN:-77}" ROS_LOCALHOST_ONLY=1
# 로컬 전용이면 참가자 한도(기본 약 9개)가 작아 노드 일부가 못 들어올 수 있음 → 실제 로봇과 같은 설정(한도 200) 사용(12-06)
export CYCLONEDDS_URI="${CYCLONEDDS_URI:-file://$ROOT/config/cyclonedds_local.xml}"
export ROS_LOG_DIR="$OUT/roslog"
set +u
source /opt/ros/galactic/setup.bash
source "$CART/install/setup.bash"
set -u
MAP="$CART/src/hospital_mission/map/my_map.yaml"
REAL_PARAMS="$CART/src/hospital_mission/config/agv.yaml"
LABELS="$CART/src/hospital_mission/map/map_labels.json"
BUS="$OUT/bus"
mkdir -p "$BUS/nav_request" "$BUS/nav_request_done"
# 실제 Nav2 설정을 그대로 쓰되 Groot 모니터링(고정 포트 1666·1667)만 끈 사본 — 실제 Nav2 나 다른 시뮬과 동시에 떠도
#  'Address already in use' 로 bt_navigator 가 안 켜지는 일 방지(주행 동작과는 무관한 디버그 기능)
PARAMS="$OUT/agv_sim.yaml"
sed -E 's/^([[:space:]]*enable_groot_monitoring:).*/\1 false/' "$REAL_PARAMS" > "$PARAMS"
read -r HX HY HYAW < <(python3 - "$LABELS" <<'EOF'
import json, math, sys
for z in json.load(open(sys.argv[1], encoding="utf-8"))["zones"]:
    if z["name"] == "초기 위치":
        g = z["nav_goal"]
        yaw = math.atan2(2 * g["qw"] * g["qz"], 1 - 2 * g["qz"] ** 2) if "qz" in g else math.radians(g.get("yaw_deg", 0))
        print(g["x"], g["y"], yaw)
EOF
)
echo "시뮬 스택: 결과 $OUT · 버스 $BUS · 도메인 $ROS_DOMAIN_ID"
PIDS=()
cleanup() {
  trap - EXIT INT TERM
  for p in "${PIDS[@]}"; do kill -INT -- -"$p" 2>/dev/null; done
  sleep 3
  for p in "${PIDS[@]}"; do kill -KILL -- -"$p" 2>/dev/null; done
  exit 0                       # 정리 뒤 끝냄(없으면 아래 대기 반복이 계속 돎 — 12-08 수정)
}
trap cleanup EXIT INT TERM
setsid python3 -u "$HERE/fake_robot.py" --ros-args -p map_yaml:="$MAP" -p x:="$HX" -p y:="$HY" -p yaw:="$HYAW" \
  > "$OUT/fake_robot.log" 2>&1 &
PIDS+=($!)
setsid ros2 launch "$HERE/sim_nav.launch.py" map:="$MAP" params_file:="$PARAMS" > "$OUT/navigation.log" 2>&1 &
PIDS+=($!)
SIM_BUS="$BUS" setsid python3 -u "$HERE/nav_request_watcher_sim.py" > "$OUT/nav_request_watcher.log" 2>&1 &
PIDS+=($!)
NAV_BUS_DIR="$BUS" setsid python3 -u "$ROOT/scripts/return_home_watcher.py" > "$OUT/return_home.log" 2>&1 &
PIDS+=($!)
sleep 15
python3 "$ROOT/scripts/set_initial_pose.py" > "$OUT/set_initial_pose.log" 2>&1 && echo "초기 위치 지정 완료" || echo "⚠ 초기 위치 지정 실패(로그: $OUT/set_initial_pose.log)"
echo "준비됨 — Ctrl+C 로 끝"
while true; do sleep 5; done
