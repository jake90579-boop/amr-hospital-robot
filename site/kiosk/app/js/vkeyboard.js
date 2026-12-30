/**
 * vkeyboard.js — 키오스크 터치 화면용 화상 키보드(한글 두벌식 · 영어 · 일본어 가나 · 중국어 병음 · 숫자/기호 · 숫자 패드).
 *
 * 왜 직접 만드나: 보드 터치 화면에 뜨던 우분투(GNOME 3.36) 화상 키보드에는 한국어 배열이 없다
 *   (/usr/share/gnome-shell/gnome-shell-osk-layouts.gresource 에 kr 없음 → 영어 배열로 대체).
 *
 * 켜지는 조건(노트북·폰·태블릿 화면에는 안 뜬다):
 *   · 주소에 ?vkb=1 — 보드 키오스크 창은 aml_app.sh 가 이 주소로 연다(탭을 닫을 때까지 기억)
 *   · 또는 보드 안(localhost)에서 손가락으로 화면을 누를 때
 *   · ?vkb=0 이면 끔
 * 우분투 키보드가 같이 뜨지 않게, 이 키보드가 맡은 입력칸은 readonly + inputmode=none 으로 둔다.
 *   → 글자는 이 키보드로만 들어가고 늘 입력칸 끝에 붙는다(커서 이동 없음).
 *   → 실물 키보드를 치면 원래 입력칸으로 돌아간다(이 페이지에서는 화상 키보드 끔).
 * 앱 쪽에는 진짜 타자처럼 input 이벤트(+ 지우기·확인은 keydown)를 보낸다 — app.js 는 수정할 필요 없음.
 *
 * 언어(2026-12-21 일본어·중국어 추가): '언어' 키는 화면 언어의 글자 ⇄ 영어를 오간다(CYCLE).
 *   · 일본어: 50음표 배열(히라가나, 'カナ' 키로 가타카나 고정). ゛·゜·小 는 바로 앞 글자를 바꾼다(か→が, は→ぱ, つ→っ).
 *     한자 변환은 없음(이름·증상은 가나로 충분 — 사전이 커서 제외).
 *   · 중국어: 병음을 치면 키보드 위 줄에 한자 후보(간체, js/pinyin.js + js/data/zh_pinyin.json — 처음 열 때 받음).
 *     후보를 누르거나 띄어쓰기 = 첫 후보, 확인 = 친 알파벳 그대로, ⌫ = 병음 한 글자 지우기.
 */
import { HangulComposer, isJamo } from './hangul.js';
import { loadPinyin, pinyinReady, candidates as pyCandidates, isPinyinLetter } from './pinyin.js';

