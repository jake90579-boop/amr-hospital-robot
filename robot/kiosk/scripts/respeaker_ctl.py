#!/usr/bin/env python3
# respeaker_ctl.py — reSpeaker XVF3800 장치 내부 제어(USB 제어 전송) — 스피커 앰프·마이크 음소거 핀 읽기/쓰기
#
#   사용법:  python3 scripts/respeaker_ctl.py status        핀 상태 읽기(앰프 X0D31, 마이크 음소거 X0D30 …)
#            python3 scripts/respeaker_ctl.py amp-on        스피커 앰프 켜기(X0D31 = 0)
#            python3 scripts/respeaker_ctl.py version       펌웨어 버전 읽기(읽기만 — 아래 명령 번호 확인용)
#            python3 scripts/respeaker_ctl.py reboot        칩 재부팅(지금 상태와 관계없이) → 다시 연결·마이크 상태·앰프 확인
#            python3 scripts/respeaker_ctl.py fix           마이크가 '비정상 125' 일 때만 칩 재부팅(최대 2번). 종료 코드 0/2/1 = 정상/비정상/없음
#   근거: Seeed 위키 GPIO 표 "X0D31 Output — Amplifier enable (low = enabled)", "X0D30 — Mute LED + mic mute (high = mute)"
#         명령: GPO 리소스 20 · 읽기 cmd 0(0x80 표시) · 쓰기 cmd 1 [핀, 값]. 제어 전송 bRequest 0, wValue=cmd, wIndex=resid,
#         읽기 응답 첫 바이트 = 상태(0=성공).
#         재부팅(2026-12-21): XMOS XVF3800 명령표 REBOOT "Set to any value to reboot the chip and reset all parameters to default"
#         (쓰기 전용 uint8 1개). 번호는 Seeed 파이썬 SDK 표 REBOOT (48, 7) · VERSION (48, 0, 3) — 한 곳 출처라 재부팅 전에
#         같은 리소스의 VERSION 읽기가 성공해야만 보낸다.
#   2026-11-15: 소리 데이터는 장치까지 가는데(장치 에코 제거 채널 반응) 스피커가 무음 — 앰프 핀 확인용으로 작성.
#   2026-12-21: 켜질 때 가끔 '비정상 125µs' 로 잡히는 문제 — USB 리셋(11-15)은 효과 없고 허브는 포트별 전원 차단 불가(12-09)라
#         손으로 다시 꽂는 것 대신 칩 자체 재부팅을 시험하려고 version/reboot/fix 추가. 재부팅하면 USB 에서 잠깐 빠졌다 다시 붙으므로
#         그동안 녹음·음성 재생은 실패한다(사용 중이 아닐 때 실행).
#   USB 장치 파일 쓰기 권한이 필요(없으면 sudo, 또는 한 번만 sudo ./scripts/install_respeaker_usb_access.sh — 장치 권한 규칙).
#   fix 는 /run/lock/respeaker_fix.lock 으로 부팅 단계(root)·키오스크(운영 중 감시)가 동시에 재부팅하지 않게 한다(12-21).
import ctypes, fcntl, glob, os, struct, subprocess, sys, time

VID = 0x2886
GPO_RESID, GPO_READ, GPO_WRITE = 20, 0, 1
APP_RESID, APP_VERSION, APP_REBOOT = 48, 0, 7
CHECK = os.path.join(os.path.dirname(os.path.abspath(__file__)), "respeaker_check.sh")
FIX_LOCK = "/run/lock/respeaker_fix.lock"
# 읽기 값 6개 = 핀 번호 순서(2026-11-15 확인: X0D11·X0D33 을 켜 보니 0번·4번 값이 바뀜). 읽기 길이 5 로 하면 상태 66(길이 오류)
PINS = ["X0D11", "X0D30(마이크 음소거·빨간 LED, 1=음소거)", "X0D31(스피커 앰프, 0=켜짐)", "X0D32", "X0D33(LED 전원, 1=켜짐)", "X0D39"]


class CtrlTransfer(ctypes.Structure):
    _fields_ = [("bRequestType", ctypes.c_uint8), ("bRequest", ctypes.c_uint8), ("wValue", ctypes.c_uint16),
                ("wIndex", ctypes.c_uint16), ("wLength", ctypes.c_uint16), ("timeout", ctypes.c_uint32),
                ("data", ctypes.c_void_p)]


