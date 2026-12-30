#!/usr/bin/env python3
# =========================================================================
# lights_node.py — 주행 상태에 따라 전조등·후미등 자동 켜기 (자율주행·조이스틱 똑같이)
#
#   전조등(물리 핀 15): 움직이는 동안 켬(멈추고 HEAD_HOLD_SEC 뒤 끔) · HEAD_MODE=always 면 계속 켬
#   후미등(물리 핀 18): 후진하는 동안 켬(끝나고 TAIL_HOLD_SEC 뒤 끔)
#   평소 레벨은 config/relay.conf(전조등·후미등 LOW → 켜면 HIGH).
#   전자석 잠금(물리 핀 22 좌측·13 우측, relay.conf 평소 레벨 = 잠금 · 반대 = 해제, 12-08 확인: LOW 잠금·HIGH 해제):
#     배송 관리(delivery.py)가 bus/lock_cmd.json 에 '해제' 지시를 2초마다 새로 쓰는 동안만 해제
#     (호출한 과에서 물품 싣기 대기 · 목적지에서 수령 확인 대기). 그 밖엔 전부 잠금.
#     지시가 오래됐거나(서버 멈춤) 로봇이 움직이면 잠금. 실제 상태는 bus/lock_state.json 과 /lights/state 로 알림.
#     LOCK_CONTROL=off 면 늘 잠금(평소 레벨 유지만).
#
#   무엇을 보고 판단하나(모두 모터 드라이버 roboteq 로 들어가는 명령):
#     /cmd_vel      Nav2 주행 · 막혔을 때 후진(backup) · 도착 후 방향 정렬(return_home_watcher)
#     /cmd_vel_joy  조이스틱(joyaml) — 모터 드라이버처럼 조이스틱을 우선
#     /odom         바퀴로 잰 실제 움직임(명령이 끊겨도 아직 움직이는 중이면 켜 둠)
#   → 결과를 /lights/state (std_msgs/String, JSON) 로도 알린다.
#
#   실행: 부팅 때 scripts/boot_bringup.sh(agv-bringup 서비스)가 함께 띄움 — 브링업과 같이 켜지고 꺼짐
#         상태·끄기·켜기: ./scripts/lights.sh status|stop|start|restart|log
#         설정: config/relay.conf (장치별 평소 레벨, 잠금장치 유지, 전조등 방식, 유지 시간)
#   시험(핀 안 건드림): python3 scripts/lights_node.py --dry-run [--lock-cmd /다른/폴더/lock_cmd.json]
# =========================================================================
import argparse
import json
import os
import signal
import sys
import time
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from gpio_relay import CONF, find, idle_high, level, read_conf  # noqa: E402  (핀 배치·설정을 한 곳에서)

import rclpy  # noqa: E402
from geometry_msgs.msg import Twist  # noqa: E402
from nav_msgs.msg import Odometry  # noqa: E402
from rclpy.node import Node  # noqa: E402
from rclpy.qos import (DurabilityPolicy, QoSProfile, ReliabilityPolicy,  # noqa: E402
                       qos_profile_sensor_data)
from std_msgs.msg import String  # noqa: E402

HEAD = find("전조등")      # (번호, 물리 핀 15, 이름, …)
TAIL = find("후미등")      # (번호, 물리 핀 18, 이름, …)
LOCK_L = find("좌측")      # 물리 핀 22 — 전자석(평소 레벨 = 잠금)
LOCK_R = find("우측")      # 물리 핀 13

CMD_FRESH = 0.5     # 명령이 이 초 안에 왔으면 '지금 명령' (모터 드라이버 joy_timeout 과 같음)
ODOM_FRESH = 0.5
V_CMD = 0.005       # 명령: 이보다 크면 움직임(m/s)
W_CMD = 0.01        # rad/s
V_ODOM = 0.02       # 실제(바퀴): 잡음 여유
W_ODOM = 0.05
RETRY_SEC = 5.0     # 핀을 못 열면(다른 프로그램이 사용 중) 이 간격으로 다시 시도
LOCK_POLL = 0.25    # 잠금 지시 파일 읽는 간격(초)
LOCK_STATE_BEAT = 2.0   # 실제 잠금 상태 파일(lock_state.json)을 이 간격으로 새로 씀(살아 있다는 표시)
DEFAULT_LOCK_CMD = "/mnt/ssd/cart_ros2/src/llm_package/bus/lock_cmd.json"


def log(msg):
    print(f"[lights {time.strftime('%m-%d %H:%M:%S')}] {msg}", flush=True)


def truthy(v):
    return str(v).strip().lower() in ("1", "true", "yes", "on")