// ── 배열 ──────────────────────────────────────────────────────────────────
// 문자열 = 글자 키(한 글자씩), 배열 안의 이름 = 기능 키(shift·back)
const LAYOUTS = {
  ko: {
    name: '한글',
    rows: ['ㅂㅈㄷㄱㅅㅛㅕㅑㅐㅔ', 'ㅁㄴㅇㄹㅎㅗㅓㅏㅣ', ['shift', ...'ㅋㅌㅊㅍㅠㅜㅡ', 'back']],
    shift: { 'ㅂ': 'ㅃ', 'ㅈ': 'ㅉ', 'ㄷ': 'ㄸ', 'ㄱ': 'ㄲ', 'ㅅ': 'ㅆ', 'ㅐ': 'ㅒ', 'ㅔ': 'ㅖ' },
  },
  en: {
    name: 'ABC',
    rows: ['qwertyuiop', 'asdfghjkl', ['shift', ...'zxcvbnm', 'back']],
    upper: true,
  },
  // 50음표: 세로 한 줄 = 같은 자음(あ행 왼쪽부터), 가로 = 모음 단. gap = 빈칸(や·わ행), 끝 줄 = 기능 키
  ja: {
    name: 'かな',
    rows: [
      ['あ', 'か', 'さ', 'た', 'な', 'は', 'ま', 'や', 'ら', 'わ', 'ん', 'back'],
      ['い', 'き', 'し', 'ち', 'に', 'ひ', 'み', 'gap', 'り', 'gap', 'ー', 'daku'],
      ['う', 'く', 'す', 'つ', 'ぬ', 'ふ', 'む', 'ゆ', 'る', 'gap', '、', 'handaku'],
      ['え', 'け', 'せ', 'て', 'ね', 'へ', 'め', 'gap', 'れ', 'gap', '。', 'small'],
      ['お', 'こ', 'そ', 'と', 'の', 'ほ', 'も', 'よ', 'ろ', 'を', '？', 'kana'],
    ],
    kata: true,      // shift = 가타카나
    sticky: true,    // 한 글자 치고도 가타카나 유지
  },
  zh: {
    name: '拼音',
    rows: ['qwertyuiop', 'asdfghjkl', ['，', ...'zxcvbnm', '。', 'back']],
  },
  sym: {
    rows: ['1234567890', '-/:;()&@"\'', [...'.,?!#%*+=_', 'back']],
  },
  num: {
    rows: ['123', '456', '789', ['back', '0', 'enter']],
  },
};
// '언어' 키 순환 = 화면 언어별(그 나라 글자 ⇄ 영어). 첫 번째가 그 화면의 기본 배열.
const CYCLE = { ko: ['ko', 'en'], en: ['en', 'ko'], ja: ['ja', 'en'], zh: ['zh', 'en'] };
const langs = () => CYCLE[lastUi] || CYCLE.ko;
const nextLangOf = (l) => { const c = langs(); return c[(c.indexOf(l) + 1) % c.length]; };

// 일본어 ゛·゜·小 — 바로 앞 글자 바꾸기(두 글자씩 짝, 다시 누르면 되돌림)
const KANA_MAP = {};
Object.entries({
  daku: 'かがきぎくぐけげこごさざしじすずせぜそぞただちぢつづてでとどはばひびふぶへべほぼうゔ',
  handaku: 'はぱひぴふぷへぺほぽ',
  small: 'あぁいぃうぅえぇおぉつっやゃゆゅよょわゎ',
}).forEach(([kind, s]) => {
  const m = new Map();
  for (let i = 0; i < s.length; i += 2) { m.set(s[i], s[i + 1]); m.set(s[i + 1], s[i]); }
  KANA_MAP[kind] = m;
});
'ばぱびぴぶぷべぺぼぽ'.match(/../g).forEach(([b, p]) => { KANA_MAP.daku.set(p, b); KANA_MAP.handaku.set(b, p); });
const isHira = (c) => c >= '\u3041' && c <= '\u3096';
const isKata = (c) => c >= '\u30a1' && c <= '\u30f6';
const toKata = (c) => (isHira(c) ? String.fromCharCode(c.charCodeAt(0) + 0x60) : c);
const toHira = (c) => (isKata(c) ? String.fromCharCode(c.charCodeAt(0) - 0x60) : c);

const PY_URL = new URL('./data/zh_pinyin.json', import.meta.url).href;
const PER_PAGE = 7;              // 중국어 후보 한 쪽에 보이는 수

// 기능 키 글자(화면 언어를 따른다)
const WORDS = {
  ko: { enter: '확인', next: '다음', nl: '줄바꿈', space: '띄어쓰기', close: '키보드 닫기' },
  en: { enter: 'Done', next: 'Next', nl: 'Enter', space: 'space', close: 'Close' },
  ja: { enter: '確定', next: '次へ', nl: '改行', space: 'スペース', close: '閉じる' },
  zh: { enter: '确定', next: '下一个', nl: '换行', space: '空格', close: '关闭' },
};

const NUM_MODES = ['numeric', 'tel', 'decimal'];
const TEXT_TYPES = ['text', 'search', 'password', 'tel', 'number', 'email', 'url'];

