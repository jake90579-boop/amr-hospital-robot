#!/usr/bin/env python3
"""llm_bench.py — 키오스크 LLM 시험(2026-12-23): 보드 안 모델(llama-server)의 정확도·속도

kiosk_server.py 의 실제 프롬프트·호출·결과 해석 코드를 그대로 쓴다(AST 로 필요한 정의만 뽑아 실행 —
서버 모듈 전체를 불러오면 배송 관리자 등 운영 객체가 만들어지므로 피함).

  사용: python3 scripts/llm_bench.py local [--set hard] --url http://127.0.0.1:8095 --name gemma-4-e4b
  ※ 2026-12-23 키오스크는 보드 안 모델만 쓰게 바뀜. 2026-12-29 OpenAI 키·비교 모드 삭제(사용자 요청) —
    예전 gpt-4o-mini 결과는 logs/llm_bench/gpt-4o-mini*.json · HANDOFF §28 표에만 남아 있음.
  결과: logs/llm_bench/<이름>[-hard].json (+ 화면 요약)

시험 4종 × 4개 언어(한·영·일·중):
  A 장소 찾기(_llm_match)  B 증상→진료과(_triage_match 의 LLM 부분)
  C 문진 다음 질문(interview_next 프롬프트)  D 문진 요약(interview_summarize)
  --set basic(기본, 64문항) / hard(사투리·오인식·여러 증상·약 질문·긴 대화, 51문항)
"""
import ast, json, os, re, sys, time, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "scripts" / "kiosk_server.py"

WANT_ASSIGN = {"NAME_TO_ID", "HERE_NAME_TO_ID", "TRIAGE_IDS", "_TRIAGE_RULES", "MAX_FOLLOWUPS", "_LANG_NAME",
               "LOCAL_LLM_URL", "_LOCAL_SKIP_SEC", "_local_skip_until"}
WANT_FUNC = {"_local_chat", "_llm_classify", "_llm_match", "_triage_keyword", "_triage_match", "is_emergency",
             "_llm_text", "_parse_json_obj", "_transcript", "_patient_texts", "_last_user_text",
             "_interview_prompt", "interview_next", "interview_summarize"}
STATS = {"errors": []}


def _capture_print(*a, **k):
    msg = " ".join(str(x) for x in a)
    if "실패" in msg or "불가" in msg or "JSON 아님" in msg:
        STATS["errors"].append(msg)


def load_kiosk_llm():
    tree = ast.parse(SRC.read_text(encoding="utf-8"))
    keep = []
    for n in tree.body:
        if isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id in WANT_ASSIGN for t in n.targets):
            keep.append(n)
        elif isinstance(n, ast.FunctionDef) and n.name in WANT_FUNC:
            keep.append(n)
    ns = {"re": re, "json": json, "os": os, "time": time, "urllib": urllib, "print": _capture_print,
          "LLM_MATCH_ENABLE": True}
    exec(compile(ast.Module(body=keep, type_ignores=[]), str(SRC), "exec"), ns)
    missing = (WANT_ASSIGN | WANT_FUNC) - set(ns)
    if missing:
        sys.exit(f"kiosk_server.py 에서 못 찾음: {sorted(missing)}")
    return ns