USBDEVFS_CONTROL = (3 << 30) | (ctypes.sizeof(CtrlTransfer) << 16) | (ord("U") << 8) | 0


def find_dev():
    """→ (장치 파일, 장치 번호) 또는 (None, None). 장치 번호는 다시 연결될 때마다 바뀐다"""
    for d in glob.glob("/sys/bus/usb/devices/*"):
        try:
            if int(open(f"{d}/idVendor").read(), 16) == VID and "reSpeaker" in open(f"{d}/product").read():
                bus, dev = int(open(f"{d}/busnum").read()), int(open(f"{d}/devnum").read())
                return "/dev/bus/usb/%03d/%03d" % (bus, dev), dev
        except (OSError, ValueError):
            continue
    return None, None


def find_node():
    return find_dev()[0]


def ctrl(fd, req_type, wvalue, windex, buf):
    b = ctypes.create_string_buffer(bytes(buf), len(buf))
    ct = CtrlTransfer(req_type, 0, wvalue, windex, len(buf), 1000, ctypes.cast(b, ctypes.c_void_p))
    n = fcntl.ioctl(fd, USBDEVFS_CONTROL, ct)
    return b.raw[:n] if req_type & 0x80 else n


def read_gpo(fd, n=6):
    """→ (상태, 값 목록). 상태 0 = 성공, 64 = 다시 시도, 66 = 길이 오류 — 0 이 아니면 값은 의미 없음"""
    for _ in range(3):
        r = ctrl(fd, 0xC0, 0x80 | GPO_READ, GPO_RESID, b"\0" * (n + 1))
        if r[0] != 64:
            break
        time.sleep(0.05)
    return r[0], list(r[1:])


def read_version(fd):
    """→ (상태, [주, 부, 수정]). 상태 0 = 성공"""
    for _ in range(3):
        r = ctrl(fd, 0xC0, 0x80 | APP_VERSION, APP_RESID, b"\0" * 4)
        if r[0] != 64:
            break
        time.sleep(0.05)
    return r[0], list(r[1:4])


def mic_state():
    """respeaker_check.sh 판정 → (종료 코드 0=정상 2=비정상 1=없음, 글)"""
    r = subprocess.run([CHECK], capture_output=True, text=True)
    return r.returncode, ((r.stdout.strip().splitlines() or ["?"])[-1])


def open_dev(node):
    try:
        return os.open(node, os.O_RDWR)
    except PermissionError:
        print(f"권한 없음: {node} — sudo 로 실행하거나 한 번만 sudo ./scripts/install_respeaker_usb_access.sh(장치 권한 규칙)")
        return None


def amp_check():
    """재부팅 뒤 설정이 기본값으로 돌아가므로 앰프 핀 확인 — 꺼져 있으면 켠다(audio_selftest.py 와 같은 처리)"""
    node, _ = find_dev()
    fd = open_dev(node) if node else None
    if fd is None:
        return
    try:
        st, vals = read_gpo(fd)
        if st != 0:
            print(f"  · 앰프 핀 읽기 실패(상태 {st})"); return
        if vals[2]:
            ctrl(fd, 0x40, GPO_WRITE, GPO_RESID, bytes([31, 0]))
            print("  · 앰프 꺼져 있음(X0D31=1) → 켜기 보냄")
        else:
            print("  · 앰프 켜짐(X0D31=0)")
    except OSError as e:
        print(f"  · 앰프 확인 오류: {e}")
    finally:
        os.close(fd)