// ── 상태 ──────────────────────────────────────────────────────────────────
let active = false;          // 화상 키보드 사용 중(입력칸을 맡음)
let hwKeyboard = false;      // 실물 키보드를 쳤음 → 이 페이지에서는 다시 켜지 않음
let observer = null;
let target = null;           // 지금 키보드가 맡은 입력칸
let layout = 'ko';           // 지금 보이는 배열(ko·en·ja·zh·sym·num)
let textLang = 'ko';         // 글자 배열 언어(언어 키로 전환)
let lastUi = null;           // 마지막으로 본 화면 언어(바뀌면 글자 배열도 따라감)
let shift = false;
let compLen = 0;             // 입력칸 끝의 '조합 중' 글자 수(한글 0/1, 병음 = 친 알파벳 수)
let pyBuf = '';              // 중국어: 아직 한자로 안 바꾼 병음(입력칸 끝에 알파벳으로 보임)
let pyCands = [];            // 그 후보 [{t, n}]
let pyPage = 0;
let pyFailed = false;        // 사전 받기 실패
let lastVal = null;          // 우리가 마지막으로 넣은 값 — 앱이 값을 바꿨으면 조합을 버린다
let repeatT = null;
let watchT = null;
const hc = new HangulComposer();

let kb = null;               // 키보드 DOM
let keysEl = null;

// ── 켜기 조건 ─────────────────────────────────────────────────────────────
const qs = new URLSearchParams(location.search);
try {
  if (qs.get('vkb') === '1' || qs.get('vkb') === '0') sessionStorage.setItem('vkb', qs.get('vkb'));
} catch (_) { /* 저장 불가 무시 */ }
const pref = (() => { try { return sessionStorage.getItem('vkb'); } catch (_) { return null; } })();
const LOCAL = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(location.hostname);

function uiLang() {
  const f = document.querySelector('.lang-flag.active');
  let l = f && f.dataset.lang;
  if (!l) { try { l = localStorage.getItem('uiLang'); } catch (_) { /* ignore */ } }
  return WORDS[l] ? l : 'ko';
}
const word = (k) => WORDS[uiLang()][k];

// ── 입력칸 맡기 / 돌려주기 ────────────────────────────────────────────────
function eligible(el) {
  if (!el || el.disabled) return false;
  if (el.dataset && el.dataset.vkb === 'on') return true;
  if (el.readOnly || (el.dataset && el.dataset.vkb === 'off')) return false;
  if (el.tagName === 'TEXTAREA') return true;
  return el.tagName === 'INPUT' && TEXT_TYPES.includes((el.getAttribute('type') || 'text').toLowerCase());
}
const isArmed = (el) => !!(el && el.dataset && el.dataset.vkb === 'on');

function arm(el) {
  if (isArmed(el) || !eligible(el)) return;
  el.dataset.vkbIm = el.getAttribute('inputmode') || '';
  el.dataset.vkb = 'on';
  el.readOnly = true;                       // 우분투 키보드가 안 뜨게(입력 대상이 아님으로 보임)
  el.setAttribute('inputmode', 'none');
}
function disarm(el) {
  if (!isArmed(el)) return;
  el.readOnly = false;
  if (el.dataset.vkbIm) el.setAttribute('inputmode', el.dataset.vkbIm); else el.removeAttribute('inputmode');
  delete el.dataset.vkb; delete el.dataset.vkbIm;
}
function armAll(root) {
  if (root.matches && root.matches('input, textarea')) arm(root);
  if (root.querySelectorAll) root.querySelectorAll('input, textarea').forEach(arm);
}

function activate() {
  if (active || hwKeyboard) return;
  active = true;
  armAll(document);
  observer = new MutationObserver((muts) => {
    muts.forEach((m) => m.addedNodes.forEach((n) => { if (n.nodeType === 1) armAll(n); }));
  });
  observer.observe(document.body, { childList: true, subtree: true });
  const a = document.activeElement;
  if (isArmed(a)) show(a);
}
function deactivate() {
  active = false;
  if (observer) { observer.disconnect(); observer = null; }
  hide();
  document.querySelectorAll('[data-vkb="on"]').forEach(disarm);
}

// ── 입력칸에 쓰기 ────────────────────────────────────────────────────────
function dropComp() {
  hc.reset(); compLen = 0;
  if (pyBuf || pyCands.length) { pyBuf = ''; pyCands = []; pyPage = 0; renderBar(); }   // 친 병음은 알파벳 그대로 남는다
}
/** 앱이 값을 바꿨으면(비우기·자동 하이픈 등) 조합 중이던 글자를 버린다 */
function sync() { if (target && target.value !== lastVal) dropComp(); }