class Outputs:
    """전조등·후미등 핀(+ 전자석 잠금 핀). 처음엔 모두 평소 레벨(잠금장치는 잠금). dry_run 이면 핀을 건드리지 않고 기록만"""

    def __init__(self, idle, hold_locks, dry_run):
        self.dry = dry_run
        self.idle = idle                                  # {핀: 평소 HIGH 인가}
        self.pins = [HEAD, TAIL] + ([LOCK_L, LOCK_R] if hold_locks else [])
        self.G = None
        self.ok = dry_run
        self.last_try = 0.0
        self.err_shown = None

    def _lv(self, G, pin, active):
        return G.HIGH if level(self.idle[pin], active) == "HIGH" else G.LOW

    def try_open(self):
        if self.ok:
            return True
        now = time.monotonic()
        if now - self.last_try < RETRY_SEC:
            return False
        self.last_try = now
        try:
            import Jetson.GPIO as GPIO
            GPIO.setwarnings(False)
            GPIO.setmode(GPIO.BOARD)
            try:
                for dev in self.pins:
                    GPIO.setup(dev[1], GPIO.OUT, initial=self._lv(GPIO, dev[1], False))   # 모두 평소 레벨로 시작
            except Exception:
                GPIO.cleanup()
                raise
            self.G = GPIO
            self.ok = True
            log("핀 열림: " + " · ".join(f"{d[2]} {d[1]}번 평소 {level(self.idle[d[1]], False)}" for d in self.pins)
                + (" (잠금장치 = 잠금으로 시작)" if len(self.pins) > 2 else ""))
            return True
        except Exception as exc:
            msg = str(exc)
            if msg != self.err_shown:       # 같은 오류는 한 번만 기록
                hint = " — 릴레이 시험(gpio_relay.py)이 핀을 쓰는 중이면 그걸 끝내면 자동으로 이어감" \
                    if "busy" in msg.lower() or getattr(exc, "errno", None) == 16 else ""
                log(f"⚠ 핀을 열 수 없음: {msg}{hint} ({RETRY_SEC:g}초마다 다시 시도)")
                self.err_shown = msg
            return False

    def write(self, dev, on):
        if self.dry or not self.ok:
            return
        try:
            self.G.output(dev[1], self._lv(self.G, dev[1], on))
        except Exception as exc:
            log(f"⚠ {dev[2]} 출력 실패: {exc} → 핀 다시 열기")
            self.close()

    def close(self):
        G, self.G = self.G, None
        self.ok = self.dry
        if G is None:
            return
        for dev in self.pins:                      # 모두 평소 레벨로 되돌리고 놓음
            try:
                G.output(dev[1], self._lv(G, dev[1], False))
            except Exception:
                pass
        try:
            G.cleanup()
        except Exception:
            pass


