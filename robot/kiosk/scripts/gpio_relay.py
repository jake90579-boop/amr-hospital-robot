#!/usr/bin/env python3
# =========================================================================
# gpio_relay.py — GPIO → 릴레이 신호 시험 (Jetson AGX Xavier 40핀 헤더, 물리 핀 번호)
#
#   핀 배치(물리 핀 = Jetson.GPIO BOARD 모드):  15 전조등 · 18 후미등 · 22 좌측 잠금장치 · 13 우측 잠금장치
#   평소 레벨(config/relay.conf, 2026-12-05 사용자 지정): 전조등·후미등 평소 LOW(켜면 HIGH) · 잠금장치 평소 LOW = 전자석 잠금(작동 HIGH = 해제, 12-08 확인)
#
#   사용법(sudo 필요 없음 — 계정이 gpio 그룹):
#     python3 scripts/gpio_relay.py                 메뉴로 하나씩 바꾸기(시작·끝은 모두 평소 레벨)
#     python3 scripts/gpio_relay.py test            네 개를 차례로 1초씩 바꿨다 되돌리기
#     python3 scripts/gpio_relay.py pulse 좌측 0.5   좌측 잠금장치를 0.5초만 작동(HIGH = 해제) 후 평소(LOW = 잠금)로
#     python3 scripts/gpio_relay.py on 전조등        켜 두었다가 Enter 를 누르면 평소로
#     python3 scripts/gpio_relay.py --list          핀 배치·평소 레벨만 보기(핀을 건드리지 않음)
#   옵션:
#     --lock-max 10    잠금장치를 작동시킨 채 두면 이 초가 지나 평소로 되돌림(과열 방지). 0 = 안 되돌림
#   ※ 자동 조명(lights_node.py, 부팅 때 브링업과 함께 켜짐)이 핀을 쓰고 있으면 시작할 때 끌지 물어본다.
#   ※ 프로그램이 끝나면 핀 제어가 풀린다 → 계속 유지하려면 메뉴나 on 을 띄워 두거나 자동 조명(잠금장치 평소 LOW = 잠금 유지)을 켠다.
# =========================================================================
import argparse
import os
import signal
import sys
import threading
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONF = os.path.join(ROOT, "config", "relay.conf")     # 평소 레벨·자동 조명 설정(lights_node.py 와 같이 씀)

DEVICES = [
    # (번호, 물리 핀, 이름, 종류, 다른 이름들)
    (1, 15, "전조등", "light", ("전조등", "헤드", "head", "front")),
    (2, 18, "후미등", "light", ("후미등", "테일", "tail", "rear")),
    (3, 22, "좌측 잠금장치", "lock", ("좌측", "왼쪽", "좌측잠금", "left", "lock_l")),
    (4, 13, "우측 잠금장치", "lock", ("우측", "오른쪽", "우측잠금", "right", "lock_r")),
]
IDLE_KEY = {15: "HEAD_IDLE", 18: "TAIL_IDLE", 22: "LOCK_LEFT_IDLE", 13: "LOCK_RIGHT_IDLE"}
DEFAULT_IDLE = {15: "LOW", 18: "LOW", 22: "LOW", 13: "LOW"}   # 설정 파일이 없을 때(잠금장치: 12-08 확인 LOW = 잠금)


def read_conf(path=CONF):
    """KEY=VALUE 설정 읽기(# 주석 무시). 파일이 없으면 빈 dict"""
    out = {}
    try:
        with open(path, encoding="utf-8") as f:
            for line in f:
                line = line.split("#", 1)[0].strip()
                if "=" in line:
                    k, v = line.split("=", 1)
                    out[k.strip()] = v.strip()
    except OSError:
        pass
    return out


def idle_high(conf=None):
    """{물리 핀: 평소 레벨이 HIGH 인가}"""
    conf = read_conf() if conf is None else conf
    return {pin: str(conf.get(key, DEFAULT_IDLE[pin])).strip().upper() in ("HIGH", "H", "1")
            for pin, key in IDLE_KEY.items()}


def level(idle_is_high, active):
    """평소/작동 → 'HIGH'/'LOW' (작동하면 평소의 반대)"""
    return "HIGH" if idle_is_high != bool(active) else "LOW"


def word(dev, active):
    return ("켜짐" if active else "꺼짐") if dev[3] == "light" else ("작동" if active else "평소")


def find(word_):
    w = str(word_).strip().lower().replace(" ", "")
    for d in DEVICES:
        if w == str(d[0]) or w == str(d[1]) or w == d[2].replace(" ", "") or w in d[4]:
            return d
    return None


