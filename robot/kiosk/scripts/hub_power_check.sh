#!/usr/bin/env bash
# =========================================================================
# hub_power_check.sh — reSpeaker 가 꽂힌 USB 허브가 '포트별 전원 차단'을 하는지 확인·시험 (2026-12-09)
#
#   왜: reSpeaker 가 부팅 때 비정상(125µs)으로 잡히면 녹음이 0.1초 만에 멈춘다. 손으로 뽑았다 꽂으면 낫지만
#       소프트웨어 USB 재인식은 효과가 없었다(11-15). 허브가 그 포트의 전원을 끊었다 켤 수 있으면
#       부팅 뒤 자동으로 '다시 꽂기'를 할 수 있다 → 이 스크립트로 가능한지 본다.
#
#   사용법(관리자 권한 필요):
#     sudo ./scripts/hub_power_check.sh          확인만 — reSpeaker 위치, 허브가 알리는 전원 제어 방식, 포트 상태
#     sudo ./scripts/hub_power_check.sh test     시험 — reSpeaker 포트 전원을 몇 초 끊었다 다시 켬(불빛 확인 질문)
#     sudo ./scripts/hub_power_check.sh cycle    복구용 — 질문 없이 끊었다 켬. 마이크가 '비정상 125'일 때
#                                                이걸로 '정상 500'이 되면 자동화 가능(가장 확실한 시험)
#          ./scripts/hub_power_check.sh paths    (권한 불필요) 찾은 장치·허브·포트만 표시
#
#   · 방식: 허브에 USB 표준 명령(포트 전원 끄기/켜기, uhubctl 과 같은 방식)을 직접 보낸다. 설치할 것 없음.
#     (이 커널 5.10 에는 포트별 'disable' 항목이 없다.) USB3 허브는 USB2·USB3 쪽이 한 포트의 전원을
#     같이 쓰므로 두 쪽(짝 포트)을 함께 끈다.
#   · 시험 중 약 10초 동안 마이크·로봇 음성이 꺼진다. 다시 잡히면 스피커 볼륨을 원래 값으로 맞춘다.
#   · reSpeaker 포트만 건드린다. 같은 허브의 다른 포트(와이파이 동글 = 지금 핫스팟 연결 · 블루투스 ·
#     무선 수신기)는 건드리지 않는다.
#   · 도중에 SSH 가 끊기거나 Ctrl+C 를 눌러도 전원은 반드시 다시 켠다(HUP 무시 + 끝날 때 켜기).
#   · 결과는 logs/hub_power_check_날짜시각.log 에도 남는다.
# =========================================================================
set -u
MODE="${1:-info}"
HOLD="${HOLD_SEC:-4}"                       # 전원을 끊어 두는 시간(초)
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CARD="C16K6Ch"                              # reSpeaker ALSA 카드 이름

case "$MODE" in info|test|cycle|paths) ;; *)
  echo "사용법: sudo $0 [info|test|cycle]   (권한 없이: $0 paths)"; exit 1 ;;
esac

