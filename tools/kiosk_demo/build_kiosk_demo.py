#!/usr/bin/env python3
"""실제 키오스크 화면을 키오스크 체험판(site/kiosk/app/)으로 복사한다.

    python3 tools/kiosk_demo/build_kiosk_demo.py --src <키오스크 프로젝트>/src --out site/kiosk/app

화면 파일(HTML·CSS·JS·안내도)은 바꾸지 않고 그대로 복사한다. index.html 머리에 한 줄만 넣는다:
    <script src="../demo-bridge.js"></script>
이 스크립트가 화면의 서버 요청(/listen, /speak, /nav …)을 가로채 바깥 체험 페이지의 '브라우저 안 가짜 서버'
(site/kiosk/demo-server.js)로 보낸다. 그래서 로봇·마이크·스피커·환자 데이터 없이 화면이 실제와 똑같이 동작한다.

공개 저장소라 복사한 파일에 내부 주소나 개인 정보가 섞였는지 마지막에 검사하고, 걸리면 멈춘다.
"""
import argparse
import re
import shutil
import sys
from pathlib import Path

FILES = [
    "index.html",
    "css/tokens.css", "css/style.css", "css/theme.css", "css/vkeyboard.css", "css/kiosk.css", "css/staff.css",
    "js/app.js", "js/config.js", "js/hangul.js", "js/pinyin.js", "js/robotController.js", "js/vkeyboard.js",
    "js/recognizer/index.js", "js/recognizer/real.js",
    "js/data/locations.js", "js/data/guideRoute.js", "js/data/zh_pinyin.json",
    "js/utils/coordTransform.js",
    "assets/flat_map_guide.png",
]
BRIDGE = '<script src="../demo-bridge.js"></script>'
# 공개하면 안 되는 문자열(내부 주소, 키 이름이 값과 함께 쓰인 경우 등)
FORBIDDEN = [r"tail[0-9a-f]{6}\.ts\.net", r"\.ts\.net", r"192\.168\.\d+\.\d+", r"sk-[A-Za-z0-9]{16,}",
             r"@gmail\.com", r"ADMIN_PIN\s*=\s*['\"]\d", r"/home/[^/\s'\"]+/"]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--src", required=True, help="키오스크 프로젝트의 src 폴더")
    ap.add_argument("--out", required=True, help="체험판 화면 폴더(site/kiosk/app)")
    args = ap.parse_args()
    src, out = Path(args.src), Path(args.out)
    if out.exists():
        shutil.rmtree(out)
    for rel in FILES:
        s = src / rel
        if not s.is_file():
            sys.exit(f"없는 파일: {s}")
        d = out / rel
        d.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(s, d)

    html = (out / "index.html").read_text(encoding="utf-8")
    head = re.search(r"<meta charset=[^>]*>", html, re.I)
    if not head:
        sys.exit("index.html 에서 <meta charset> 을 못 찾음")
    html = html[: head.end()] + "\n  " + BRIDGE + html[head.end():]
    html = re.sub(r"<title>.*?</title>", "<title>키오스크 화면 (체험)</title>", html, count=1, flags=re.S)
    (out / "index.html").write_text(html, encoding="utf-8")

    bad = []
    for f in out.rglob("*"):
        if f.suffix in (".html", ".js", ".css", ".json"):
            text = f.read_text(encoding="utf-8", errors="ignore")
            for pat in FORBIDDEN:
                for m in re.finditer(pat, text):
                    bad.append(f"{f.relative_to(out)}: {m.group(0)}")
    if bad:
        shutil.rmtree(out)
        sys.exit("공개하면 안 되는 문자열 발견 — 복사 취소:\n  " + "\n  ".join(bad))
    size = sum(f.stat().st_size for f in out.rglob("*") if f.is_file())
    print(f"복사 {len(FILES)}개, {size / 1024:.0f} KB → {out}")


if __name__ == "__main__":
    main()