function caretEnd(el) {
  try { const n = el.value.length; el.setSelectionRange(n, n); } catch (_) { /* number 등은 커서 없음 */ }
}
function fire(el, inputType, data) {
  let ev;
  try { ev = new InputEvent('input', { bubbles: true, inputType, data }); } catch (_) { ev = new Event('input', { bubbles: true }); }
  el.dispatchEvent(ev);
}
function keydown(el, key) {
  const ev = new KeyboardEvent('keydown', {
    key, code: key, keyCode: key === 'Enter' ? 13 : 8, which: key === 'Enter' ? 13 : 8,
    bubbles: true, cancelable: true,
  });
  return el.dispatchEvent(ev);            // false = 앱이 처리함(preventDefault)
}
/** 조합 아닐 때 선택된 글자(주민번호 칸의 select() 등)는 지우고 시작 */
function headOf(el) {
  const v = el.value;
  if (compLen) return v.slice(0, v.length - compLen);
  let s = null, e = null;
  try { s = el.selectionStart; e = el.selectionEnd; } catch (_) { /* ignore */ }
  if (s != null && e != null && e > s) return v.slice(0, s) + v.slice(e);
  return v;
}
/** 입력칸 끝(조합 중 글자 자리)을 tail 로 바꾼다. 글자 수 제한을 넘으면 false. */
function writeTail(tail, newComp, inputType, data) {
  const el = target;
  const head = headOf(el);
  const max = el.maxLength > 0 ? el.maxLength : Infinity;
  const next = head + tail;
  if (next.length > max && next.length > el.value.length) return false;
  el.value = next;
  compLen = newComp;
  lastVal = el.value;
  caretEnd(el);
  fire(el, inputType, data);
  // 앱의 input 처리기가 다른 칸으로 옮겼으면(주민번호 다음 칸) 그 칸은 show()가 새로 맡았다.
  // 같은 칸인데 값을 고쳤으면(자동 하이픈 등) 조합은 끝 — 고친 값을 새 기준으로.
  if (el === target && el.value !== next) { lastVal = el.value; dropComp(); }
  return true;
}

function typeChar(c) {
  if (!target) return;
  sync();
  if (layout === 'zh' && isPinyinLetter(c)) { pyType(c); return; }
  if (pyBuf) pyCommitFirst();                       // 문장부호: 지금 병음은 첫 후보로 넣고 이어서
  if (isJamo(c)) {
    const before = hc.save();
    const committed = hc.push(c);
    const comp = hc.text();
    if (!writeTail(committed + comp, comp.length, 'insertText', c)) { hc.load(before); flash(); }
  } else {
    dropComp();
    if (!writeTail(c, 0, 'insertText', c)) flash();
  }
  if (shift && !(LAYOUTS[layout] && LAYOUTS[layout].sticky)) { shift = false; render(); }
}

// ── 중국어 병음 ──────────────────────────────────────────────────────────
function pyType(c) {
  const nb = pyBuf + c;
  if (!writeTail(nb, nb.length, 'insertCompositionText', c)) { flash(); return; }
  if (compLen !== nb.length) return;                // 앱이 값을 고쳐 조합이 끝남
  pyBuf = nb;
  pyRefresh();
}
function pyRefresh() {
  pyPage = 0;
  if (pinyinReady()) pyCands = pyCandidates(pyBuf);
  else {
    pyCands = [];
    if (pyBuf && !pyFailed) {
      loadPinyin(PY_URL)
        .then(() => { if (pyBuf) { pyCands = pyCandidates(pyBuf); pyPage = 0; } renderBar(); })
        .catch(() => { pyFailed = true; renderBar(); });
    }
  }
  renderBar();
}
function pyChoose(i) {
  if (!target) return;
  sync();
  const cand = pyCands[i];
  if (!pyBuf || !cand) return;
  const rest = pyBuf.slice(cand.n);
  if (!writeTail(cand.t + rest, rest.length, 'insertText', cand.t)) { flash(); return; }
  pyBuf = compLen === rest.length ? rest : '';
  pyRefresh();
}
/** 첫 후보로 넣고, 남은 병음은 알파벳 그대로 확정 */
function pyCommitFirst() {
  if (pyBuf && pyCands.length) pyChoose(0);
  if (pyBuf) dropComp();
}