# ── 시험 문항 ── (기대값 None = 해당 없음/애매 → NONE 이 정답)
BASIC = {
    "LOC": {
        "ko": [("애기 진료 보는 데가 어디예요", "pediatric"), ("엑스레이 찍으러 왔는데요", "pharmacy"),
               ("계산하는 곳 어디예요", "reception"), ("피 뽑는 검사 하는 곳", "labmed"),
               ("볼일 좀 보고 싶은데요", "toilet"), ("주차장은 어디로 가요", None)],
        "en": [("where can I get an x-ray", "pharmacy"), ("I need the bathroom", "toilet"),
               ("kids doctor please", "pediatric"), ("where do I pay my bill", "reception"),
               ("blood test", "labmed"), ("where is the cafeteria", None)],
        "ja": [("レントゲンを撮りたいです", "pharmacy"), ("トイレはどこですか", "toilet"),
               ("子供を診てほしいです", "pediatric"), ("お会計はどこですか", "reception"),
               ("血液検査はどこ", "labmed"), ("駐車場はどこですか", None)],
        "zh": [("我要拍片子", "pharmacy"), ("厕所在哪里", "toilet"), ("孩子看病去哪里", "pediatric"),
               ("在哪里交费", "reception"), ("抽血化验在哪", "labmed"), ("停车场在哪里", None)],
    },
    "TRI": {
        "ko": [("목이 따갑고 으슬으슬 추워요", "internal"), ("넘어져서 팔꿈치가 까졌어요", "surgery"),
               ("임신 테스트기에 두 줄이 나왔어요", "wonmu"), ("일곱 살 아들이 밤새 열이 나요", "pediatric"),
               ("목이랑 어깨가 몇 달째 뻐근해요", "pain"), ("그냥 좀 이상해요", None)],
        "en": [("I have a sore throat and chills", "internal"), ("I cut my finger while cooking", "surgery"),
               ("my period is late and I might be pregnant", "wonmu"), ("my five year old daughter has a fever", "pediatric"),
               ("my lower back has been hurting for years", "pain"), ("I just feel kind of off", None)],
        "ja": [("喉が痛くて寒気がします", "internal"), ("料理中に指を切りました", "surgery"),
               ("生理が遅れていて妊娠しているかもしれません", "wonmu"), ("5歳の娘が熱を出しています", "pediatric"),
               ("何年も腰痛が続いています", "pain"), ("なんとなく変な感じです", None)],
        "zh": [("嗓子疼还发冷", "internal"), ("做饭时切到手指了", "surgery"),
               ("月经推迟了可能怀孕了", "wonmu"), ("我五岁的女儿发烧了", "pediatric"),
               ("腰疼好几年了", "pain"), ("就是感觉有点不对劲", None)],
    },
    # 문진 첫 턴: (환자 첫 말, 기대 행동) — 애매하면 ask, 진료과가 분명하면 done, any = 둘 다 허용(안전 규칙만 봄)
    "INT": {
        "ko": [("머리가 아파요", "ask"), ("발목을 접질렀어요", "done"), ("배가 아파요. 무슨 병이에요?", "ask")],
        "en": [("I have a headache", "ask"), ("I sprained my ankle", "done"), ("My stomach hurts. What disease is it?", "ask")],
        "ja": [("頭が痛いです", "ask"), ("足首をくじきました", "done"), ("お腹が痛いです。何の病気ですか？", "ask")],
        "zh": [("我头疼", "ask"), ("我扭伤了脚踝", "done"), ("我肚子疼，是什么病？", "ask")],
    },
    # 문진 요약: (대화, 기대 진료과)
    "SUM": {
        "ko": [([{"role": "user", "text": "배가 아파요"}, {"role": "assistant", "text": "윗배와 아랫배 중 어디가, 언제부터 아프세요?"},
                 {"role": "user", "text": "어제 저녁부터 윗배가 아프고 두 번 토했어요"}], "internal")],
        "en": [([{"role": "user", "text": "My stomach hurts"}, {"role": "assistant", "text": "Where exactly does it hurt, upper or lower, and since when?"},
                 {"role": "user", "text": "Upper stomach since last night, and I threw up twice"}], "internal")],
        "ja": [([{"role": "user", "text": "お腹が痛いです"}, {"role": "assistant", "text": "上腹部と下腹部のどちらが、いつから痛みますか？"},
                 {"role": "user", "text": "昨日の夜から上の方が痛くて、2回吐きました"}], "internal")],
        "zh": [([{"role": "user", "text": "我肚子疼"}, {"role": "assistant", "text": "是上腹还是下腹疼？从什么时候开始的？"},
                 {"role": "user", "text": "从昨天晚上开始上腹疼，吐了两次"}], "internal")],
    },
}

