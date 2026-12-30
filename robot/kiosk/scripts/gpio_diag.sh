#!/usr/bin/env bash
# gpio_diag.sh — 릴레이 핀(물리 15·18·22·13)이 젯슨에서 GPIO 로 설정돼 있는지 확인(읽기만, 출력 안 바꿈)
#   사용법: sudo ./scripts/gpio_diag.sh
#   보는 것: 핀 기능(GPIO / PWM 등 특수 기능), 입력·출력 차단(tristate), 풀업·풀다운 — 부트로더 설정이라 관리자 권한 필요
#            + 지금 각 핀이 실제로 내보내는 값(out hi/lo)
#   결과는 화면과 logs/gpio_diag_<시각>.txt 에 함께 남김(Claude 가 바로 읽을 수 있게)
[ "$(id -u)" = 0 ] || { echo "관리자 권한이 필요합니다: sudo $0"; exit 1; }
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/logs/gpio_diag_$(date +%m%d_%H%M%S).txt"
mkdir -p "$ROOT/logs"
exec > >(tee "$OUT") 2>&1
mount | grep -q debugfs || mount -t debugfs none /sys/kernel/debug 2>/dev/null
PAT='(pn1|ph0|pq1|pr0)($|[^0-9])'
echo "시각: $(date '+%F %T')"
echo "대상: 핀15=PN.01(전조등) 핀18=PH.00(후미등) 핀22=PQ.01(좌측 잠금) 핀13=PR.00(우측 잠금)"
for f in /sys/kernel/debug/pinctrl/2430000.pinmux/pinmux-pins \
         /sys/kernel/debug/pinctrl/2430000.pinmux/pinconf-groups \
         /sys/kernel/debug/pinctrl/2430000.pinmux/pingroups \
         /sys/kernel/debug/tegra_pinctrl_reg; do
  [ -r "$f" ] || { echo "== $f (없음)"; continue; }
  echo "== $f"
  grep -iE -A3 "$PAT" "$f" | head -40
done
echo "== GPIO 라인 사용 현황·지금 값(조명 노드가 켜져 있으면 out hi/lo 가 보임)"
grep -iE "PN\.01|PH\.00|PQ\.01|PR\.00" /sys/kernel/debug/gpio 2>/dev/null | head -8
echo "== PWM 사용 현황(핀 13·15·18 은 PWM 겸용)"
cat /sys/kernel/debug/pwm 2>/dev/null | head -20
sync
[ -n "${SUDO_USER:-}" ] && chown "$SUDO_USER": "$OUT"
echo "(저장: $OUT)"
