#!/usr/bin/env python3
"""
build_zh_pinyin.py — 키오스크 화상 키보드(중국어 병음 입력)용 사전 만들기 → src/js/data/zh_pinyin.json

  사용법(TTS 가상환경에 pypinyin·jieba 가 있음 — MeloTTS 중국어 처리용):
    /mnt/ssd/cart_ros2/src/tts_package/tts/.venv/bin/python3 scripts/build_zh_pinyin.py

  만드는 것(2026-12-21):
    · c: 음절(성조 없음, ü=v) → 글자들(자주 쓰는 순). 글자는 GB2312(간체 상용 6763자) 안에서만.
         여러 발음 글자는 첫 발음에 원래 빈도, 나머지 발음엔 낮춘 빈도(예: 行 = xing 앞쪽, hang 뒤쪽).
    · w: "병음키\t단어" 줄들(자주 쓰는 순) — jieba 사전의 2~4글자 단어 상위 WORDS_MAX 개.
         병음키 = 단어 병음을 이어 붙인 것(beijing → 北京). 발음은 pypinyin 의 단어 단위 판단(多音字 문맥 반영).
    · r: 전체 글자를 자주 쓰는 순으로 이은 문자열(음절을 다 치기 전 'x' 같은 머리글자 후보 순서용).
  빈도 출처: jieba 0.42 dict.txt(단어 빈도). 글자 빈도 = 한 글자 항목 빈도 + 그 글자가 든 단어 빈도의 10%.
"""
import json
import os
import sys
from collections import defaultdict

import jieba
from pypinyin import Style, lazy_pinyin, pinyin

WORDS_MAX = int(os.environ.get("ZH_WORDS_MAX", "40000"))
# 병원 키오스크라 자주 칠 말은 앞으로(일반 신문 빈도에선 yiyuan → 亿元 이 医院 보다 앞)
BOOST = set("""医院 挂号 内科 外科 妇产科 妇科 产科 儿科 眼科 皮肤科 牙科 口腔科 骨科 神经科 急诊 药房 收费 缴费 预约 初诊 复诊
病人 患者 医生 护士 大夫 检查 化验 抽血 拍片 住院 门诊 科室 卫生间 厕所 洗手间 电梯 出口 入口 楼梯 名字 姓名 护照 电话 手机
头痛 头疼 头晕 发烧 发热 咳嗽 感冒 流感 鼻涕 喉咙 嗓子 胸痛 胸闷 腹痛 肚子 胃痛 恶心 呕吐 腹泻 拉肚子 便秘 过敏 皮疹
疼痛 牙疼 牙痛 眼睛 耳朵 鼻子 皮肤 骨折 扭伤 受伤 出血 怀孕 月经 失眠 高血压 糖尿病 呼吸 困难 不舒服 难受 哪里 在哪""".split())
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src", "js", "data", "zh_pinyin.json")


def gb(c):
    try:
        c.encode("gb2312")
        return "\u4e00" <= c <= "\u9fff"
    except UnicodeEncodeError:
        return False


def py_key(w):
    return [r.replace("ü", "v").lower() for r in lazy_pinyin(w, style=Style.NORMAL)]


def main():
    words = []                                   # (정렬 점수, 단어, 원래 빈도)
    cf = defaultdict(float)                      # 글자 빈도(전체 순위용)
    single = defaultdict(float)                  # 한 글자 항목 빈도
    with open(os.path.join(os.path.dirname(jieba.__file__), "dict.txt"), encoding="utf-8") as f:
        for line in f:
            p = line.split()
            if len(p) < 2:
                continue
            w, n = p[0], float(p[1])
            if not all(gb(c) for c in w):
                continue
            if len(w) == 1:
                cf[w] += n
                single[w] += n
            else:
                for c in set(w):
                    cf[c] += n * 0.1
                if 2 <= len(w) <= 4:
                    words.append((n * (1000 if w in BOOST else 1), w, n))
    # 글자별 '발음' 빈도 = 단어 속에서 그 발음으로 쓰인 빈도(pypinyin 단어 단위 판단).
    #  여러 발음 글자의 드문 발음이 글자 자체 빈도로 앞에 오던 문제(能 → xiong 1순위) 대신 실제 쓰임으로 순위.
    keys = {}
    rf = defaultdict(float)
    for _, w, n in words:
        ps = py_key(w)
        if len(ps) != len(w) or not all(r.isalpha() for r in ps):
            continue
        keys[w] = "".join(ps)
        for c, r in zip(w, ps):
            rf[(c, r)] += n
    # GB2312 상용자 중 사전에 없던 글자도 넣는다(빈도 1)
    for b1 in range(0xB0, 0xF8):
        for b2 in range(0xA1, 0xFF):
            try:
                c = bytes([b1, b2]).decode("gb2312")
            except UnicodeDecodeError:
                continue
            if gb(c) and c not in cf:
                cf[c] = 1.0

    syl = defaultdict(list)                      # 음절 → [(점수, 글자)]
    for c, n in cf.items():
        reads = pinyin(c, style=Style.NORMAL, heteronym=True)[0]
        seen = set()
        for i, r in enumerate(reads):
            r = r.replace("ü", "v").lower()
            if not r.isalpha() or r in seen:
                continue
            seen.add(r)
            # 첫(대표) 발음 = 한 글자 빈도 + 단어 속 쓰임 · 나머지 발음 = 단어 속 쓰임만(없으면 맨 뒤)
            score = rf.get((c, r), 0.0) + (single.get(c, 0.0) if i == 0 else 0.0)
            if score <= 0:
                score = (n + 1) * (1e-3 if i == 0 else 1e-6)
            syl[r].append((score, c))
    c_out = {s: "".join(c for _, c in sorted(v, key=lambda x: -x[0])) for s, v in sorted(syl.items())}

    words.sort(key=lambda x: -x[0])
    w_lines, seen = [], set()
    for _, w, _n in words:
        if len(w_lines) >= WORDS_MAX:
            break
        if w in seen or w not in keys:
            continue
        seen.add(w)
        w_lines.append(f"{keys[w]}\t{w}")

    rank = "".join(c for c, _ in sorted(cf.items(), key=lambda x: -x[1]))
    data = {"v": 1, "src": "jieba 0.42 dict.txt + pypinyin 0.50 (build_zh_pinyin.py)", "c": c_out,
            "w": "\n".join(w_lines), "r": rank}
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    print(f"음절 {len(c_out)}개 · 글자 {len(rank)}자 · 단어 {len(w_lines)}개 → {os.path.relpath(OUT)} "
          f"({os.path.getsize(OUT) / 1024:.0f} KB)")
    for s in ("wo", "de", "di", "xing", "hang", "zhang", "xiong", "xu", "lv", "yi"):
        print(f"  {s}: {c_out.get(s, '')[:12]}")
    for k in ("beijing", "yiyuan", "toutong", "fashao", "dazhe"):
        print(f"  {k}: {[l.split(chr(9))[1] for l in w_lines if l.startswith(k + chr(9))][:5]}")


if __name__ == "__main__":
    sys.exit(main())
