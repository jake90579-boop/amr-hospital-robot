#!/usr/bin/env python3
# =========================================================================
# joystick_auto.py — 블루투스 조이스틱 수동 조작을 부팅 때부터 준비 (joyaml 과 같은 동작, 2026-12-08)
#
#   하는 일:
#     · 조이스틱이 붙어 있는 동안만 joy_node + teleop_twist_joy(→ /cmd_vel_joy, 모터 드라이버가 Nav2 보다 우선)를 띄우고,
#       죽으면 다시 켬. 조이스틱이 떨어지고 GONE_GRACE_SEC 지나면 노드를 멈춤
#       (2026-12-08: joy_node 는 조이스틱이 없어도 CPU 를 0.8코어쯤 계속 씀 → 보드 과부하로 주행이 버벅인 원인 중 하나)
#       조이스틱 확인 = /proc/bus/input/devices 의 js 장치(모니터 터치패널 ILITEK 제외) — 블루투스·USB 둘 다
#     · 조이스틱이 블루투스로 안 붙어 있으면 CONNECT_RETRY_SEC 마다 연결 시도, 붙음/끊김을 기록
#     · 손으로 joyaml(~/aml_joystick.sh)을 실행하면 비켜 줌(자기 노드를 멈춤) → joyaml 을 끄면 다시 이어받음
#   조작: L1 을 누른 채 왼쪽 스틱 · L1 놓으면 정지 (설정 config/joystick.conf)
#
#   실행: 부팅 때 scripts/boot_bringup.sh(agv-bringup 서비스)가 함께 띄움 — 브링업과 같이 켜지고 꺼짐
#         상태·끄기·켜기: ./scripts/joystick.sh status|stop|start|restart|log · 기록 logs/joystick.log
#         부팅 때 안 켜려면 프로젝트 폴더에 .no_joystick
#   ※ joy_node 는 joyaml 과 같은 설정(첫 번째 조이스틱). 모니터 터치패널(js0, ILITEK)은 권한이 없어 잡히지 않음.
# =========================================================================
import argparse
import os
import signal
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
from gpio_relay import read_conf  # noqa: E402  (KEY=VALUE 설정 읽기 공용)

CONF = os.path.join(ROOT, "config", "joystick.conf")
DEFAULTS = {"MAC": "A0:5A:5C:E3:9C:BA", "LINEAR": "0.30", "ANGULAR": "0.75", "ENABLE_BUTTON": "4",
            "AXIS_LINEAR": "1", "AXIS_ANGULAR": "0", "CONNECT_RETRY_SEC": "30"}
JOY_BIN = "/opt/ros/galactic/lib/joy/joy_node"
TELEOP_BIN = "/opt/ros/galactic/lib/teleop_twist_joy/teleop_node"
RESTART_GAP = 3.0       # 노드가 죽으면 이 초 뒤 다시 켬
BT_CHECK_SEC = 5.0      # 블루투스 연결 상태 확인 간격
GONE_GRACE_SEC = 10.0   # 조이스틱이 떨어진 뒤 이만큼 지나야 노드를 멈춤(잠깐 끊겼다 붙는 경우)
NOT_GAMEPAD = ("ILITEK",)   # js 로 잡혀도 조이스틱이 아닌 것(모니터 터치패널)


def log(msg):
    print(f"[joystick {time.strftime('%m-%d %H:%M:%S')}] {msg}", flush=True)


class Child:
    """노드 하나: 켜기·살아 있나·끄기(Ctrl+C 와 같은 신호 → 안 끝나면 강제)"""

    def __init__(self, name, argv):
        self.name, self.argv = name, argv
        self.p = None
        self.last_start = 0.0

    def alive(self):
        return self.p is not None and self.p.poll() is None

    def start(self):
        self.last_start = time.monotonic()
        self.p = subprocess.Popen(self.argv, stdin=subprocess.DEVNULL)
        log(f"{self.name} 시작 (pid {self.p.pid})")

    def stop(self):
        if not self.alive():
            self.p = None
            return
        p = self.p
        for sig, wait in ((signal.SIGINT, 3.0), (signal.SIGTERM, 2.0), (signal.SIGKILL, 1.0)):
            try:
                p.send_signal(sig)
                p.wait(timeout=wait)
                break
            except subprocess.TimeoutExpired:
                continue
            except ProcessLookupError:
                break
        log(f"{self.name} 멈춤")
        self.p = None


def manual_joyaml():
    """손으로 띄운 joyaml(~/aml_joystick.sh)이 돌고 있으면 그 pid"""
    me = os.getpid()
    for p in os.listdir("/proc"):
        if not p.isdigit() or int(p) == me:
            continue
        try:
            with open(f"/proc/{p}/cmdline", "rb") as f:
                args = f.read().split(b"\0")
        except OSError:
            continue
        if args and os.path.basename(args[0]) in (b"bash", b"sh") and any(a.endswith(b"aml_joystick.sh") for a in args[1:]):
            return int(p)
    return None


def gamepad_present():
    """조이스틱(js 장치, 터치패널 제외)이 붙어 있나 → 이름 또는 None"""
    try:
        with open("/proc/bus/input/devices", encoding="utf-8", errors="replace") as f:
            blocks = f.read().split("\n\n")
    except OSError:
        return None
    for b in blocks:
        name = next((ln.split("=", 1)[1].strip('" ') for ln in b.splitlines() if ln.startswith("N: Name=")), "")
        handlers = next((ln for ln in b.splitlines() if ln.startswith("H: Handlers=")), "")
        if any(h.startswith("js") for h in handlers[len("H: Handlers="):].split()) and \
                not any(x in name for x in NOT_GAMEPAD):
            return name or "조이스틱"
    return None