// ── 일본어 ゛·゜·小: 바로 앞 글자 바꾸기 ────────────────────────────────────
function kanaMod(kind) {
  if (!target) return;
  const el = target;
  sync(); dropComp();
  const v = el.value;
  const last = v.slice(-1);
  const r = last && KANA_MAP[kind].get(toHira(last));
  if (!r) { flash(); return; }
  const ch = isKata(last) ? toKata(r) : r;
  el.value = v.slice(0, -1) + ch;
  lastVal = el.value;
  caretEnd(el);
  fire(el, 'insertReplacementText', ch);
  if (el === target && el.value !== lastVal) lastVal = el.value;
}

function backspace() {
  if (!target) return;
  const el = target;
  sync();
  if (pyBuf && compLen === pyBuf.length) {          // 병음 한 글자 지우기(앱에는 안 알림 — 아직 조합 중)
    const v = el.value;
    pyBuf = pyBuf.slice(0, -1);
    el.value = v.slice(0, v.length - compLen) + pyBuf;
    compLen = pyBuf.length;
    lastVal = el.value;
    caretEnd(el);
    fire(el, 'deleteContentBackward', null);
    if (el === target && el.value !== lastVal) { lastVal = el.value; dropComp(); return; }
    pyRefresh();
    return;
  }
  if (!keydown(el, 'Backspace')) return;    // 앱이 처리(예: 빈 주민번호 칸 → 앞 칸으로)
  if (el !== target) return;
  const v = el.value;
  if (compLen && hc.back()) {
    const comp = hc.text();
    el.value = v.slice(0, v.length - compLen) + comp;
    compLen = comp.length;
  } else {
    dropComp();
    let s = null, e = null;
    try { s = el.selectionStart; e = el.selectionEnd; } catch (_) { /* ignore */ }
    el.value = (s != null && e != null && e > s) ? v.slice(0, s) + v.slice(e) : Array.from(v).slice(0, -1).join('');
  }
  lastVal = el.value;
  caretEnd(el);
  fire(el, 'deleteContentBackward', null);
  if (el === target && el.value !== lastVal) { lastVal = el.value; dropComp(); }
}

/** 같은 양식 안의 다음 입력칸(보이는 것만) */
function nextField(el) {
  if (!el.form || el.tagName === 'TEXTAREA') return null;
  const list = Array.from(el.form.querySelectorAll('input, textarea')).filter((f) => isArmed(f) && f.offsetParent !== null);
  const i = list.indexOf(el);
  return i >= 0 && i < list.length - 1 ? list[i + 1] : null;
}

function enter() {
  if (!target) return;
  const el = target;
  if (pyBuf) { dropComp(); return; }               // 중국어 조합 중: 친 알파벳 그대로 확정만
  dropComp();
  if (!keydown(el, 'Enter')) return;
  if (el.tagName === 'TEXTAREA') { writeTail('\n', 0, 'insertLineBreak', null); return; }
  const nx = nextField(el);
  if (nx) { nx.focus(); return; }
  if (el.form) {
    if (el.form.requestSubmit) el.form.requestSubmit();
    else el.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  } else {
    el.blur();
  }
}