class Relays:
    def __init__(self, idle, lock_max):
        import Jetson.GPIO as GPIO          # 여기서 불러야 --list 는 라이브러리 없이도 됨
        self.G = GPIO
        self.idle = idle
        self.lock_max = lock_max
        self.state = {d[1]: False for d in DEVICES}     # False = 평소
        self.timers = {}
        self.lock = threading.Lock()
        GPIO.setwarnings(False)
        GPIO.setmode(GPIO.BOARD)
        try:
            for d in DEVICES:
                GPIO.setup(d[1], GPIO.OUT, initial=self._lv(d[1], False))   # 시작은 모두 평소 레벨
        except Exception:
            GPIO.cleanup()          # 일부만 잡힌 핀도 놓아야 다시 시도할 수 있음
            raise

    def _lv(self, pin, active):
        return self.G.HIGH if level(self.idle[pin], active) == "HIGH" else self.G.LOW

    def set(self, dev, on, quiet=False):
        num, pin, name, kind, _ = dev
        with self.lock:
            self.G.output(pin, self._lv(pin, on))
            self.state[pin] = on
            t = self.timers.pop(pin, None)
            if t:
                t.cancel()
            if on and kind == "lock" and self.lock_max > 0:
                t = threading.Timer(self.lock_max, self._auto_off, args=(dev,))
                t.daemon = True
                t.start()
                self.timers[pin] = t
        if not quiet:
            extra = f"  ({self.lock_max:g}초 뒤 평소로 되돌림)" if on and kind == "lock" and self.lock_max > 0 else ""
            print(f"  {name}(핀 {pin}) → {level(self.idle[pin], on)} ({word(dev, on)}){extra}", flush=True)

    def _auto_off(self, dev):
        if self.state.get(dev[1]):
            self.set(dev, False, quiet=True)
            print(f"\n  ⏱ {dev[2]}(핀 {dev[1]}) {self.lock_max:g}초 지나 평소({level(self.idle[dev[1]], False)})로 되돌렸습니다\n> ",
                  end="", flush=True)

    def pulse(self, dev, sec):
        pin = dev[1]
        print(f"  {dev[2]}(핀 {pin}) {level(self.idle[pin], True)} {sec:g}초 → {level(self.idle[pin], False)}", flush=True)
        self.set(dev, True, quiet=True)
        time.sleep(sec)
        self.set(dev, False, quiet=True)
        print("  → 평소로 되돌렸습니다", flush=True)

    def all_off(self):
        for d in DEVICES:
            self.set(d, False, quiet=True)

    def close(self):
        for t in list(self.timers.values()):
            t.cancel()
        try:
            self.all_off()
        finally:
            self.G.cleanup()


HOLDERS = {b"gpio_relay.py": "릴레이 시험(이 스크립트)", b"lights_node.py": "자동 조명(전조등·후미등·잠금장치 평소 유지)"}


def other_runs():
    """핀을 쥐고 있을 수 있는 다른 실행: [(pid, 터미널, 이름)] — 이 스크립트의 이전 실행·자동 조명"""
    me, out = os.getpid(), []
    for p in os.listdir("/proc"):
        if not p.isdigit() or int(p) == me:
            continue
        try:
            with open(f"/proc/{p}/cmdline", "rb") as f:
                args = f.read().split(b"\0")
        except OSError:
            continue
        if not args or b"python" not in os.path.basename(args[0]):
            continue
        for key, label in HOLDERS.items():
            if any(a.endswith(key) for a in args[1:]):
                try:
                    tty = os.readlink(f"/proc/{p}/fd/0")
                except OSError:
                    tty = "?"
                out.append((int(p), tty, label))
    return out


def is_busy(exc):
    return getattr(exc, "errno", None) == 16 or "busy" in str(exc).lower()


def stop_runs(runs, wait=5.0):
    """Ctrl+C 와 같은 신호 → 그쪽이 평소 레벨로 되돌리고 핀을 놓음. 다 끝났으면 True"""
    for pid, *_ in runs:
        try:
            os.kill(pid, signal.SIGINT)
        except ProcessLookupError:
            pass
    end = time.time() + wait
    while time.time() < end:
        if not any(os.path.exists(f"/proc/{pid}") for pid, *_ in runs):
            return True
        time.sleep(0.2)
    return False


def open_relays(a, idle):
    """핀 열기. 이전 실행·자동 조명이 쥐고 있으면(busy) 알려 주고, 물어본 뒤 끄고 다시 연다"""
    try:
        return Relays(idle, a.lock_max)
    except Exception as exc:
        if not is_busy(exc):
            print(f"GPIO 를 열 수 없습니다: {exc}\n(계정이 gpio 그룹인지 확인: groups)")
            return None
        runs = other_runs()
        if not runs:
            print(f"GPIO 핀을 다른 프로그램이 쓰고 있습니다: {exc}\n"
                  "(이 스크립트가 아닌 다른 프로그램 — 'sudo cat /sys/kernel/debug/gpio' 로 확인)")
            return None
        print("핀을 쥐고 있는 실행이 있습니다:")
        for pid, tty, label in runs:
            print(f"  {label}  pid {pid}  터미널 {tty}")
        if any(label.startswith("자동 조명") for *_, label in runs):
            print("  (자동 조명을 끄면 시험이 끝난 뒤 './scripts/lights.sh start' 또는 재부팅으로 다시 켜야 합니다)")
        pids = " ".join(str(p) for p, *_ in runs)
        if not (sys.stdin.isatty() and input("그 실행을 끄고 다시 열까요? [y/N] ").strip().lower() in ("y", "yes", "예", "네")):
            print(f"그대로 둡니다. 메뉴는 그 터미널에서 q, 자동 조명은 './scripts/lights.sh stop' — 또는:  kill -INT {pids}")
            return None
        if not stop_runs(runs):
            print(f"끝나지 않습니다:  kill {pids}  후 다시 실행하세요")
            return None
        try:
            return Relays(idle, a.lock_max)
        except Exception as exc2:
            print(f"GPIO 를 열 수 없습니다: {exc2}")
            return None