def bt_connected(mac):
    try:
        out = subprocess.run(["bluetoothctl", "info", mac], capture_output=True, text=True, timeout=5).stdout
        return "Connected: yes" in out
    except Exception:
        return False


def main():
    ap = argparse.ArgumentParser(description="블루투스 조이스틱 수동 조작 자동 준비")
    ap.add_argument("--no-yield", action="store_true", help="시험용: 손으로 띄운 joyaml 이 있어도 비켜 주지 않음")
    a = ap.parse_args()
    c = dict(DEFAULTS)
    c.update(read_conf(CONF))
    mac = c["MAC"]
    retry = float(c["CONNECT_RETRY_SEC"])

    joy = Child("joy_node", [JOY_BIN])
    teleop = Child("teleop(조이스틱 → /cmd_vel_joy)", [
        TELEOP_BIN, "--ros-args", "-r", "cmd_vel:=/cmd_vel_joy",
        "-p", f"axis_linear.x:={c['AXIS_LINEAR']}", "-p", f"scale_linear.x:={c['LINEAR']}",
        "-p", f"axis_angular.yaw:={c['AXIS_ANGULAR']}", "-p", f"scale_angular.yaw:={c['ANGULAR']}",
        "-p", f"enable_button:={c['ENABLE_BUTTON']}", "-p", "require_enable_button:=true"])
    children = (joy, teleop)

    stop = {"flag": False}

    def _stop(*_):
        stop["flag"] = True
    # 배경(&)으로 띄우면 SIGINT 가 '무시'로 물려받아짐 → 직접 받아야 브링업 정지(SIGINT) 때 노드를 정리하고 끝남
    signal.signal(signal.SIGINT, _stop)
    signal.signal(signal.SIGTERM, _stop)

    log(f"시작 — 조이스틱 {mac} · 직진 {c['LINEAR']} m/s · 회전 {c['ANGULAR']} rad/s · L1(버튼 {c['ENABLE_BUTTON']}) 누른 채 왼쪽 스틱"
        f" · ROS 도메인 {os.environ.get('ROS_DOMAIN_ID', '?')}")
    yielding = False
    connected = None
    pad = None                  # 지금 붙어 있는 조이스틱 이름
    pad_gone_at = None          # 조이스틱이 떨어진 시각(노드 멈추기 유예)
    last_bt_check = 0.0
    last_connect_try = time.monotonic() - retry + 5     # 시작 5초 뒤 첫 시도
    connector = None

    while not stop["flag"]:
        now = time.monotonic()
        manual = None if a.no_yield else manual_joyaml()
        if manual:
            if not yielding:
                log(f"손으로 띄운 joyaml 이 돌고 있음(pid {manual}) → 자동 조이스틱은 비켜 줌(겹치지 않게)")
                for ch in children:
                    ch.stop()
                yielding = True
            time.sleep(1.0)
            continue
        if yielding:
            log("joyaml 이 끝남 → 자동 조이스틱 다시 이어받음")
            yielding = False

        name = gamepad_present()
        if name and not pad:
            log(f"조이스틱 장치 감지: {name} → 조작 노드 켬")
        elif pad and not name:
            log(f"조이스틱 장치 떨어짐 → {GONE_GRACE_SEC:g}초 안에 다시 안 붙으면 조작 노드 멈춤")
            pad_gone_at = now
        pad = name
        if pad:
            pad_gone_at = None
            for ch in children:
                if not ch.alive():
                    if ch.p is not None:
                        log(f"⚠ {ch.name} 꺼짐(코드 {ch.p.returncode}) → 다시 켬(최소 {RESTART_GAP:g}초 간격)")
                        ch.p = None
                    if now - ch.last_start >= RESTART_GAP:
                        ch.start()
        elif any(ch.alive() for ch in children) and (pad_gone_at is None or now - pad_gone_at >= GONE_GRACE_SEC):
            log("조이스틱 없음 → 조작 노드 멈춤(CPU 아끼기). 조이스틱이 붙으면 다시 켬")
            for ch in children:
                ch.stop()

        if connector is not None and connector.poll() is not None:
            connector = None                    # 끝난 연결 시도 회수(좀비 방지)
        if now - last_bt_check >= BT_CHECK_SEC:
            last_bt_check = now
            st = bt_connected(mac)
            if st != connected:
                log("조이스틱 블루투스 연결됨 — L1 을 누른 채 왼쪽 스틱으로 조작" if st
                    else ("조이스틱 연결 안 됨 — 조이스틱의 PS 버튼을 누르면 연결됩니다" if connected is None
                          else "조이스틱 블루투스 끊김(꺼짐·거리) — PS 버튼을 누르면 다시 연결"))
                connected = st
            if not st and now - last_connect_try >= retry and connector is None:
                last_connect_try = now
                connector = subprocess.Popen(["timeout", "15", "bluetoothctl", "connect", mac],
                                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        time.sleep(0.5)

    for ch in children:
        ch.stop()
    if connector is not None and connector.poll() is None:
        connector.terminate()
    log("종료 — 조이스틱 노드 정리")
    return 0


if __name__ == "__main__":
    sys.exit(main())
