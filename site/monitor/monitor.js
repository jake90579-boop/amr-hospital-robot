// =========================================================================
// monitor.js — 통합 관제 화면 그리기. 데이터는 monitor-sim.js(브라우저 안 데모 병원)에서 온다.
//   같은 브라우저의 키오스크 체험 탭과는 demo-link.js 로 이어진다(안내 시작·도착·복귀, 접수 번호표).
// =========================================================================
import { createMap3D } from '../assets/js/map3d.js';
import { createLink } from '../assets/js/demo-link.js';
import { createSim, DEPTS, ITEMS, KIND_KO } from './monitor-sim.js';

const $ = (id) => document.getElementById(id);
/** 작은 DOM 도우미 — 글자는 항상 textContent 로(키오스크에서 온 말도 그대로 안전하게) */
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('data-') || k.startsWith('aria-') || k === 'role' || k === 'style') el.setAttribute(k, v);
    else el[k] = v;
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
  return el;
}
const pad = (n) => String(n).padStart(2, '0');
const clock = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const hhmm = (t) => clock(t).slice(0, 5);
const ago = (t) => {
  const m = Math.floor((Date.now() - t) / 60000);
  return m < 1 ? '방금' : `${m}분 전`;
};

// ---------------------------------------------------------------- 시작
const meta = await fetch('../assets/map/map_meta.json').then((r) => r.json());
let map = null;
try {
  map = await createMap3D($('m-map'), { shadows: false });
} catch (e) {
  const box = $('m-map');
  box.classList.add('m3-fail');
  box.textContent = '이 브라우저에서는 3D 지도를 볼 수 없습니다. 나머지 관제 화면은 그대로 동작합니다.';
}
// 처음엔 비어 있다. 주소에 ?auto=1 을 붙이면(발표용) 자동 진행을 켠 채로 시작한다.
const sim = createSim({ meta, map, auto: new URLSearchParams(location.search).get('auto') === '1' });
if (map) { map.placeRobotAt(sim.home.id); map.setRobotStatus('대기 중', ''); }

// ---------------------------------------------------------------- 체험 키오스크 연결
const link = createLink('monitor', (m, reply) => {
  switch (m.type) {
    case 'nav': sim.kioskNav(m.to); break;
    case 'arrived': sim.kioskSignal('arrived', m.to); break;
    case 'return': sim.kioskSignal('return'); break;
    case 'home': sim.kioskSignal('home'); break;
    case 'heard': sim.log(`키오스크가 들은 말: "${String(m.text || '').slice(0, 60)}"${m.result ? ` → ${m.result}` : ''}`, 'kiosk'); break;
    case 'waitlist-add': reply(sim.kioskWaitAdd(String(m.dept || ''))); break;
    case 'waitlist-status': reply(sim.kioskWaitStatus(String(m.id || ''))); break;
    default: break;
  }
});
function renderKiosk() {
  const el = $('b-kiosk');
  el.replaceChildren();
  if (!link.available) { el.textContent = '이 브라우저는 탭 연결을 지원하지 않습니다'; el.dataset.on = '0'; return; }
  if (link.alive('kiosk')) {
    el.dataset.on = '1';
    el.textContent = '체험 키오스크 연결됨';
  } else {
    el.dataset.on = '0';
    el.append(h('a', { href: '../kiosk/', target: '_blank', rel: 'noopener', text: '키오스크 체험 열기' }), ' (새 탭에서 함께 보기)');
  }
}
link.onPresence(renderKiosk);
renderKiosk();