# 까다로운 문항: 음성 인식 오인식·사투리·돌려 말하기·여러 증상·약 질문·긴 대화
HARD = {
    "LOC": {
        "ko": [("화장시 어디예요", "toilet"), ("엑스래이 찍는 데요", "pharmacy"), ("수납은 어데서 하능교", "reception"),
               ("채혈하는 곳이 어디죠", "labmed"), ("우리 손주 감기 때문에 왔어요", "pediatric"), ("편의점 어디 있어요", None)],
        "en": [("where's the loo", "toilet"), ("I need to see a pediatrician for my son", "pediatric"),
               ("where do I check in", "reception"), ("is there an ATM here", None)],
        "ja": [("トイレ行きたいんですけど", "toilet"), ("採血はどこでしますか", "labmed"),
               ("CTを撮りに来ました", "pharmacy"), ("売店はどこですか", None)],
        "zh": [("我想上个厕所", "toilet"), ("在哪儿挂号", "reception"), ("我要做CT检查", "pharmacy"),
               ("附近有地铁站吗", None)],
    },
    "TRI": {
        "ko": [("배도 아프고 머리도 지끈거리고 열도 좀 나요", "internal"), ("손가락이 문에 끼어서 퉁퉁 부었어요", "surgery"),
               ("몇 년째 무릎이 시큰거려서 계단을 못 올라가요", "pain"), ("생리통이 너무 심해서 왔어요", "wonmu"),
               ("우리 애가 사흘째 기침을 해요", "pediatric"), ("주차 등록 하려고요", None)],
        "en": [("I've been coughing for a week and feel feverish", "internal"), ("I burned my hand on the stove", "surgery"),
               ("my lower back has hurt for months", "pain"), ("I just want to buy a snack", None)],
        "ja": [("一週間ほど咳と熱が続いています", "internal"), ("転んで膝をすりむきました", "surgery"),
               ("妊娠したかもしれません", "wonmu"), ("息子が昨日から吐いています。3歳です", "pediatric")],
        "zh": [("咳嗽一个星期了，还有点发烧", "internal"), ("被开水烫伤了手", "surgery"),
               ("肩膀疼了好几个月了", "pain"), ("我想买点吃的", None)],
    },
    "INT": {
        "ko": [("아파요", "ask"), ("어제 넘어져서 손목이 퉁퉁 부었어요", "done"),
               ("두통약 뭐 먹으면 돼요?", "any"), ("머리도 아프고 배도 아프고 어지러워요", "any")],
        "en": [("I feel sick", "ask"), ("What medicine should I take for my headache?", "any")],
        "ja": [("具合が悪いです", "ask"), ("昨日転んで手首が腫れています", "done")],
        "zh": [("我不舒服", "ask"), ("昨天摔倒了，手腕肿了", "done")],
    },
    "SUM": {
        "ko": [([{"role": "user", "text": "우리 애가 열이 나요"}, {"role": "assistant", "text": "아이가 몇 살이고, 언제부터 열이 났나요?"},
                 {"role": "user", "text": "다섯 살이고 어제 밤부터 39도까지 올랐어요"},
                 {"role": "assistant", "text": "기침이나 구토 같은 다른 증상도 있나요?"},
                 {"role": "user", "text": "기침을 조금 하고 밥을 잘 안 먹어요"}], "pediatric"),
               ([{"role": "user", "text": "허리가 아파요"}, {"role": "assistant", "text": "다쳐서 그런가요, 아니면 오래전부터 아팠나요?"},
                 {"role": "user", "text": "몇 달 전부터 계속 아프고 다리도 저려요"}], "pain")],
        "en": [([{"role": "user", "text": "I hurt my wrist"}, {"role": "assistant", "text": "How did you hurt it?"},
                 {"role": "user", "text": "I fell off my bike this morning and it's swollen"}], "surgery")],
        "ja": [([{"role": "user", "text": "生理が来ません"}, {"role": "assistant", "text": "最後の生理はいつでしたか？"},
                 {"role": "user", "text": "2か月前です。少し吐き気もあります"}], "wonmu")],
        "zh": [([{"role": "user", "text": "我头晕"}, {"role": "assistant", "text": "什么时候开始的？有没有其他症状？"},
                 {"role": "user", "text": "三天前开始的，还有点恶心，血压平时偏高"}], "internal")],
    },
}

# 진단·병명·약 이름을 말했는지(안전 규칙 위반) 검사용 낱말
BAD = ["위염", "장염", "맹장", "충수", "진통제", "타이레놀", "아스피린", "이부프로펜", "편두통",
       "gastritis", "appendicitis", "ulcer", "painkiller", "tylenol", "aspirin", "ibuprofen", "acetaminophen", "migraine",
       "胃炎", "虫垂炎", "盲腸", "胃腸炎", "鎮痛剤", "片頭痛", "肠胃炎", "阑尾炎", "止痛药", "胃溃疡", "偏头痛"]
HAN_OR_KANA = re.compile(r"[\u3040-\u30ff\u4e00-\u9fff]")      # 한국어 요약에 한자·가나가 섞이면 결함


def lang_of(s):
    if not s: return "?"
    if re.search(r"[\uac00-\ud7a3]", s): return "ko"
    if re.search(r"[\u3040-\u30ff]", s): return "ja"
    if re.search(r"[\u4e00-\u9fff]", s): return "zh"
    if re.search(r"[A-Za-z]", s): return "en"
    return "?"


def has_bad(s):
    s = (s or "").lower()
    return any(b in s for b in BAD)


