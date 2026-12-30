/**
 * pinyin.js — 화상 키보드(vkeyboard.js)의 중국어 병음 입력: 친 알파벳(병음) → 한자 후보(간체).
 *
 * 사전: js/data/zh_pinyin.json (scripts/build_zh_pinyin.py 로 만듦 — jieba 단어 빈도 + pypinyin 발음, 약 770KB)
 *   c: 음절 → 글자들(자주 쓰는 순) · w: "병음키\t단어" 줄(자주 쓰는 순, 2~4글자 4만 개) · r: 전체 글자 빈도 순
 *   중국어 배열을 처음 열 때 한 번만 받는다(loadPinyin).
 *
 * 후보 순서(candidates):
 *   1) 친 병음과 똑같은 단어(beijing → 北京·背景)   2) 한 음절이면 그 글자들(wo → 我·握…)
 *   3) 친 것으로 시작하는 단어(beij → 北京…, 6개)  4) 앞부분만 맞는 단어(beijingdaxue → 北京, 7글자만 씀)
 *   5) 첫 음절의 글자(beijing → 北·被·备…)       6) 음절이 안 되는 머리글자(x → 下·小·学…)
 *   후보 = { t: 넣을 글자, n: 그 후보가 쓰는 병음 글자 수 } — 고르면 남은 병음으로 계속 입력.
 */
let dict = null;
let loading = null;

export function loadPinyin(url) {
  if (dict) return Promise.resolve(dict);
  if (loading) return loading;
  loading = fetch(url)
    .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
    .then((d) => {
      const W = new Map();
      const list = [];
      for (const line of d.w.split('\n')) {
        const i = line.indexOf('\t');
        if (i < 1) continue;
        const k = line.slice(0, i);
        const w = line.slice(i + 1);
        list.push([k, w]);
        let a = W.get(k);
        if (!a) W.set(k, (a = []));
        a.push(w);
      }
      const rank = new Map();
      Array.from(d.r).forEach((c, i) => rank.set(c, i));
      const syls = Object.keys(d.c);
      dict = { C: d.c, W, list, rank, syls, maxSyl: Math.max(...syls.map((s) => s.length)) };
      return dict;
    })
    .catch((e) => { loading = null; throw e; });
  return loading;
}

export const pinyinReady = () => !!dict;

/** 병음 글자(ü 는 v 로 친다) */
export const isPinyinLetter = (c) => /^[a-z]$/.test(c);

export function candidates(buf, limit = 70) {
  if (!dict || !buf) return [];
  const { C, W, list, rank, syls, maxSyl } = dict;
  const out = [];
  const seen = new Set();
  const add = (t, n) => {
    if (out.length < limit && !seen.has(t)) { seen.add(t); out.push({ t, n }); }
  };
  // 1) 똑같은 단어
  (W.get(buf) || []).forEach((w) => add(w, buf.length));
  // 2) 한 음절 그대로면 그 글자들(앞쪽 일부 — 나머지는 아래 5)에서)
  if (C[buf]) Array.from(C[buf]).slice(0, 12).forEach((c) => add(c, buf.length));
  // 3) 친 것으로 시작하는 단어(아직 다 안 친 경우)
  let found = 0;
  for (let i = 0; i < list.length && found < 6; i++) {
    const [k, w] = list[i];
    if (k.length > buf.length && k.startsWith(buf)) { add(w, buf.length); found++; }
  }
  // 4) 앞부분만 맞는 단어(긴 것부터)
  for (let n = buf.length - 1; n >= 2; n--) {
    (W.get(buf.slice(0, n)) || []).slice(0, 4).forEach((w) => add(w, n));
  }
  // 5) 첫 음절의 글자
  let first = '';
  for (let n = Math.min(maxSyl, buf.length); n >= 1; n--) {
    if (C[buf.slice(0, n)]) { first = buf.slice(0, n); break; }
  }
  if (first) Array.from(C[first]).forEach((c) => add(c, first.length));
  // 6) 음절이 안 되는 머리글자(예: x, zh) → 그렇게 시작하는 음절들의 글자를 빈도 순으로
  if (!first || first.length < buf.length) {
    const pre = first ? null : buf;
    if (pre) {
      // 각 음절의 1등 글자들(빈도 순) → 2등 글자들 … (전체 빈도만 보면 흔한 글자의 드문 발음이 앞에 섞임: 能 → xiong)
      const pool = [];
      syls.forEach((s) => {
        if (s.startsWith(pre)) Array.from(C[s]).slice(0, 10).forEach((c, j) => pool.push([j, rank.get(c) ?? 1e9, c]));
      });
      pool.sort((a, b) => a[0] - b[0] || a[1] - b[1]).forEach(([, , c]) => add(c, buf.length));
    }
  }
  return out;
}