// ---------------------------------------------------------------- 맨 위 띠
let lastLabel = '';
function renderBand() {
  const r = sim.robot;
  $('b-robot').dataset.tone = r.tone || '';
  $('b-label').textContent = r.label;
  $('b-sub').textContent = r.sub;
  $('b-dist').textContent = r.phase === 'drive' || r.phase === 'pause' ? `남은 ${Math.ceil(r.remaining)} m` : '';
  const say = `로봇 ${r.label}, ${r.sub}`;
  if (r.label !== lastLabel) { lastLabel = r.label; $('b-live').textContent = say; }

  const { guide: g, delivery: d, canceled, problem } = sim.counts;
  const all = g + d + canceled + problem;
  fig('f-guide', g, '건');
  fig('f-deliv', d, '건');
  if (all) fig('f-rate', (((g + d) / all) * 100).toFixed(0), '%'); else $('f-rate').replaceChildren('–');
  fig('f-wait', sim.waits.reduce((s, w) => s + w.entries.filter((e) => e.status === 'waiting').length, 0), '명');
  const okN = sim.devices.filter((x) => x.status === 'ok').length;
  const dd = $('f-dev');
  dd.replaceChildren(okN === sim.devices.length ? '모두 정상' : `${sim.devices.length - okN}개 확인`);
  dd.dataset.tone = okN === sim.devices.length ? '' : 'alert';
}
function fig(id, value, unit) { $(id).replaceChildren(String(value), h('small', { text: unit })); }

// ---------------------------------------------------------------- 자동 진행(연출) 켜기·끄기
const autoBtn = $('b-auto');
function renderAuto() {
  const on = sim.auto;
  autoBtn.setAttribute('aria-pressed', String(on));
  autoBtn.textContent = on ? '자동 진행 끄기' : '자동 진행 켜기';
  $('auto-note').hidden = !on;
}
autoBtn.addEventListener('click', () => { sim.setAuto(!sim.auto); renderAuto(); });
$('auto-off').addEventListener('click', () => { sim.setAuto(false); renderAuto(); autoBtn.focus(); });
renderAuto();

// ---------------------------------------------------------------- 지금 하는 일
function renderTask() {
  const box = $('task');
  const t = sim.current;
  box.replaceChildren();
  if (!t) {
    box.append(h('p', { class: 'empty', text: '요청을 기다리는 중입니다. 로봇은 원무과에서 대기합니다.' }));
  } else {
    box.append(h('div', { class: 'task-top' },
      h('span', { class: 'kind', 'data-kind': t.kind, 'data-kiosk': t.kiosk ? '1' : null, text: t.kiosk ? '체험 안내' : KIND_KO[t.kind] }),
      h('b', { text: `#${t.id} ${sim.describe(t)}` }),
      h('span', { class: 'task-src', text: `${t.src} 요청` })));
    const ol = h('ol', { class: 'steps' });
    t.steps.forEach((st, i) => {
      const state = i < t.step ? 'done' : i === t.step ? 'now' : 'todo';
      let sub = '';
      if (state === 'now' && st.drive && (sim.robot.phase === 'drive' || sim.robot.phase === 'pause')) sub = sim.robot.phase === 'pause' ? '잠시 멈춤' : `남은 ${Math.ceil(sim.robot.remaining)} m`;
      if (state === 'now' && !st.drive) sub = '기다리는 중';
      ol.append(h('li', { 'data-state': state, 'data-tone': st.drive ? '' : 'hold' },
        h('span', { class: 'mark', 'aria-hidden': 'true' }),
        h('span', { text: st.label }),
        h('span', { class: 'step-sub', text: sub })));
    });
    box.append(ol);
    const r = sim.robot;
    if ((r.phase === 'drive' || r.phase === 'pause') && r.total > 0) {
      const pct = Math.round((1 - r.remaining / r.total) * 100);
      box.append(h('div', { class: 'meter', role: 'progressbar', 'aria-label': '이번 구간 진행', 'aria-valuenow': pct, 'aria-valuemin': 0, 'aria-valuemax': 100 },
        h('span', { style: `width: ${pct}%` })));
    }
  }
}

// ---------------------------------------------------------------- 대기 중인 요청
function renderQueue() {
  const ol = $('queue');
  ol.replaceChildren();
  const items = [...(sim.paused ? [sim.paused] : []), ...sim.queue];
  for (const t of items) {
    const sub = [t.kind === 'delivery' ? t.item : '', t.src, ago(t.created)].filter(Boolean).join(', ');
    ol.append(h('li', { 'data-paused': t === sim.paused ? '1' : null },
      h('span', { class: 'kind', 'data-kind': t.kind, text: KIND_KO[t.kind] }),
      h('div', { class: 'q-main' },
        h('b', { text: `#${t.id} ${t.kind === 'guide' ? sim.nameOf(t.to) : `${sim.nameOf(t.from)} → ${sim.nameOf(t.to)}`}` }),
        h('span', { text: sub }))));
  }
  $('q-count').textContent = items.length ? `${items.length}건` : '';
}