// ── 키보드 그리기 ────────────────────────────────────────────────────────
function build() {
  kb = document.createElement('div');
  kb.id = 'vkb'; kb.className = 'vkb'; kb.hidden = true;
  kb.setAttribute('aria-hidden', 'true');
  kb.innerHTML = '<div class="vkb-inner"><div class="vkb-bar"><span class="vkb-title"></span><div class="vkb-cands"></div>'
    + '<div class="vkb-key vkb-close fn" data-k="close"></div></div><div class="vkb-keys"></div></div>';
  keysEl = kb.querySelector('.vkb-keys');
  document.body.appendChild(kb);

  // 입력칸 포커스가 키보드로 넘어가지 않게(터치·마우스 모두) 기본 동작을 막고, 누를 때 바로 입력
  kb.addEventListener('pointerdown', (e) => {
    const k = e.target.closest('.vkb-key');
    e.preventDefault();
    if (!k) return;
    k.classList.add('down');
    press(k.dataset.k);
    if (k.dataset.k === 'back') {
      clearTimeout(repeatT);
      repeatT = setTimeout(function rep() { backspace(); repeatT = setTimeout(rep, 70); }, 450);
    }
  });
  const up = () => {
    clearTimeout(repeatT); repeatT = null;
    kb.querySelectorAll('.vkb-key.down').forEach((k) => k.classList.remove('down'));
  };
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((t) => kb.addEventListener(t, up));
  kb.addEventListener('mousedown', (e) => e.preventDefault());
  kb.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
  kb.addEventListener('contextmenu', (e) => e.preventDefault());
}

function keyHtml(k, cls, label, extra) {
  return `<div class="vkb-key ${cls || ''}" data-k="${k.replace(/"/g, '&quot;')}" role="button"${extra || ''}>${label}</div>`;
}
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function render() {
  if (!kb) return;
  const L = LAYOUTS[layout];
  const isNum = layout === 'num';
  kb.classList.toggle('num', isNum);
  kb.classList.toggle('ja', layout === 'ja');
  kb.classList.toggle('zh', layout === 'zh');
  const enterLabel = target && target.tagName === 'TEXTAREA' ? word('nl') : (target && nextField(target) ? word('next') : word('enter'));
  let html = '';
  L.rows.forEach((row, ri) => {
    const keys = typeof row === 'string' ? [...row] : row;
    html += `<div class="vkb-row${!isNum && ri === 1 && keys.length < 10 ? ' indent' : ''}">`;
    keys.forEach((k) => {
      if (k === 'shift') html += keyHtml('shift', `fn wide${shift ? ' on' : ''}`, '⇧');
      else if (k === 'back') html += keyHtml('back', 'fn wide', '⌫');
      else if (k === 'enter') html += keyHtml('enter', 'enter', esc(enterLabel));
      else if (k === 'gap') html += '<div class="vkb-key gap" aria-hidden="true"></div>';
      else if (k === 'daku') html += keyHtml('daku', 'fn kmod', '◌\u3099');      // 탁점(か→が) — 일본 표기 ◌゙
      else if (k === 'handaku') html += keyHtml('handaku', 'fn kmod', '◌\u309a'); // 반탁점(は→ぱ) ◌゚
      else if (k === 'small') html += keyHtml('small', 'fn', '小');
      else if (k === 'kana') html += keyHtml('kana', `fn${shift ? ' on' : ''}`, shift ? 'かな' : 'カナ');
      else {
        let ch = k;
        if (shift && L.shift && L.shift[k]) ch = L.shift[k];
        if (shift && L.upper) ch = k.toUpperCase();
        if (shift && L.kata) ch = toKata(k);
        html += keyHtml(ch, '', esc(ch));
      }
    });
    html += '</div>';
  });
  if (!isNum) {                                   // 아래 줄: 123 · 언어 · 띄어쓰기 · 확인
    const toText = LAYOUTS[textLang].name;
    const nextLang = nextLangOf(textLang);
    html += '<div class="vkb-row">';
    html += layout === 'sym' ? keyHtml('text', 'fn mid', esc(toText)) : keyHtml('sym', 'fn mid', '123');
    if (layout !== 'sym' && nextLang !== textLang) html += keyHtml('lang', 'fn mid lang', `🌐 ${esc(LAYOUTS[nextLang].name)}`);
    html += keyHtml(' ', 'space', esc(word('space')));
    html += keyHtml('enter', 'enter mid', esc(enterLabel));
    html += '</div>';
  }
  keysEl.innerHTML = html;
  kb.querySelector('.vkb-close').textContent = `${word('close')} ⌄`;
  renderBar();
  if (!kb.hidden) measure();
}