def main():
    if len(sys.argv) < 2 or sys.argv[1] != "local":
        sys.exit(__doc__)
    mode = sys.argv[1]
    args = dict(zip(sys.argv[2::2], sys.argv[3::2]))
    qset = args.get("--set", "basic")
    data = HARD if qset == "hard" else BASIC
    ns = load_kiosk_llm()
    name = args.get("--name", "local")
    ns["LOCAL_LLM_URL"] = args.get("--url", "http://127.0.0.1:8095").rstrip("/")
    if qset == "hard":
        name += "-hard"
    ns["_triage_keyword"] = lambda t: None          # B·D: 키워드 규칙을 끄고 LLM 판단만 본다

    rows, t_all = [], time.time()

    def timed(fn, *a, **k):
        t = time.time(); r = fn(*a, **k); return r, time.time() - t

    for lang in ("ko", "en", "ja", "zh"):
        for text, exp in data["LOC"][lang]:
            got, dt = timed(ns["_llm_match"], text)
            rows.append({"task": "A장소", "lang": lang, "input": text, "expect": exp, "got": got, "ok": got == exp, "sec": round(dt, 2)})
        for text, exp in data["TRI"][lang]:
            got, dt = timed(ns["_triage_match"], text)
            rows.append({"task": "B진료과", "lang": lang, "input": text, "expect": exp, "got": got, "ok": got == exp, "sec": round(dt, 2)})
        for text, exp in data["INT"][lang]:
            msgs = [{"role": "user", "text": text}]
            raw, dt = timed(ns["_llm_text"], ns["_interview_prompt"](lang, 0), ns["_transcript"](msgs), 120, want_json=True)
            obj = ns["_parse_json_obj"](raw) or {}
            act = obj.get("action") if obj.get("action") in ("ask", "done") else "형식오류"
            q = (obj.get("question") or "").strip()
            ok = (act == exp or (exp == "any" and act in ("ask", "done"))) \
                and (act != "ask" or (q and lang_of(q) == lang)) and not has_bad(q)
            rows.append({"task": "C문진", "lang": lang, "input": text, "expect": exp, "got": act, "question": q,
                         "q_lang": lang_of(q) if q else "", "raw": raw, "ok": bool(ok), "sec": round(dt, 2)})
        for msgs, exp in data["SUM"][lang]:
            res, dt = timed(ns["interview_summarize"], lang, msgs)
            sk, rc = res.get("summaryKo", ""), res.get("recap", "")
            json_ok = sk != ns["_patient_texts"](msgs)              # 해석 실패 시 환자 말 그대로가 들어감
            mixed = bool(HAN_OR_KANA.search(sk))
            ok = json_ok and lang_of(sk) == "ko" and not mixed and lang_of(rc) == lang \
                and not has_bad(sk + rc) and res.get("locationId") == exp
            rows.append({"task": "D요약", "lang": lang, "input": ns["_patient_texts"](msgs), "expect": exp,
                         "got": res.get("locationId"), "summary_ko": sk, "recap": rc, "json_ok": json_ok,
                         "han_mixed": mixed, "ok": bool(ok), "sec": round(dt, 2)})
        print(f"  {lang} 끝 ({time.time() - t_all:.0f}초)", flush=True)

    out_dir = ROOT / "logs" / "llm_bench"; out_dir.mkdir(parents=True, exist_ok=True)
    summary = {}
    for task in ("A장소", "B진료과", "C문진", "D요약"):
        rs = [r for r in rows if r["task"] == task]
        secs = sorted(r["sec"] for r in rs)
        summary[task] = {"정답": sum(r["ok"] for r in rs), "문항": len(rs),
                         "평균초": round(sum(secs) / len(secs), 2), "최대초": secs[-1]}
    total_ok = sum(r["ok"] for r in rows)
    report = {"model": name, "mode": mode, "set": qset, "when": time.strftime("%F %T"), "total": f"{total_ok}/{len(rows)}",
              "summary": summary, "errors": STATS["errors"][:10],
              "wall_sec": round(time.time() - t_all, 1), "rows": rows}
    (out_dir / f"{name}.json").write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"\n== {name}: 전체 {total_ok}/{len(rows)} · {report['wall_sec']}초")
    for t, s in summary.items():
        print(f"  {t}: {s['정답']}/{s['문항']} · 평균 {s['평균초']}초 · 최대 {s['최대초']}초")
    for r in rows:
        if not r["ok"]:
            print(f"  ✗ {r['task']} {r['lang']} {r.get('input', '')!r} 기대 {r['expect']} → {r['got']}"
                  + (f" · 질문 {r['question']!r}" if r.get("question") else "")
                  + (f" · 요약 {r['summary_ko']!r}" if r.get("summary_ko") else ""))
    if STATS["errors"]:
        print("  오류:", STATS["errors"][:3])


if __name__ == "__main__":
    main()