// ---------------------------------------------------------------- 진료 대기
function renderWaits() {
  const tb = $('waits');
  tb.replaceChildren();
  for (const w of sim.waits) {
    const prog = w.entries.find((e) => e.status === 'in_progress');
    const called = w.entries.find((e) => e.status === 'called');
    const waiting = w.entries.filter((e) => e.status === 'waiting');
    const ticket = (e, cls) => (e ? h('span', { class: e.src === '체험 키오스크' ? 'k' : cls, text: `${e.ticket}번` }) : '–');
    const dots = h('span', { class: 'dots', 'aria-hidden': 'true' }, waiting.slice(0, 8).map((e) => h('i', { class: e.src === '체험 키오스크' ? 'k' : '' })));
    tb.append(h('tr', {},
      h('td', { text: w.name }),
      h('td', {}, ticket(prog, '')),
      h('td', {}, ticket(called, 'called')),
      h('td', {}, waiting.length ? dots : '', waiting.length > 8 ? h('span', { class: 'more', text: `+${waiting.length - 8}` }) : '', `${waiting.length}명`)));
  }
}

// ---------------------------------------------------------------- 장치
const ST_KO = { ok: '정상', warn: '주의', fix: '복구 중', bad: '문제' };
function renderDevices() {
  const box = $('devices');
  box.replaceChildren();
  const groups = [...new Set(sim.devices.map((d) => d.group))];
  for (const g of groups) {
    box.append(h('div', { class: 'dev-group' },
      h('h3', { text: g }),
      h('ul', { class: 'dev-list' }, sim.devices.filter((d) => d.group === g).map((d) =>
        h('li', { 'data-s': d.status },
          h('span', { class: 'st', 'data-s': d.status, text: ST_KO[d.status] }),
          h('span', { class: 'dname', text: d.name, title: d.name }),
          h('span', { class: 'ddet', text: d.detail }))))));
  }
}

// ---------------------------------------------------------------- 기록
const logEl = $('log');
sim.on('log', (e) => {
  logEl.prepend(h('li', { 'data-tone': e.tone }, h('time', { text: clock(e.t) }), h('span', { text: e.text })));
  while (logEl.children.length > 80) logEl.lastChild.remove();
});