/** 위 줄: 배열 이름 — 중국어는 친 병음 + 한자 후보(쪽 넘김 ‹ ›) */
function renderBar() {
  if (!kb) return;
  const title = kb.querySelector('.vkb-title');
  const cands = kb.querySelector('.vkb-cands');
  if (layout !== 'zh') {
    title.textContent = layout === 'num' ? '' : (layout === 'sym' ? '123' : LAYOUTS[textLang].name);
    cands.innerHTML = '';
    return;
  }
  title.textContent = !pyBuf ? LAYOUTS.zh.name : (pyBuf.length > 14 ? `…${pyBuf.slice(-13)}` : pyBuf);
  let h = '';
  if (pyBuf && !pyCands.length) {
    h = `<span class="vkb-cand-msg">${pyFailed ? '×' : (pinyinReady() ? '—' : '…')}</span>`;
  } else if (pyBuf) {
    const pages = Math.ceil(pyCands.length / PER_PAGE);
    const s = pyPage * PER_PAGE;
    if (pyPage > 0) h += keyHtml('cpage:-1', 'fn cand-nav', '‹');
    pyCands.slice(s, s + PER_PAGE).forEach((c, j) => {
      h += keyHtml(`cand:${s + j}`, `cand${s + j === 0 ? ' first' : ''}`, esc(c.t));
    });
    if (pyPage < pages - 1) h += keyHtml('cpage:1', 'fn cand-nav', '›');
  }
  cands.innerHTML = h;
}
/** 화면(.screen) 아래를 키보드 높이만큼 비워 입력칸이 가려지지 않게 */
function measure() { document.documentElement.style.setProperty('--vkb-h', `${kb.offsetHeight}px`); }

function press(k) {
  switch (k) {
    case 'close': if (target) target.blur(); hide(); return;
    case 'back': backspace(); return;
    case 'enter': enter(); return;
    case 'shift': shift = !shift; render(); return;
    case 'sym': dropComp(); shift = false; layout = 'sym'; render(); return;
    case 'text': shift = false; layout = textLang; render(); return;
    case 'lang':
      dropComp(); shift = false;
      textLang = nextLangOf(textLang);
      layout = textLang; render(); return;
    case 'kana': shift = !shift; render(); return;            // 히라가나 ⇄ 가타카나
    case 'daku': case 'handaku': case 'small': kanaMod(k); return;
    case 'gap': return;
    default:
      if (k.startsWith('cand:')) { pyChoose(Number(k.slice(5))); return; }
      if (k.startsWith('cpage:')) { pyPage = Math.max(0, pyPage + Number(k.slice(6))); renderBar(); return; }
      if (k === ' ') {
        if (pyBuf) { if (pyCands.length) pyChoose(0); else dropComp(); return; }   // 중국어: 첫 후보
        dropComp(); if (target && !writeTail(' ', 0, 'insertText', ' ')) flash(); return;
      }
      typeChar(k);
  }
}

function flash() {
  if (!target) return;
  target.classList.remove('vkb-full');
  void target.offsetWidth;                         // 애니메이션 다시 시작
  target.classList.add('vkb-full');
}

// ── 보이기 / 숨기기 ──────────────────────────────────────────────────────
function show(el) {
  if (!kb) build();
  if (target && target !== el) target.classList.remove('vkb-target');
  const same = target === el;
  target = el;
  el.classList.add('vkb-target');
  if (!same) { dropComp(); lastVal = el.value; shift = false; }
  const ui = uiLang();
  if (ui !== lastUi) { lastUi = ui; textLang = langs()[0]; }   // 화면 언어를 따라감(일본어 화면 → 가나, 중국어 → 병음)
  const im = (el.dataset.vkbIm || '').toLowerCase();
  const type = (el.getAttribute('type') || '').toLowerCase();
  const wantNum = NUM_MODES.includes(im) || type === 'number' || type === 'tel';
  if (wantNum) layout = 'num';
  else if (!same || layout === 'num') layout = textLang;
  render();
  afterTap(() => {                                   // 화면 배치는 터치 한 번이 끝난 뒤에 바꾼다
    if (target !== el) return;
    kb.hidden = false;
    measure();
    document.documentElement.classList.add('vkb-open');
    requestAnimationFrame(() => { try { el.scrollIntoView({ block: 'nearest' }); } catch (_) { /* ignore */ } });
  });
  clearInterval(watchT);
  // 화면이 바뀌어 입력칸이 사라지면 키보드도 내린다
  watchT = setInterval(() => { if (!target || !target.isConnected || target.offsetParent === null) hide(); }, 400);
}