# ── reSpeaker · 허브 · 포트 찾기(sysfs, 권한 불필요) ─────────────────────────
find_respeaker() {
  local d
  for d in /sys/bus/usb/devices/*; do
    [ -f "$d/idVendor" ] || continue
    [ "$(cat "$d/idVendor")" = 2886 ] || continue
    grep -qi respeaker "$d/product" 2>/dev/null && { basename "$d"; return 0; }
  done
  return 1
}
DEV="$(find_respeaker)" || { echo "reSpeaker 를 찾지 못했습니다 — USB 연결을 확인하세요."; exit 1; }
case "$DEV" in
  *.*) HUB="${DEV%.*}"; PORT="${DEV##*.}" ;;          # 예: 1-4.4.1 → 허브 1-4.4 · 포트 1
  *)   HUB="usb${DEV%%-*}"; PORT="${DEV#*-}" ;;        # 젯슨 본체에 바로 꽂힘 → 루트 허브
esac
HUBDIR="$(readlink -f "/sys/bus/usb/devices/$HUB")"
PORTDIR="$(ls -d "$HUBDIR"/*:1.0/*-port"$PORT" 2>/dev/null | head -1)"
node_of() { printf '/dev/bus/usb/%03d/%03d' "$(cat "$1/busnum")" "$(cat "$1/devnum")"; }
# 허브 한 줄 정보: 장치파일|포트|속도(Mb/s)|이름
SPECS=("$(node_of "$HUBDIR")|$PORT|$(cat "$HUBDIR/speed")|$(basename "$HUBDIR")")
PEER_TXT="없음"
if [ -n "$PORTDIR" ] && [ -e "$PORTDIR/peer" ]; then        # USB3 허브의 짝(같은 실제 포트의 USB3 쪽)
  pp="$(readlink -f "$PORTDIR/peer")"
  phub="$(dirname "$(dirname "$pp")")"
  pport="${pp##*-port}"
  SPECS+=("$(node_of "$phub")|$pport|$(cat "$phub/speed")|$(basename "$phub")")
  PEER_TXT="$(basename "$phub") 포트 $pport"
fi
HUB_NAME="$(cat "$HUBDIR/manufacturer" 2>/dev/null) $(cat "$HUBDIR/product" 2>/dev/null) ($(cat "$HUBDIR/idVendor"):$(cat "$HUBDIR/idProduct"))"

show_paths() {
  echo "reSpeaker : $DEV ($(cat "/sys/bus/usb/devices/$DEV/product" 2>/dev/null))"
  echo "허브      : $(basename "$HUBDIR") · $HUB_NAME · 포트 $PORT"
  echo "USB3 짝   : $PEER_TXT"
  local p d
  for p in 1 2 3 4 5 6 7; do
    case "$HUB" in usb*) d="/sys/bus/usb/devices/${HUB#usb}-$p" ;; *) d="/sys/bus/usb/devices/$HUB.$p" ;; esac
    [ -d "$d" ] || continue
    echo "  같은 허브 포트 $p: $(cat "$d/product" 2>/dev/null || echo '?')$([ "$p" = "$PORT" ] && echo '   ← 이 포트만 시험')"
  done
}
if [ "$MODE" = paths ]; then show_paths; exit 0; fi

if [ "$(id -u)" != 0 ]; then echo "관리자 권한이 필요합니다: sudo $0 $MODE"; exit 1; fi
LOG="$ROOT/logs/hub_power_check_$(date +%Y%m%d_%H%M%S).log"
mkdir -p "$ROOT/logs"
trap '' HUP PIPE                              # SSH 가 끊겨도 끝까지(전원 다시 켜기) 진행 — tee 보다 먼저
exec > >(tee -a "$LOG") 2>&1

echo "==== hub_power_check $MODE · $(date '+%F %T') ===="
show_paths
mic_state() { "$ROOT/scripts/respeaker_check.sh" 2>/dev/null | tail -1; }
echo "마이크 상태: $(mic_state)"
echo

# ── 허브에 USB 명령 보내기(파이썬, usbfs 직접) ─────────────────────────────
PY=$(cat <<'PYEOF'
import ctypes, fcntl, os, select, sys, time

class CT(ctypes.Structure):          # struct usbdevfs_ctrltransfer
    _fields_ = [("bRequestType", ctypes.c_uint8), ("bRequest", ctypes.c_uint8),
                ("wValue", ctypes.c_uint16), ("wIndex", ctypes.c_uint16),
                ("wLength", ctypes.c_uint16), ("timeout", ctypes.c_uint32),
                ("data", ctypes.c_void_p)]
IOC = (3 << 30) | (ctypes.sizeof(CT) << 16) | (ord('U') << 8) | 0     # USBDEVFS_CONTROL

def ctrl(fd, rt, req, val, idx, length=0):
    buf = ctypes.create_string_buffer(max(length, 1))
    ct = CT(rt, req, val, idx, length, 2000, ctypes.cast(buf, ctypes.c_void_p).value)
    n = fcntl.ioctl(fd, IOC, ct)
    return buf.raw[:n] if length else b""

PSW = {0: "묶음(ganged) — 포트 하나만 따로 끌 수 없음",
       1: "포트별(individual) — 포트마다 따로 끌 수 있다고 알림",
       2: "없음 — 전원 차단 기능 없음", 3: "없음 — 전원 차단 기능 없음"}

class Hub:
    def __init__(self, spec):
        node, port, speed, name = spec.split("|")
        self.node, self.port, self.ss, self.name = node, int(port), int(speed) >= 5000, name
        self.fd = os.open(node, os.O_RDWR)
    def chars(self):
        d = ctrl(self.fd, 0xA0, 6, (0x2A if self.ss else 0x29) << 8, 0, 12 if self.ss else 15)
        return d[2], d[3] | (d[4] << 8)            # 포트 수, wHubCharacteristics
    def status(self):
        d = ctrl(self.fd, 0xA3, 0, 0, self.port, 4)
        st = d[0] | (d[1] << 8)
        return bool(st & (0x0200 if self.ss else 0x0100)), bool(st & 1)   # 전원, 연결
    def power(self, on):                           # SET/CLEAR_FEATURE(PORT_POWER=8)
        ctrl(self.fd, 0x23, 3 if on else 1, 8, self.port)
    def label(self):
        return f"{self.name}({'USB3' if self.ss else 'USB2'}) 포트 {self.port}"

def say(*a):                         # 화면이 끊겨도(출력 실패) 멈추지 않게 — 전원 다시 켜기가 우선
    try:
        print(*a, flush=True)
    except Exception:
        pass

mode, hold, devpath, resfile = sys.argv[1], float(sys.argv[2]), sys.argv[3], sys.argv[4]
hubs = [Hub(s) for s in sys.argv[5:]]
res = {}
for i, h in enumerate(hubs):
    try:
        n, wc = h.chars()
        say(f"[허브] {h.label()} · 포트 {n}개 · wHubCharacteristics=0x{wc:04x} → 전원 제어: {PSW[wc & 3]}")
        if i == 0:
            res["PSW"] = wc & 3
    except Exception as e:
        say(f"[허브] {h.label()} · 설명 정보 읽기 실패: {e}")
    try:
        pw, conn = h.status()
        say(f"        지금 포트 상태: 전원 {'켜짐' if pw else '꺼짐'} · 장치 {'연결됨' if conn else '없음'}")
    except Exception as e:
        say(f"        포트 상태 읽기 실패: {e}")

if mode in ("test", "cycle"):
    say(f"\n[시험] 전원 끄기 → {hold:g}초 유지 → 다시 켜기 (대상: {', '.join(h.label() for h in hubs)})")
    repower = 0
    led = ""
    try:
        for h in reversed(hubs):                  # USB3 짝 먼저, 그다음 USB2
            h.power(False)
        t0 = time.time()
        time.sleep(1.5)
        states = []
        for h in hubs:
            pw, conn = h.status()
            states.append(pw)
            say(f"        끈 뒤 {h.label()}: 전원 {'켜짐(안 꺼짐!)' if pw else '꺼짐'} · 장치 {'연결됨' if conn else '없음'}")
        res["OFF_ACCEPTED"] = int(not any(states))
        res["GONE"] = int(not os.path.exists(devpath))
        say(f"        리눅스에서 reSpeaker: {'사라짐' if res['GONE'] else '그대로 있음'}")
        if mode == "test" and sys.stdin.isatty():
            say("\n  ▶ 지금 reSpeaker 의 불빛(LED)이 꺼졌나요?")
            say("    y = 꺼짐   ·   n = 그대로 켜져 있음   ·   Enter = 모름/불빛 없음   (20초 안에)")
            r, _, _ = select.select([sys.stdin], [], [], 20)
            led = sys.stdin.readline().strip().lower()[:1] if r else ""
        while time.time() - t0 < hold:            # 끈 채로 유지 — 리눅스가 다시 켜면 다시 끈다
            time.sleep(0.5)
            for h in hubs:
                pw, _ = h.status()
                if pw:
                    repower += 1
                    h.power(False)
    finally:
        for h in hubs:                            # 무슨 일이 있어도 다시 켠다
            try:
                h.power(True)
            except Exception as e:
                say(f"  ⚠ {h.label()} 다시 켜기 실패: {e} — reSpeaker 를 손으로 다시 꽂아 주세요")
        say("        전원 다시 켬")
    res["LED"] = led or "?"
    res["REPOWER"] = repower
    if repower:
        say(f"        (유지 중 리눅스/허브가 전원을 {repower}번 다시 켜서 다시 끔)")

with open(resfile, "w") as f:
    for k, v in res.items():
        f.write(f"{k}={v}\n")
PYEOF
)

RES="$(mktemp)"
VOL="$(amixer -c "$CARD" sget PCM 2>/dev/null | grep -oE '[0-9]+%' | head -1)"
BEFORE="$(mic_state)"
if [ "$MODE" = test ] && [ -t 0 ]; then
  echo "시험 중 약 10초 동안 마이크·로봇 음성이 꺼집니다. 다른 포트(와이파이 등)는 건드리지 않습니다."
  read -r -p "진행할까요? [y/N] " a
  case "$a" in y|Y) ;; *) echo "취소"; rm -f "$RES"; exit 0 ;; esac
fi
python3 -u -c "$PY" "$MODE" "$HOLD" "/sys/bus/usb/devices/$DEV" "$RES" "${SPECS[@]}"
rc=$?
declare -A R=()
while IFS='=' read -r k v; do [ -n "$k" ] && R[$k]="$v"; done < "$RES"
rm -f "$RES"
[ $rc -eq 0 ] || echo "⚠ 허브 명령 중 오류(rc=$rc) — 위 메시지 확인"

if [ "$MODE" = info ]; then
  echo
  case "${R[PSW]:-}" in
    1) echo "판정: 허브는 '포트별 전원 차단'을 지원한다고 알립니다 → 실제로 끊기는지 'sudo $0 test' 로 확인하세요." ;;
    0) echo "판정: 묶음 방식 — reSpeaker 포트만 따로 끌 수 없습니다(다른 포트도 함께 꺼야 함 → 와이파이가 끊김)." ;;
    2|3) echo "판정: 이 허브는 전원 차단 기능이 없습니다." ;;
    *) echo "판정: 허브 정보를 읽지 못했습니다." ;;
  esac
  echo "기록: $LOG"
  [ -n "${SUDO_USER:-}" ] && chown "$SUDO_USER" "$LOG" 2>/dev/null
  exit 0
fi

# ── 다시 잡히기 기다리기 → 볼륨 복원 → 상태 ────────────────────────────────
echo
t=0
until [ -f "/sys/bus/usb/devices/$DEV/idVendor" ] && [ -e "/proc/asound/$CARD" ]; do
  sleep 0.5; t=$((t + 1))
  [ $t -ge 40 ] && break
done
if [ -e "/proc/asound/$CARD" ]; then
  echo "reSpeaker 다시 잡힘 (다시 켠 뒤 약 $((t / 2))초)"
  sleep 1
  if [ -n "$VOL" ]; then amixer -c "$CARD" -q sset PCM "$VOL" 2>/dev/null && echo "스피커 볼륨 복원: PCM $VOL"; fi
else
  echo "⚠ 20초가 지나도 reSpeaker 가 다시 잡히지 않음 — 허브 A-1 에서 손으로 다시 꽂아 주세요"
fi
AFTER="$(mic_state)"
echo "마이크 상태: 시험 전 [$BEFORE] → 시험 후 [$AFTER]"
echo

# ── 판정 ──────────────────────────────────────────────────────────────────
verdict=4
if [ "${R[PSW]:-}" != 1 ]; then
  echo "판정: ✗ 불가 — 허브가 포트별 전원 차단을 지원하지 않습니다(묶음/없음)."; verdict=3
elif [ "${R[OFF_ACCEPTED]:-0}" != 1 ]; then
  echo "판정: ✗ 불가 — 끄기 명령을 보냈지만 허브가 포트 전원을 끄지 않았습니다."; verdict=3
elif [ "${R[LED]:-?}" = n ]; then
  echo "판정: ✗ 불가 — 허브는 껐다고 하지만 불빛이 그대로 = 실제 전원선은 안 끊김(회로 없음)."; verdict=3
elif [[ "$BEFORE" == 비정상* ]] && [[ "$AFTER" == 정상* ]]; then
  echo "판정: ✓ 가능 — 비정상 → 정상으로 복구됨. 부팅 뒤 자동 복구로 쓸 수 있습니다."; verdict=0
elif [ "${R[LED]:-?}" = y ]; then
  echo "판정: ✓ 가능(불빛 꺼짐 확인) — 실제 전원이 끊깁니다. 부팅 뒤 자동 복구로 쓸 수 있습니다."; verdict=0
else
  echo "판정: △ 보류 — 장치는 끊겼다 다시 잡혔지만 실제 전원이 끊겼는지는 불빛으로 확인하지 못했습니다."
  echo "      다음에 마이크가 '비정상 125'일 때 'sudo $0 cycle' 로 '정상 500'이 되면 확실히 가능입니다."
fi
echo "기록: $LOG"
[ -n "${SUDO_USER:-}" ] && chown "$SUDO_USER" "$LOG" 2>/dev/null
exit $verdict