// ---------------------------------------------------------------- 목적지별 처리 건수(가로로 쌓은 막대)
const SVGNS = 'http://www.w3.org/2000/svg';
const s = (tag, attrs = {}) => {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};
function niceStep(max) {
  if (max <= 6) return 1;
  const raw = max / 4;
  const p = 10 ** Math.floor(Math.log10(raw || 1));
  return [1, 2, 5, 10].map((m) => m * p).find((x) => x >= raw) || p * 10;
}
/** 오른쪽 끝 두 모서리만 둥근 막대(왼쪽은 기준선에 붙어 각지게) */
function rightRounded(x, y, w, hgt, r = 4) {
  const rr = Math.min(r, w, hgt / 2);
  return `M${x},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + hgt - rr}Q${x + w},${y + hgt} ${x + w - rr},${y + hgt}H${x}Z`;
}
const plot = $('c-plot');
const tip = $('c-tip');
let chartKey = '';
function chartRows() {
  return Object.entries(sim.byPlace)
    .map(([id, v]) => ({ id, name: sim.nameOf(id), guide: v.guide, delivery: v.delivery }))
    .sort((a, b) => (b.guide + b.delivery) - (a.guide + a.delivery) || a.name.localeCompare(b.name, 'ko'));
}
function renderChart(force = false) {
  const rows = chartRows();
  const W = Math.round(plot.clientWidth || 360);
  const key = `${W}|${rows.map((r) => `${r.id}:${r.guide}:${r.delivery}`).join(',')}`;
  if (!force && key === chartKey) return;
  chartKey = key;
  plot.querySelector('svg')?.remove();
  plot.querySelector('.empty')?.remove();
  tip.hidden = true;
  const tb = $('c-table').tBodies[0];
  tb.replaceChildren(...rows.map((r) => h('tr', {},
    h('td', { text: r.name }), h('td', { text: r.guide }), h('td', { text: r.delivery }), h('td', { text: r.guide + r.delivery }))));
  if (!rows.length) {
    plot.style.height = 'auto';
    plot.prepend(h('p', { class: 'empty', text: '아직 끝난 일이 없습니다. 키오스크 체험이나 ‘요청 넣기’로 일을 시켜 보세요.' }));
    return;
  }
  const rowH = 30, bh = 16, padT = 2, padB = 22, labelW = 108, padR = 30;
  const H = padT + rows.length * rowH + padB;
  plot.style.height = `${H}px`;
  const max = Math.max(1, ...rows.map((r) => r.guide + r.delivery));
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const x = (v) => labelW + (W - labelW - padR) * (v / top);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': '목적지별로 끝난 안내·배송 건수. 표로 보기에서 숫자를 볼 수 있습니다.' });
  const plotBottom = padT + rows.length * rowH;
  for (let v = 0; v <= top; v += step) {
    svg.append(s('line', { class: v === 0 ? 'base' : 'grid', x1: x(v) + 0.5, x2: x(v) + 0.5, y1: padT, y2: plotBottom }));
    const t = s('text', { class: 'tick', x: x(v), y: H - 6, 'text-anchor': 'middle' });
    t.textContent = v;
    svg.append(t);
  }
  rows.forEach((r, i) => {
    const y = padT + i * rowH + (rowH - bh) / 2;
    const g = s('g', { class: 'col' });
    g.append(s('rect', { class: 'hitbg', x: 0, y: padT + i * rowH + 1, width: W, height: rowH - 2, rx: 4 }));
    const nm = s('text', { class: 'xl', x: labelW - 10, y: y + bh / 2 + 4, 'text-anchor': 'end' });
    nm.textContent = r.name;
    g.append(nm);
    const x0 = x(0), xg = x(r.guide), xt = x(r.guide + r.delivery);
    if (r.guide > 0) g.append(s('path', { class: 'g', d: r.delivery > 0 ? `M${x0},${y}H${xg}V${y + bh}H${x0}Z` : rightRounded(x0, y, xg - x0, bh) }));
    if (r.delivery > 0) {
      const gap = r.guide > 0 ? 2 : 0;
      g.append(s('path', { class: 'd', d: rightRounded(xg + gap, y, Math.max(1, xt - xg - gap), bh) }));
    }
    const tot = s('text', { class: 'tot', x: xt + 6, y: y + bh / 2 + 4 });
    tot.textContent = r.guide + r.delivery;
    g.append(tot);
    const hit = s('rect', { class: 'hit', x: 0, y: padT + i * rowH, width: W, height: rowH, tabindex: 0, role: 'img',
      'aria-label': `${r.name}: 안내 ${r.guide}건, 배송 ${r.delivery}건` });
    const show = () => {
      svg.querySelectorAll('.col.on').forEach((c) => c.classList.remove('on'));
      g.classList.add('on');
      tip.replaceChildren(
        h('div', { class: 't-h', text: r.name }),
        h('div', { class: 't-r' }, h('span', { class: 'key', style: 'background: var(--series-guide)' }), h('b', { text: `${r.guide}건` }), '안내'),
        h('div', { class: 't-r' }, h('span', { class: 'key', style: 'background: var(--series-deliv)' }), h('b', { text: `${r.delivery}건` }), '배송'));
      tip.hidden = false;
      tip.style.left = `${Math.min(W - tip.offsetWidth, Math.max(0, xt + 28))}px`;
      tip.style.top = `${Math.max(0, Math.min(H - tip.offsetHeight, y + bh / 2 - tip.offsetHeight / 2))}px`;
    };
    const hide = () => { g.classList.remove('on'); tip.hidden = true; };
    hit.addEventListener('pointerenter', show);
    hit.addEventListener('focus', show);
    hit.addEventListener('pointerleave', hide);
    hit.addEventListener('blur', hide);
    g.append(hit);
    svg.append(g);
  });
  plot.prepend(svg);
}
$('c-table-btn').addEventListener('click', (e) => {
  const open = e.currentTarget.getAttribute('aria-expanded') !== 'true';
  e.currentTarget.setAttribute('aria-expanded', String(open));
  e.currentTarget.textContent = open ? '표 닫기' : '표로 보기';
  $('c-table').hidden = !open;
});
new ResizeObserver(() => renderChart()).observe(plot);