def reboot_chip():
    """칩 재부팅 → 다시 연결될 때까지 기다린 뒤 마이크 상태. 반환: 0/2/1 = 정상/비정상/없음, 3 권한, 4 번호 확인 실패, 5 재연결 안 됨"""
    node, devnum = find_dev()
    if not node:
        print("reSpeaker 없음"); return 1
    fd = open_dev(node)
    if fd is None:
        return 3
    try:
        st, ver = read_version(fd)
        if st != 0 or not any(ver):
            print(f"  · 펌웨어 버전 읽기 실패(상태 {st}, 값 {ver}) → 명령 번호가 다를 수 있어 재부팅 명령을 보내지 않음")
            return 4
        print(f"  · 펌웨어 {ver[0]}.{ver[1]}.{ver[2]} · 장치번호 {devnum} → 칩 재부팅 명령 보냄")
        try:
            ctrl(fd, 0x40, APP_REBOOT, APP_RESID, bytes([1]))
        except OSError as e:
            print(f"  · 명령 직후 응답 없음({e.strerror}) — 재부팅으로 끊긴 것일 수 있음, 계속 확인")
    finally:
        os.close(fd)
    t0, gone = time.time(), False
    while time.time() - t0 < 25:
        n2, d2 = find_dev()
        if n2 is None:
            gone = True
        elif d2 != devnum:
            print(f"  · {time.time() - t0:.1f}초 뒤 다시 연결됨(장치번호 {devnum} → {d2})")
            break
        time.sleep(0.3)
    else:
        print("  · 25초 안에 다시 연결되지 않음 — 허브 A-1 에서 다시 꽂아 주세요" if gone
              else "  · 장치가 끊기지 않음 — 재부팅 명령이 듣지 않은 것으로 보임")
        return 5
    time.sleep(2)   # 사운드 드라이버가 새 장치에 붙을 시간
    rc, txt = mic_state()
    print(f"  · 재부팅 뒤 마이크 상태: {txt}")
    if rc != 1:
        amp_check()
    return rc


def fix_lock():
    """부팅 단계(root)와 키오스크(robot)가 동시에 재부팅하지 않게 하는 잠금. 다른 쪽이 복구 중이면 끝날 때까지 기다린다.
    잠금 파일은 /run/lock(재부팅 때 비워짐). 남이 만든 파일을 O_CREAT 로 열면 거부될 수 있어(fs.protected_regular) 먼저 그냥 연다."""
    for flags in (os.O_RDONLY, os.O_RDONLY | os.O_CREAT):
        try:
            fd = os.open(FIX_LOCK, flags, 0o644)
            fcntl.flock(fd, fcntl.LOCK_EX)
            return fd
        except FileNotFoundError:
            continue
        except OSError:
            return None
    return None


def fix():
    lk = fix_lock()      # 프로세스가 끝나면 자동으로 풀림
    rc, txt = mic_state()
    print(f"[respeaker] 지금 상태: {txt}")
    if rc != 2:
        return rc
    for n in (1, 2):
        print(f"[respeaker] 비정상 → 칩 재부팅 {n}/2")
        rc = reboot_chip()
        if rc == 0:
            print("[respeaker] 복구됨"); return 0
        if rc != 2:
            break
    print("[respeaker] ⚠ 칩 재부팅으로 복구되지 않음 → 허브 A-1 에서 손으로 뽑았다 다시 꽂아 주세요")
    return rc


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else "status"
    if cmd == "reboot":
        rc = reboot_chip()
        print({0: "결과: 정상", 2: "결과: 아직 비정상", 1: "결과: 장치 없음"}.get(rc, f"결과: 실패(코드 {rc})"))
        return rc
    if cmd == "fix":
        return fix()
    node = find_node()
    if not node:
        print("reSpeaker 없음"); return 1
    fd = open_dev(node)
    if fd is None:
        return 3
    try:
        if cmd == "version":
            st, ver = read_version(fd)
            if st != 0:
                print(f"버전 읽기 실패: 상태 바이트 {st} (0=성공) · 값 {ver}"); return 4
            print(f"펌웨어 버전 {ver[0]}.{ver[1]}.{ver[2]} (상태 0=성공) — 명령 번호(리소스 {APP_RESID}) 맞음")
            return 0
        if cmd == "amp-on":
            st, before = read_gpo(fd)
            if st != 0:
                print(f"  · 바꾸기 전 앰프 핀 읽기 실패(상태 {st})")
            else:
                print(f"  · 바꾸기 전 앰프 핀 X0D31 = {before[2]} ({'꺼짐 ← 무음 원인' if before[2] else '켜짐'})")
            ctrl(fd, 0x40, GPO_WRITE, GPO_RESID, bytes([31, 0]))
            print("  · 스피커 앰프 켜기(X0D31=0) 보냄")
        st, vals = read_gpo(fd)
        if st != 0:
            print(f"핀 읽기 실패: 상태 바이트 {st} (0=성공) — 값을 믿을 수 없음"); return 4
        print(f"상태 바이트 {st} (0=성공) · 출력 핀 값 {vals}")
        for name, v in zip(PINS, vals):
            print(f"  {name}: {v}")
        return 0
    finally:
        os.close(fd)


if __name__ == "__main__":
    sys.exit(main())
