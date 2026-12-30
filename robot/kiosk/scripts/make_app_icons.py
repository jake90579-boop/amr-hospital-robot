#!/usr/bin/env python3
# make_app_icons.py — 앱 아이콘(PNG) 만들기: 노트북·휴대폰 설치용 웹앱 + 로봇 화면 'AML' 실행 아이콘
#   사용법: python3 scripts/make_app_icons.py   → src/assets/app-icons/<이름>-<크기>.png
#   글자는 가운데 60% 안에 둔다(휴대폰이 둥글게 잘라도 안 잘리게 = maskable 안전 영역).
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).resolve().parents[1] / "src" / "assets" / "app-icons"
FONT = "/usr/share/fonts/opentype/noto/NotoSansCJK-Black.ttc"
ICONS = {
    # 이름: (배경색, 큰 글자, 작은 글자)
    "nurse": ("#1a854b", "간호", "관리"),
    "doctor": ("#2b6ca0", "의사", "진료"),
    "callboard": ("#6b4bb0", "호출", "대기실"),
    "delivery": ("#c8641c", "배송", "물품"),
    "aml-start": ("#1a854b", "시작", "AML"),
    "aml-stop": ("#c62828", "종료", "AML"),
    "aml-status": ("#4a5563", "상태", "AML"),
}


def font(size):
    return ImageFont.truetype(FONT, size, index=1)    # index 1 = KR


def make(name, bg, big, small, size):
    s = size * 4                                       # 크게 그려서 줄이면 글자가 매끈함
    im = Image.new("RGBA", (s, s), bg)
    d = ImageDraw.Draw(im)
    fb, fs = font(int(s * 0.30)), font(int(s * 0.13))
    bw = d.textbbox((0, 0), big, font=fb)
    sw = d.textbbox((0, 0), small, font=fs)
    gap = s * 0.02
    total = (bw[3] - bw[1]) + gap + (sw[3] - sw[1])
    y0 = (s - total) / 2
    d.text(((s - (sw[2] - sw[0])) / 2 - sw[0], y0 - sw[1]), small, font=fs, fill=(255, 255, 255, 215))
    d.text(((s - (bw[2] - bw[0])) / 2 - bw[0], y0 + (sw[3] - sw[1]) + gap - bw[1]), big, font=fb, fill="white")
    im = im.resize((size, size), Image.LANCZOS)
    im.save(OUT / f"{name}-{size}.png")


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for name, (bg, big, small) in ICONS.items():
        for size in (192, 512):
            make(name, bg, big, small, size)
    print("아이콘:", ", ".join(sorted(p.name for p in OUT.glob("*.png"))))


if __name__ == "__main__":
    main()