def show_list(idle):
    print(f"평소 레벨 설정: {CONF}")
    for num, pin, name, kind, al in DEVICES:
        print(f"  {num}) 물리 핀 {pin:2d}  {name:<8} 평소 {level(idle[pin], False):<4} · {'켜면' if kind == 'light' else '작동'} "
              f"{level(idle[pin], True):<4} (부르는 이름: {', '.join(al[:3])})")


def menu(r):
    help_text = ("  명령: 1~4 = 바꾸기(평소 ↔ 반대) · p3 = 3번을 0.5초만(p3 2 = 2초) · a = 모두 평소로 · "
                 "t = 차례로 1초씩 · q = 끝(모두 평소로)")
    print(help_text)
    while True:
        print("  " + " | ".join(f"{d[0]}) {d[2]} {level(r.idle[d[1]], r.state[d[1]])}"
                               f"{'●' if r.state[d[1]] else ''}" for d in DEVICES))
        try:
            cmd = input("> ").strip().lower()
        except EOFError:
            cmd = "q"
        if cmd in ("q", "quit", "exit", "끝"):
            return
        if cmd == "a":
            r.all_off()
            print("  모두 평소 레벨로 되돌렸습니다")
        elif cmd == "t":
            run_test(r)
        elif cmd.startswith("p"):
            parts = cmd[1:].split()
            dev = find(parts[0]) if parts else None
            if not dev:
                print("  예: p3  또는  p4 1.5")
                continue
            try:
                sec = float(parts[1]) if len(parts) > 1 else 0.5
            except ValueError:
                sec = 0.5
            r.pulse(dev, max(0.05, min(sec, 10.0)))
        elif find(cmd):
            dev = find(cmd)
            r.set(dev, not r.state[dev[1]])
        elif cmd:
            print(help_text)


def run_test(r, sec=1.0):
    print("  차례로 시험합니다(각 1초)")
    for d in DEVICES:
        r.pulse(d, sec)
        time.sleep(0.3)
    print("  시험 끝")


def main():
    ap = argparse.ArgumentParser(description="GPIO 릴레이 신호 시험(15 전조등 · 18 후미등 · 22 좌측 잠금 · 13 우측 잠금)")
    ap.add_argument("cmd", nargs="?", default="menu", help="menu(기본) · test · pulse · on")
    ap.add_argument("device", nargs="?", help="장치(전조등·후미등·좌측·우측 또는 1~4)")
    ap.add_argument("seconds", nargs="?", type=float, default=0.5, help="pulse 시간(초)")
    ap.add_argument("--lock-max", type=float, default=10.0, help="잠금장치 작동 후 평소로 자동 되돌림(초), 0 = 안 함")
    ap.add_argument("--list", action="store_true", help="핀 배치·평소 레벨만 보기(핀을 건드리지 않음)")
    a = ap.parse_args()
    idle = idle_high()
    if a.list:
        show_list(idle)
        return 0
    dev = None
    if a.cmd in ("pulse", "on"):
        dev = find(a.device or "")
        if not dev:
            print(f"장치를 적어 주세요: {', '.join(d[2] for d in DEVICES)} (또는 1~4)")
            return 1
    elif a.cmd not in ("menu", "test"):
        print("명령: menu · test · pulse <장치> [초] · on <장치>   (자세히: --help)")
        return 1
    r = open_relays(a, idle)
    if r is None:
        return 1
    print("GPIO 릴레이 시험 — 물리 핀 기준 · 시작 상태 = 평소 레벨("
          + " · ".join(f"{d[2]} {level(idle[d[1]], False)}" for d in DEVICES) + ")")
    try:
        if a.cmd == "menu":
            menu(r)
        elif a.cmd == "test":
            run_test(r)
        elif a.cmd == "pulse":
            r.pulse(dev, max(0.05, min(a.seconds, 10.0)))
        elif a.cmd == "on":
            r.set(dev, True)
            input("  Enter 를 누르면 평소로 되돌립니다… ")
    except KeyboardInterrupt:
        print("\n  Ctrl+C")
    finally:
        r.close()
        print("모두 평소 레벨로 되돌리고 종료했습니다.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