class Lights(Node):
    def __init__(self, conf, dry_run, lock_cmd=None):
        super().__init__("lights_node")
        self.head_mode = conf.get("HEAD_MODE", "moving").strip().lower()
        self.head_in_rev = truthy(conf.get("HEAD_IN_REVERSE", "1"))
        self.head_hold = float(conf.get("HEAD_HOLD_SEC", "3"))
        self.tail_hold = float(conf.get("TAIL_HOLD_SEC", "1"))
        # 전자석 잠금(배송 따라 자동)
        self.lock_auto = conf.get("LOCK_CONTROL", "delivery").strip().lower() == "delivery"
        self.lock_cmd = Path(lock_cmd or conf.get("LOCK_CMD_FILE", DEFAULT_LOCK_CMD))
        self.lock_state_file = self.lock_cmd.with_name("lock_state.json")
        # 시험(--dry-run)인데 지시 파일을 따로 안 줬으면 진짜 상태 파일은 건드리지 않음
        self.write_state = self.lock_auto and (not dry_run or bool(lock_cmd))
        self.lock_fresh = float(conf.get("LOCK_CMD_FRESH_SEC", "10"))
        self.unlock_still = float(conf.get("LOCK_UNLOCK_STILL_SEC", "1"))
        sides = conf.get("LOCK_UNLOCK_SIDES", "both").strip().lower()
        self.unlock_devs = [d for d, side in ((LOCK_L, "left"), (LOCK_R, "right")) if sides in ("both", side)] \
            or [LOCK_L, LOCK_R]
        hold_locks = self.lock_auto or truthy(conf.get("HOLD_LOCKS_IDLE", "1"))
        self.out = Outputs(idle_high(conf), hold_locks, dry_run)
        self.has_locks = hold_locks
        self.unlocked = None            # 지금 전자석 해제 상태(None = 아직 안 씀)
        self.lock_why = "-"
        self.lock_want = (False, "시작")
        self.last_lock_poll = -1e9
        self.last_lock_state = -1e9
        self.still_since = time.monotonic()
        self.lock_err = None
        self.cmd = (0.0, 0.0, -1e9)     # (v, w, 받은 시각)
        self.joy = (0.0, 0.0, -1e9)
        self.odom = (0.0, 0.0, -1e9)
        self.head = self.tail = None    # 지금 출력 상태(None = 아직 안 씀)
        self.head_until = self.tail_until = 0.0
        self.reason = "-"
        self.create_subscription(Twist, "/cmd_vel", lambda m: self._twist("cmd", m), qos_profile_sensor_data)
        self.create_subscription(Twist, "/cmd_vel_joy", lambda m: self._twist("joy", m), qos_profile_sensor_data)
        self.create_subscription(Odometry, "/odom", self._odom, qos_profile_sensor_data)
        latched = QoSProfile(depth=1, reliability=ReliabilityPolicy.RELIABLE, durability=DurabilityPolicy.TRANSIENT_LOCAL)
        self.pub = self.create_publisher(String, "/lights/state", latched)
        self.last_pub = 0.0
        self.create_timer(0.1, self.update)
        log(f"시작{' (시험: 핀 안 건드림)' if dry_run else ''} — 전조등 {self.head_mode}"
            f"{'' if self.head_in_rev else ' · 후진 중엔 끔'} · 유지 {self.head_hold:g}초 / 후미등 후진 · 유지 {self.tail_hold:g}초"
            f" · 설정 {CONF}")
        if self.lock_auto:
            log(f"전자석: 배송 따라 자동(해제 = {'·'.join(d[2] for d in self.unlock_devs)}) · 지시 {self.lock_cmd}"
                f" · {self.lock_fresh:g}초 넘은 지시는 무시 · 움직이면 잠금")
        elif hold_locks:
            log("전자석: 늘 잠금(LOCK_CONTROL=off)")

    def _twist(self, which, m):
        setattr(self, which, (m.linear.x, m.angular.z, time.monotonic()))

    def _odom(self, m):
        self.odom = (m.twist.twist.linear.x, m.twist.twist.angular.z, time.monotonic())

    def judge(self, now):
        """(움직임, 후진, 이유)"""
        if now - self.joy[2] < CMD_FRESH:          # 모터 드라이버처럼 조이스틱 우선
            v, w, src = self.joy[0], self.joy[1], "조이스틱"
        elif now - self.cmd[2] < CMD_FRESH:
            v, w, src = self.cmd[0], self.cmd[1], "자율주행"
        else:
            v = w = 0.0
            src = None
        ov, ow = (self.odom[0], self.odom[1]) if now - self.odom[2] < ODOM_FRESH else (0.0, 0.0)
        cmd_move = abs(v) > V_CMD or abs(w) > W_CMD
        odom_move = abs(ov) > V_ODOM or abs(ow) > W_ODOM
        reversing = (cmd_move and v < -V_CMD) or (not cmd_move and ov < -V_ODOM)
        if cmd_move:
            kind = "후진" if v < -V_CMD else ("전진" if v > V_CMD else "제자리 회전")
            why = f"{src} {kind} v={v:+.2f} w={w:+.2f}"
        elif odom_move:
            why = f"바퀴 움직임 v={ov:+.2f} w={ow:+.2f}"
        else:
            why = "정지"
        return cmd_move or odom_move, reversing, why

    def read_lock_cmd(self):
        """배송 관리의 지시 → (해제할까, 이유). 없거나·깨졌거나·오래됐으면 잠금"""
        if not self.lock_auto:
            return False, "늘 잠금 설정(LOCK_CONTROL=off)"
        try:
            d = json.loads(self.lock_cmd.read_text(encoding="utf-8"))
            self.lock_err = None
        except FileNotFoundError:
            return False, "배송 지시 없음"
        except (OSError, ValueError) as exc:
            if str(exc) != self.lock_err:
                log(f"⚠ 잠금 지시 파일 읽기 실패: {exc} → 잠금")
                self.lock_err = str(exc)
            return False, "지시 파일 읽기 실패"
        reason = str(d.get("reason") or "")
        if not d.get("unlock"):
            return False, reason or "잠금 지시"
        try:
            age = time.time() - float(d.get("ts", 0))
        except (TypeError, ValueError):
            age = 1e9
        if age > self.lock_fresh or age < -5:
            return False, f"해제 지시가 오래됨({age:.0f}초) — 배송 서버가 멈췄나?"
        return True, reason or "해제 지시"

    def update_lock(self, now, moving, opened_now):
        if not self.has_locks:
            return
        if moving:
            self.still_since = None
        elif self.still_since is None:
            self.still_since = now
        if now - self.last_lock_poll >= LOCK_POLL:
            self.last_lock_poll = now
            self.lock_want = self.read_lock_cmd()
        want, why = self.lock_want
        unlock = False
        if want:
            if self.still_since is None:
                why = f"{why} — 하지만 움직이는 중이라 잠금"
            elif now - self.still_since < self.unlock_still:
                why = f"{why} — 멈춘 뒤 {self.unlock_still:g}초 기다리는 중(잠금)"
            else:
                unlock = True
        if opened_now or unlock != self.unlocked:
            for dev in (LOCK_L, LOCK_R):
                self.out.write(dev, unlock and dev in self.unlock_devs)
            if unlock != self.unlocked:
                log(f"전자석 {'🔓해제' if unlock else '🔒잠금'}  ({why})")
            self.unlocked = unlock
            self.lock_why = why
            self.write_lock_state()
        elif why != self.lock_why:
            self.lock_why = why
            self.write_lock_state()
        elif now - self.last_lock_state >= LOCK_STATE_BEAT:
            self.write_lock_state()

    def write_lock_state(self):
        """실제 잠금 상태 → bus/lock_state.json (배송 화면이 읽음). 실패해도 잠금 동작엔 영향 없음"""
        self.last_lock_state = time.monotonic()
        if not self.write_state:
            return
        st = {"locked": not self.unlocked, "why": self.lock_why, "gpio": self.out.ok and not self.out.dry,
              "dry_run": self.out.dry, "ts": time.time()}
        try:
            tmp = self.lock_state_file.with_suffix(".json.tmp")
            tmp.write_text(json.dumps(st, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, self.lock_state_file)
        except OSError:
            pass

    def update(self):
        now = time.monotonic()
        moving, reversing, why = self.judge(now)
        if moving:
            self.reason = why
        if moving and (self.head_in_rev or not reversing):
            self.head_until = now + self.head_hold
        elif reversing and not self.head_in_rev:
            self.head_until = 0.0
        if reversing:
            self.tail_until = now + self.tail_hold
        head = self.head_mode == "always" or now < self.head_until
        tail = now < self.tail_until
        opened_now = (not self.out.ok) and self.out.try_open()
        self.update_lock(now, moving, opened_now)
        if opened_now or head != self.head or tail != self.tail:
            self.out.write(HEAD, head)
            self.out.write(TAIL, tail)
            if head != self.head or tail != self.tail:
                log(f"전조등 {'●켜짐' if head else '○꺼짐'} · 후미등 {'●켜짐' if tail else '○꺼짐'}  ({why if moving else '정지 · 유지 시간 끝' if self.head is not None else '시작'})")
            self.head, self.tail = head, tail
            self.publish(why)
        elif now - self.last_pub > 1.0:
            self.publish(why)

    def publish(self, why):
        self.last_pub = time.monotonic()
        self.pub.publish(String(data=json.dumps(
            {"head": bool(self.head), "tail": bool(self.tail), "why": why, "gpio": self.out.ok and not self.out.dry,
             "dry_run": self.out.dry, "locked": (not self.unlocked) if self.has_locks else None,
             "lock_why": self.lock_why}, ensure_ascii=False)))


def main():
    ap = argparse.ArgumentParser(description="전조등·후미등 자동 제어(움직이면 전조등, 후진하면 후미등)")
    ap.add_argument("--dry-run", action="store_true", help="핀을 건드리지 않고 판단만 기록")
    ap.add_argument("--lock-cmd", help="잠금 지시 파일(기본: relay.conf 의 LOCK_CMD_FILE) — 시험용")
    a = ap.parse_args()
    conf = read_conf()
    rclpy.init()
    node = Lights(conf, a.dry_run, a.lock_cmd)

    def _stop(*_):
        raise KeyboardInterrupt
    # Ctrl+C(SIGINT)도 직접 받는다 — 배경(&)으로 띄우면 SIGINT 가 '무시'로 물려받아져 rclpy 가 종료하지 않음
    #   (브링업 서비스 정지 = SIGINT → 이게 없으면 20초 뒤 강제 종료돼 핀을 평소 레벨로 못 되돌림)
    signal.signal(signal.SIGINT, _stop)
    signal.signal(signal.SIGTERM, _stop)
    try:
        rclpy.spin(node)
    except KeyboardInterrupt:
        pass
    finally:
        node.out.close()
        log("종료 — 전조등·후미등 끔" + (" · 잠금 핀 놓음 → 아무도 안 잡은 상태(전자석이 약하게 잠길 수 있음 — 조명 노드를 다시 켜 주세요)" if node.has_locks and not node.out.dry else ""))
        if node.write_state:
            try:                     # 배송 화면이 '잠김'으로 잘못 보지 않게 상태 파일을 '모름'으로
                node.lock_state_file.unlink()
            except OSError:
                pass
        try:
            node.destroy_node()
            rclpy.shutdown()
        except Exception:
            pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