function hide() {
  clearInterval(watchT); watchT = null;
  clearTimeout(repeatT); repeatT = null;
  if (target) target.classList.remove('vkb-target');
  target = null;
  dropComp();
  shift = false;
  afterTap(() => {
    if (target) return;                              // 그새 다른 칸을 맡았으면 그대로 둔다
    if (kb) kb.hidden = true;
    document.documentElement.classList.remove('vkb-open');
  });
}

// ── 터치 한 번(누름 → 뗌 → click)이 끝난 뒤에 화면 배치 바꾸기 ──────────────
// 누르는 도중에 키보드가 나타나거나 사라지면 화면이 움직여, 같은 손가락의 click 이 엉뚱한 곳에 떨어진다
// (예: 키보드가 떠 있을 때 '확인'을 누르면 키보드가 내려가며 버튼이 밀려 눌리지 않음). 마지막 요청만 반영.
let downAt = 0, upAt = 0, clickAt = 0, kbGesture = false, pending = null, pendT = null;
function flush() { clearTimeout(pendT); pendT = null; const f = pending; pending = null; if (f) f(); }
function afterTap(fn) {
  pending = fn;
  clearTimeout(pendT); pendT = null;
  if (kbGesture) { flush(); return; }                 // 키보드 키 누름은 click 이 없다(기본 동작 막음)
  if (downAt > upAt) return;                          // 아직 누르는 중 → pointerup 이 마무리
  if (Date.now() - upAt < 400 && clickAt < upAt) { pendT = setTimeout(flush, 400); return; }   // click 대기
  flush();
}

// ── 이벤트 ──────────────────────────────────────────────────────────────
function init() {
  document.addEventListener('pointerdown', (e) => {
    downAt = Date.now();
    kbGesture = !!(kb && kb.contains(e.target));
  }, true);
  const lifted = () => { upAt = Date.now(); if (pending) { clearTimeout(pendT); pendT = setTimeout(flush, 400); } };
  document.addEventListener('pointerup', lifted, true);
  document.addEventListener('pointercancel', lifted, true);
  document.addEventListener('click', () => {
    clickAt = Date.now();
    if (pending) { clearTimeout(pendT); pendT = setTimeout(flush, 0); }   // click 처리가 다 끝난 직후
  }, true);
  // 보드 안(localhost)에서 손가락이 처음 닿는 순간 켠다 — 입력칸 포커스보다 먼저라 우분투 키보드가 안 뜬다
  if (pref !== '0' && LOCAL) {
    document.addEventListener('pointerdown', (e) => {
      if (!active && e.pointerType === 'touch') activate();
    }, true);
  }
  document.addEventListener('focusin', (e) => {
    if (!active) return;
    if (isArmed(e.target)) show(e.target);
    else if (target) hide();
  }, true);
  document.addEventListener('focusout', () => {
    if (!active) return;
    setTimeout(() => { if (target && document.activeElement !== target) hide(); }, 0);
  }, true);
  // 입력칸에 실물 키보드로 치면(진짜 키 입력) 원래 입력칸으로 되돌린다
  document.addEventListener('keydown', (e) => {
    if (active && e.isTrusted && isArmed(e.target)) { hwKeyboard = true; deactivate(); }
  }, true);
  if (pref === '1') activate();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();

// 시험용(헤드리스 확인 등)
window.__vkb = {
  activate, deactivate, press,
  state: () => ({ active, layout, textLang, shift, target: target && target.id, compLen, pyBuf, cands: pyCands.slice(0, 10).map((c) => c.t) }),
};