// ---------------------------------------------------------------- 최근 작업
const RES_KO = { done: '완료', canceled: '취소', problem: '문제' };
function renderHistory() {
  const tb = $('hist');
  if (!sim.history.length) {
    tb.replaceChildren(h('tr', {}, h('td', { colSpan: 5, class: 'empty-cell', text: '아직 끝난 작업이 없습니다.' })));
    return;
  }
  tb.replaceChildren(...sim.history.slice(0, 12).map((t) => h('tr', {},
    h('td', { text: hhmm(t.endedAt) }),
    h('td', { text: `#${t.id}` }),
    h('td', {}, `${KIND_KO[t.kind]}: ${t.kind === 'guide' ? sim.nameOf(t.to) : `${sim.nameOf(t.from)} → ${sim.nameOf(t.to)}`}`,
      h('span', { class: 'sub', text: [t.item, t.src, t.note].filter(Boolean).join(', ') })),
    h('td', {}, h('span', { class: 'res', 'data-s': t.status, text: RES_KO[t.status] || t.status })),
    h('td', { text: t.status === 'done' ? `${Math.round(t.dist || 0)} m` : '–' }))));
}

// ---------------------------------------------------------------- 요청 넣기
const fKind = $('r-kind');
const fFrom = $('r-from');
const fTo = $('r-to');
const fItem = $('r-item');
const option = (value, text) => h('option', { value, text });
const depts = DEPTS.map(([kid]) => meta.places.find((p) => p.kioskId === kid)).filter(Boolean);
fFrom.replaceChildren(option(sim.home.id, sim.home.name.ko), ...depts.map((p) => option(p.id, p.name.ko)));
fItem.replaceChildren(...ITEMS.map((x) => option(x, x)));
function fillTo() {
  const list = fKind.value === 'delivery' ? depts : meta.places.filter((p) => p.kind !== 'home');
  const keep = fTo.value;
  fTo.replaceChildren(...list.map((p) => option(p.id, p.name.ko)));
  if (list.some((p) => p.id === keep)) fTo.value = keep;
  document.querySelectorAll('.for-deliv').forEach((el) => { el.hidden = fKind.value !== 'delivery'; });
}
fKind.addEventListener('change', fillTo);
fillTo();
$('req').addEventListener('submit', (e) => {
  e.preventDefault();
  const t = sim.request({ kind: fKind.value, to: fTo.value, from: fFrom.value, item: fItem.value });
  $('r-msg').textContent = t ? `요청 #${t.id}을 넣었습니다.` : '요청을 넣지 못했습니다. 목적지를 다시 고르세요.';
  $('r-msg').style.color = t ? '' : 'var(--alert)';
});

const toggle = $('r-toggle');
toggle.addEventListener('click', () => {
  const open = toggle.getAttribute('aria-expanded') !== 'true';
  toggle.setAttribute('aria-expanded', String(open));
  toggle.textContent = open ? '닫기' : '요청 넣기';
  $('req').hidden = !open;
  if (open) fKind.focus();
});

// ---------------------------------------------------------------- 지도 보기 버튼
document.querySelectorAll('.seg [data-view]').forEach((b) => b.addEventListener('click', () => {
  if (!map) return;
  map.setView(b.dataset.view);
  document.querySelectorAll('.seg [data-view]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
}));

// ---------------------------------------------------------------- 다시 그리기
let raf = 0;
function renderAll() {
  raf = 0;
  renderBand();
  renderTask();
  renderQueue();
  renderWaits();
  renderDevices();
  renderChart();
  renderHistory();
}
sim.on('change', () => { if (!raf) raf = requestAnimationFrame(renderAll); });
setInterval(() => { $('b-clock').textContent = clock(Date.now()); }, 1000);
setInterval(renderQueue, 15000);          // '몇 분 전' 글자 새로 고침
$('b-clock').textContent = clock(Date.now());
renderAll();

window.__mon = { sim, map, link };
