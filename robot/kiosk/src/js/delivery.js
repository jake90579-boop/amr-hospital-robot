// =========================================================================
// delivery.js — 병원 물품 배송 앱형 화면 (delivery.html)
//   의사·간호사·직원이 병원 번호로 로그인 → 홈에 '지금 할 일' 하나:
//     로봇 부르기 → (로봇 오는 중) → 로봇 도착: 보낼 곳·물품 골라 출발 → 받는 과: 도착 물품 확인
//   탭: 홈 · 받을 물품 · 보낸 물품 · 기록.  직원 관리(등록·삭제)는 로그인 화면 아래.
//   서버: POST /delivery/login · GET /delivery/state (1초마다, 헤더 X-Staff-Token) · POST /delivery/{call,send,confirm,cancel,retry}
//   입력이 있는 카드(물품 싣기·도착 확인)는 작업이 바뀔 때만 새로 만들고, 1초 갱신은 숫자만 바꾼다(입력이 안 지워지게).
//   층(2026-12-08): 앱을 열면 층 선택(1~9층)부터 → 4층(로봇·지도·과가 있는 층, data.robotFloor)은 기존 화면,
//     다른 층은 '준비 중' 껍데기. 머리의 'N층 ▾'로 언제든 층 선택으로.
//   물품 신청(2026-12-08): 탭 '물품 신청'(과) — 무슨 물품을 어디로 받을지 원무과에 메모처럼 보냄(로봇은 안 움직임).
//     원무과에서는 같은 탭이 '신청함' — 읽고 '확인했어요'·'처리 완료' + 답장. POST /delivery/request{,/ack,/done,/cancel}
// =========================================================================
import { createDeliveryMap } from './deliveryMap.js';

const $ = (id) => document.getElementById(id);
const OPEN = ['queued', 'to_caller', 'at_caller', 'to_dest', 'at_dest', 'problem'];
const TAGS = {
  queued: ['호출 대기', ''], to_caller: ['로봇 오는 중', 'blue'], at_caller: ['싣기 대기', 'green'],
  to_dest: ['배송 중', 'blue'], at_dest: ['도착 · 확인 대기', 'yellow'], returning: ['수령 완료', 'green'],
  done: ['완료', 'green'], canceled: ['취소', ''], problem: ['문제 발생', 'red'],
};

// ── 저장(브라우저가 막으면 그냥 메모리) ──
const mem = {};
function load(k) { try { return localStorage.getItem(k) || ''; } catch (_) { return mem[k] || ''; } }
function save(k, v) { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch (_) { mem[k] = v; } }

let token = load('deliveryToken');
let data = null;
let tab = 'home';
let heroKey = '';
let refs = {};
let pick = { dest: '', items: [], memo: '' };
let lastArrived = null;
let lastLoad = null;
let adminPin = '';
let robotMap = null;          // 홈 탭 '로봇 위치' 지도(처음 그릴 때 만듦)
let timer = null;
let audio = null;
let curFloor = null;          // 고른 층(null = 층 선택 화면)
let reqFormFor = '';          // 신청 탭 틀을 만든 기준(층·과) — 바뀔 때만 새로(입력이 안 지워지게)
let reqKey = '';              // 신청 목록 모양(번호·상태·답장) — 바뀔 때만 다시 그림
let reqPick = { items: [], dest: '', urgent: false };
const drafts = {};            // 원무과 답장 입력 중인 글(신청 번호 → 글)
let lastReq = null;           // 원무과: 본 적 있는 가장 큰 신청 번호(새 신청 알림)
const reqSeen = {};           // 과: 신청 번호 → 마지막으로 본 상태(원무과 확인·완료 알림)

// 서버가 층 정보를 아직 안 주면(옛 서버) 9층 · 4층만 준비로 가정
const DEFAULT_FLOORS = Array.from({ length: 9 }, (_, i) => ({ n: i + 1, ready: i === 3, depts: [] }));
const floorsOf = () => data?.floors || DEFAULT_FLOORS;
const robotFloor = () => data?.robotFloor || 4;
const isHome = () => !!data && data.me?.dept === data.homeId;
const REQ_TAGS = { new: ['원무과 확인 전', 'yellow'], read: ['원무과 확인', 'blue'], done: ['처리 완료', 'green'], canceled: ['취소', ''] };

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hhmm = (t) => { if (!t) return ''; const d = new Date(t * 1000); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const itemsLine = (items) => (items || []).map((i) => `${esc(i.type)} ${i.qty}개`).join(' · ') || '-';
const person = (p) => (p ? `${esc(p.name)}(${esc(p.role)})` : '');
const deptName = (id) => data?.depts.find((d) => d.id === id)?.name || id || '';

function toast(msg, err = false) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.toggle('err', err);
  t.classList.remove('hidden');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.add('hidden'), 3000);
}
function beep() {                                   // 물품 도착·로봇 도착 알림(소리 + 진동)
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.25].forEach((dt) => {
      const o = audio.createOscillator(); const g = audio.createGain();
      o.frequency.value = 880; g.gain.value = 0.15;
      o.connect(g); g.connect(audio.destination);
      o.start(audio.currentTime + dt); o.stop(audio.currentTime + dt + 0.15);
    });
  } catch (_) { /* 소리 못 내면 넘어감 */ }
  try { navigator.vibrate && navigator.vibrate([150, 80, 150]); } catch (_) { /* 무시 */ }
}

// ── 서버 ──
async function api(path, body) {
  const opt = body === undefined ? { headers: { 'X-Staff-Token': token } }
    : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Staff-Token': token }, body: JSON.stringify(body) };
  const r = await fetch(path, opt);
  if (r.status === 401) { logoutLocal(); return { error: '다시 로그인해 주세요' }; }
  return r.json();
}
async function act(path, body, okMsg) {
  try {
    const out = await api(path, body);
    if (out.error) toast(out.error, true); else if (okMsg) toast(okMsg);
    await refresh();
    return out;
  } catch (_) { toast('서버에 연결할 수 없습니다', true); return { error: 'net' }; }
}
async function adminApi(path, body) {
  for (let i = 0; i < 2; i++) {
    const opt = body === undefined ? { headers: { 'X-Admin-Pin': adminPin } }
      : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Admin-Pin': adminPin }, body: JSON.stringify(body) };
    const r = await fetch(path, opt);
    if (r.status !== 403) return r.json();
    const p = window.prompt('관리자 PIN 을 입력하세요');
    if (!p) return { error: 'PIN 이 필요합니다' };
    const ok = await fetch('/admin/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: p }) })
      .then((x) => x.json()).catch(() => ({}));
    if (!ok.ok) return { error: 'PIN 이 맞지 않습니다' };
    adminPin = p;
  }
  return { error: '권한이 없습니다' };
}

// ── 화면 전환 ──
function show(id) { ['login', 'floors', 'app', 'admin'].forEach((s) => $(s).classList.toggle('hidden', s !== id)); }
function logoutLocal() {
  token = ''; save('deliveryToken', ''); data = null; heroKey = ''; curFloor = null; reqFormFor = ''; reqKey = ''; lastReq = null;
  clearInterval(timer); timer = null;
  $('login-no').value = ''; show('login'); setTimeout(() => $('login-no').focus(), 50);
}
function setTab(t) {
  tab = t;
  document.querySelectorAll('.tabbar button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
  ['home', 'in', 'out', 'log', 'req'].forEach((x) => $(`tab-${x}`).classList.toggle('hidden', x !== t));
  window.scrollTo(0, 0);
}
async function refresh() {
  if (!token) return;
  try {
    const d = await api('/delivery/state');
    if (d.error) return;
    data = d;
    $('robot-strip').classList.remove('down');
    render();
  } catch (_) { $('robot-strip').classList.add('down'); $('robot-text').textContent = '서버에 연결할 수 없습니다'; }
}
function startApp() {
  // 앱을 열면 층 선택부터(2026-12-08). 알림(물품 도착 등)은 층 선택 화면에서도 1초마다 확인
  curFloor = null; heroKey = ''; reqFormFor = ''; reqKey = '';
  show('floors');
  refresh();
  clearInterval(timer); timer = setInterval(refresh, 1000);
}
function openFloor(n) {
  curFloor = n; heroKey = ''; reqFormFor = ''; reqKey = '';
  show('app'); setTab('home');
  if (data) render();
}

// ── 층 선택 ──
function renderFloors() {
  const me = data.me;
  $('f-avatar').textContent = (me.name || '?').slice(0, 1);
  $('f-name').textContent = me.name;
  $('f-sub').textContent = `${me.role} · ${me.deptName} · ${me.no}`;
  // 12-08 사용자 요청: 층 목록은 단순하게 'N층'만(준비 중 표시·흐림 효과 없음). 준비 안 된 층은 들어가면 '준비 중' 화면
  const list = [...floorsOf()].sort((a, b) => b.n - a.n);           // 건물 안내판처럼 위층부터
  const sig = list.map((f) => f.n).join(',');
  if (sig === renderFloors.sig) return;
  renderFloors.sig = sig;
  $('floor-list').innerHTML = list.map((f) => `<button class="floor" data-f="${f.n}" type="button">
      <span class="floor-n">${f.n}층</span><span class="floor-go" aria-hidden="true"></span></button>`).join('');
  $('floor-list').querySelectorAll('[data-f]').forEach((b) => { b.onclick = () => openFloor(Number(b.dataset.f)); });
}

// ── 알림(어느 화면이든): 우리 과에 물품 도착 · 로봇 도착 · 물품 신청 ──
function notify() {
  const dept = data.me.dept;
  const jobs = data.jobs;
  const myCall = jobs.find((j) => j.caller === dept && ['queued', 'to_caller', 'at_caller'].includes(j.status));
  const arrived = jobs.find((j) => j.dest === dept && j.status === 'at_dest');
  if (arrived && arrived.id !== lastArrived) { beep(); toast('우리 과로 물품이 도착했어요'); }
  lastArrived = arrived ? arrived.id : null;
  if (myCall && myCall.status === 'at_caller' && myCall.id !== lastLoad) { beep(); toast('로봇이 도착했어요'); }
  lastLoad = myCall && myCall.status === 'at_caller' ? myCall.id : null;
  document.title = arrived ? '(물품 도착) 물품 배송' : '물품 배송';
  const reqs = data.requests || [];
  if (isHome()) {                                     // 원무과: 새 신청이 오면 소리
    const maxId = reqs.reduce((m, q) => Math.max(m, q.id), 0);
    if (lastReq !== null && reqs.some((q) => q.id > lastReq && q.status === 'new')) { beep(); toast('새 물품 신청이 왔어요'); }
    lastReq = Math.max(lastReq ?? 0, maxId);
  } else {                                            // 과: 원무과가 확인·처리하면 알림
    reqs.forEach((q) => {
      const was = reqSeen[q.id];
      if (was && was !== q.status && (q.status === 'read' || q.status === 'done')) {
        toast(q.status === 'read' ? '원무과가 물품 신청을 확인했어요' : '원무과가 물품 신청을 처리했어요');
      }
      reqSeen[q.id] = q.status;
    });
  }
}

// ── 준비 중인 층(껍데기) ──
function renderShell() {
  const n = curFloor;
  const rf = robotFloor();
  $('robot-text').textContent = `${n}층에는 아직 배송 로봇이 없어요 (로봇은 ${rf}층에서 운영 중)`;
  $('robot-line').classList.add('hidden');
  ['badge-in', 'badge-req'].forEach((b) => $(b).classList.add('hidden'));
  const key = `shell:${n}`;
  if (heroKey === key) return;
  heroKey = key; refs = {}; reqFormFor = ''; reqKey = '';
  $('home-hero').innerHTML = `<div class="card hero shell-hero"><div class="hero-ico i-map"></div>
    <p class="title">${n}층은 준비 중이에요</p>
    <p class="muted">이 층의 지도·과·로봇이 등록되면 여기서 로봇을 부르고 물품을 보내고 받을 수 있어요.</p>
    <button class="btn primary block" id="go-ready" type="button">${rf}층으로 가기</button></div>`;
  $('go-ready').onclick = () => openFloor(rf);
  $('map-card').classList.add('hidden');
  $('home-extra').innerHTML = `<div class="card"><div class="dmap-head"><span class="dmap-title">${n}층 지도</span></div>
    <div class="shell-box">지도 준비 중</div></div>`;
  const empty = (t) => `<p class="empty">${n}층은 준비 중이에요<br><span class="small">${t}</span></p>`;
  $('tab-in').innerHTML = empty('이 층으로 오는 물품이 여기에 보여요');
  $('tab-out').innerHTML = empty('이 층에서 보낸 물품이 여기에 보여요');
  $('tab-log').innerHTML = empty('배송 기록이 여기에 보여요');
  $('tab-req').innerHTML = empty(isHome() ? '받은 물품 신청이 여기에 보여요' : '원무과에 물품을 신청할 수 있어요');
}

// ── 그리기 ──
function render() {
  renderFloors();
  notify();
  if (curFloor == null) return;                       // 층 선택 화면
  const me = data.me;
  const r = data.robot;
  $('avatar').textContent = (me.name || '?').slice(0, 1);
  $('me-name').textContent = me.name;
  $('me-sub').textContent = `${me.role} · ${me.deptName} · ${me.no}`;
  $('floor-btn').textContent = `${curFloor}층`;
  $('req-tab-label').textContent = isHome() ? '신청함' : '물품 신청';
  if (curFloor !== robotFloor()) { renderShell(); return; }
  $('map-card').classList.remove('hidden');
  const moving = ['moving', 'returning'].includes(r.state) && typeof r.progress === 'number';
  $('robot-text').textContent = `${r.label}${moving && typeof r.remaining_m === 'number' ? ` · ${r.remaining_m.toFixed(0)} m 남음` : ''}`;
  $('robot-line').classList.toggle('hidden', !moving);
  if (moving) $('robot-line').firstElementChild.style.width = `${Math.round(r.progress * 100)}%`;

  const dept = me.dept;
  const jobs = data.jobs;
  const myCall = jobs.find((j) => j.caller === dept && ['queued', 'to_caller', 'at_caller'].includes(j.status));
  const arrived = jobs.find((j) => j.dest === dept && j.status === 'at_dest');
  const problem = jobs.find((j) => j.status === 'problem' && (j.caller === dept || j.dest === dept));
  const incoming = jobs.filter((j) => j.dest === dept && ['to_dest', 'at_dest'].includes(j.status));

  let key; let build;
  if (arrived) { key = `arrived:${arrived.id}`; build = () => heroArrived(arrived); }
  else if (myCall && myCall.status === 'at_caller') { key = `load:${myCall.id}`; build = () => heroLoad(myCall); }
  else if (problem) { key = `problem:${problem.id}`; build = () => heroProblem(problem); }
  else if (incoming.some((j) => j.status === 'to_dest')) {
    const j = incoming.find((x) => x.status === 'to_dest');
    key = `incoming:${j.id}:${myCall ? myCall.id : ''}`; build = () => heroIncoming(j, myCall);
  } else if (myCall) { key = `coming:${myCall.id}:${myCall.status}`; build = () => heroComing(myCall); }
  else {
    const busy = !!r.mission || !['idle', ''].includes(r.state);
    key = `idle:${busy}:${data.queue.length}`; build = () => heroIdle(busy);
  }
  if (key !== heroKey) { heroKey = key; refs = {}; build(); }
  if (refs.update) refs.update(r, jobs);
  if (!robotMap) robotMap = createDeliveryMap($('map-card'));
  robotMap.update(data);

  $('badge-in').textContent = String(incoming.length);
  $('badge-in').classList.toggle('hidden', incoming.length === 0);
  renderIn(jobs, r);
  renderOut(jobs, r);
  renderLog(jobs);
  renderHomeExtra(incoming, jobs);
  renderReq();
}

// 문(전자석) 상태 한 줄 — 물품 싣기·수령 확인 화면에서. data.lock = 서버의 lock_view()
function lockLine(job) {
  const l = data.lock || {};
  const el = $('lock-line');
  if (!el) return;
  let text; let cls;
  if (l.job !== job.id || l.target !== 'unlock') { text = '문 잠김'; cls = 'locked'; }
  else if (l.locked === false) { text = job.status === 'at_caller' ? '문 열림 — 물품을 넣고 문을 닫은 뒤 [출발하기]를 눌러 주세요' : '문 열림 — 물품을 꺼내고 문을 닫은 뒤 [정상 도착 확인]을 눌러 주세요'; cls = 'open'; }
  else if (l.locked === true) { text = `문 여는 중… ${l.why ? `(${l.why})` : ''}`; cls = 'locked'; }
  else { text = '문 상태를 알 수 없어요(잠금 장치 응답 없음)'; cls = 'unknown'; }
  el.textContent = text;
  el.className = `lock-line ${cls}`;
}

// 고른 물품 줄(이름 · − 수량 + · ✕) — 물품 싣기·물품 신청에서 같이 씀. 바뀌면 after() 로 다시 그림
function drawPicked(el, items, after) {
  el.innerHTML = items.map((it, i) => `<div class="picked-row"><span class="name">${esc(it.type)}</span>
    <span class="step"><button type="button" data-m="${i}" aria-label="하나 줄이기"></button><span>${it.qty}</span><button type="button" data-p="${i}" aria-label="하나 늘리기"></button></span>
    <button class="x" type="button" data-x="${i}" aria-label="빼기"></button></div>`).join('');
  el.querySelectorAll('[data-m]').forEach((b) => { b.onclick = () => { const it = items[b.dataset.m]; it.qty = Math.max(1, it.qty - 1); after(); }; });
  el.querySelectorAll('[data-p]').forEach((b) => { b.onclick = () => { const it = items[b.dataset.p]; it.qty = Math.min(99, it.qty + 1); after(); }; });
  el.querySelectorAll('[data-x]').forEach((b) => { b.onclick = () => { items.splice(Number(b.dataset.x), 1); after(); }; });
}

function heroBox(cls, icon, title, sub) {
  const home = $('home-hero');
  home.innerHTML = `<div class="card hero ${cls}" id="hero"><div class="hero-ico i-${icon}" aria-hidden="true"></div>
    <p class="title">${title}</p><p class="muted" id="hero-sub">${sub}</p><div id="hero-body"></div></div>`;
  return $('hero-body');
}

function heroIdle(busy) {
  const home = data.me.dept === data.homeId;
  const sub = busy
    ? `지금 다른 일을 하고 있어요. 부르면 차례대로 와요.${data.queue.length ? ` (기다리는 호출 ${data.queue.length}건)` : ''}`
    : (home ? '로봇이 원무과에 있으면 바로 물품을 실을 수 있어요.' : '물품을 보낼 때 부르세요. 우리 과로 와서 기다려요.');
  const body = heroBox('', 'robot', '로봇 부르기', sub);
  body.innerHTML = '<button class="btn primary block" id="call-btn" type="button">로봇 부르기</button>';
  $('call-btn').onclick = () => act('/delivery/call', {}, '로봇을 불렀어요');
}

function heroComing(job) {
  const queued = job.status === 'queued';
  const body = heroBox('blue', queued ? 'clock' : 'robot', queued ? '호출이 접수됐어요' : '로봇이 오고 있어요', '');
  body.innerHTML = `${queued ? '' : '<div class="bar"><div id="hero-bar"></div></div>'}
    <div class="btn-row"><button class="btn soft" id="cancel-btn" type="button">호출 취소</button></div>`;
  $('cancel-btn').onclick = () => {
    if (window.confirm('호출을 취소할까요?')) act('/delivery/cancel', { job: job.id }, '호출을 취소했어요');
  };
  refs.update = (r) => {
    if (queued) {
      // 기다리는 이유를 구분(12-08): 예전엔 로봇의 원무과 복귀도 '앞에 1건'으로 세어 다른 호출이 있는 것처럼 보였음
      const before = data.queue.indexOf(job.id);          // 나보다 먼저 부른 곳
      const m = r.mission;
      let t = m && m.phase === 'homing' ? '로봇이 원무과로 돌아오는 중이에요. 돌아오면 바로 출발해요'
        : m ? '로봇이 다른 배송을 하고 있어요. 끝나면 와요' : '곧 출발해요';
      if (before > 0) t += ` · 먼저 부른 곳 ${before}곳`;
      $('hero-sub').textContent = t;
    } else {
      const m = typeof r.remaining_m === 'number' && r.state === 'moving' ? `약 ${r.remaining_m.toFixed(0)} m 남았어요` : '출발 준비 중이에요';
      $('hero-sub').textContent = m;
      if (typeof r.progress === 'number' && r.state === 'moving') $('hero-bar').style.width = `${Math.round(r.progress * 100)}%`;
    }
  };
}

function heroIncoming(job, myCall) {
  const body = heroBox('blue', 'box', '우리 과로 물품이 오고 있어요',
    `${esc(job.callerName)} · ${person(job.sent_by)} 님이 보냄 · ${hhmm(job.t?.to_dest)} 출발`);
  body.innerHTML = `<ul class="items">${job.items.map((i) => `<li>${esc(i.type)} <b>${i.qty}개</b></li>`).join('')}</ul>
    <div class="bar"><div id="hero-bar"></div></div><p class="muted small" id="hero-far" style="margin:0"></p>
    ${myCall ? `<p class="muted small" style="margin:10px 0 0">우리 과 호출: ${esc(myCall.statusKo)} — 이 배송이 끝나면 차례대로 와요.</p>`
    : '<div class="btn-row"><button class="link" id="call-btn" type="button">로봇 부르기(이 배송 뒤 차례대로)</button></div>'}`;
  if (!myCall) $('call-btn').onclick = () => act('/delivery/call', {}, '로봇을 불렀어요');
  refs.update = (r) => {
    const mine = r.mission && r.mission.job === job.id && r.state === 'moving';
    $('hero-far').textContent = mine && typeof r.remaining_m === 'number' ? `약 ${r.remaining_m.toFixed(0)} m 남았어요` : '출발 준비 중이에요';
    if (mine && typeof r.progress === 'number') $('hero-bar').style.width = `${Math.round(r.progress * 100)}%`;
  };
}

function heroLoad(job) {
  pick = { dest: '', items: [], memo: '' };
  const body = heroBox('green', 'check', '로봇이 도착했어요', '물품을 싣고 보낼 곳을 골라 주세요.');
  const dests = data.depts.filter((d) => d.id !== data.me.dept);
  body.innerHTML = `
    <p class="lock-line" id="lock-line"></p>
    <div class="section-label">1. 보낼 곳</div>
    <div class="chips" id="dest-chips">${dests.map((d) => `<button class="chip" data-d="${esc(d.id)}" type="button">${esc(d.name)}</button>`).join('')}</div>
    <div class="section-label">2. 물품 (누르면 추가)</div>
    <div class="chips" id="type-chips">${data.itemTypes.map((t) => `<button class="chip add" data-t="${esc(t)}" type="button">${esc(t)}</button>`).join('')}</div>
    <div class="picked" id="picked"></div>
    <div class="section-label">메모 (선택)</div>
    <input class="text-input" id="send-memo" maxlength="100" placeholder="예: 냉장 보관 (개인정보는 적지 마세요)">
    <button class="btn success block" id="send-btn" type="button" style="margin-top:16px" disabled>출발하기</button>
    <div class="btn-row"><button class="link" id="cancel-btn" type="button">호출 취소</button></div>`;
  const refresh2 = () => {
    document.querySelectorAll('#dest-chips .chip').forEach((c) => c.classList.toggle('on', c.dataset.d === pick.dest));
    drawPicked($('picked'), pick.items, refresh2);
    $('send-btn').disabled = !(pick.dest && pick.items.length);
  };
  document.querySelectorAll('#dest-chips .chip').forEach((c) => { c.onclick = () => { pick.dest = c.dataset.d; refresh2(); }; });
  document.querySelectorAll('#type-chips .chip').forEach((c) => {
    c.onclick = () => {
      const it = pick.items.find((x) => x.type === c.dataset.t);
      if (it) it.qty = Math.min(99, it.qty + 1); else pick.items.push({ type: c.dataset.t, qty: 1 });
      refresh2();
    };
  });
  $('send-btn').onclick = async () => {
    const memo = $('send-memo').value.trim();
    if (!window.confirm(`${deptName(pick.dest)}(으)로 보낼까요?\n${pick.items.map((i) => `${i.type} ${i.qty}개`).join(', ')}\n\n문을 닫았는지 확인해 주세요. 출발하면 문이 잠겨요.`)) return;
    $('send-btn').disabled = true;
    const out = await act('/delivery/send', { job: job.id, dest: pick.dest, items: pick.items, memo }, `${deptName(pick.dest)}(으)로 출발해요`);
    if (out.error) $('send-btn').disabled = false;
  };
  $('cancel-btn').onclick = () => {
    if (window.confirm('호출을 취소할까요? 로봇이 원무과로 돌아갑니다.')) act('/delivery/cancel', { job: job.id }, '호출을 취소했어요');
  };
  refs.update = () => lockLine(job);
  refresh2();
}

function heroArrived(job) {
  const body = heroBox('yellow', 'box', '물품이 도착했어요',
    `${esc(job.callerName)} · ${person(job.sent_by)} 님이 보냄 · ${hhmm(job.t?.to_dest)} 출발`);
  body.innerHTML = `<p class="lock-line" id="lock-line"></p>
    <ul class="items">${job.items.map((i) => `<li>${esc(i.type)} <b>${i.qty}개</b></li>`).join('')}</ul>
    ${job.send_memo ? `<p class="req-memo"><span class="req-k">보낸 메모</span>${esc(job.send_memo)}</p>` : ''}
    <input class="text-input" id="recv-memo" maxlength="100" placeholder="메모 (선택, 예: 1개 파손)">
    <button class="btn success block" id="ok-btn" type="button" style="margin-top:12px">정상 도착 확인</button>
    <p class="muted small" style="margin:8px 0 0">확인자 ${esc(data.me.name)}. 확인하면 문이 잠기고 로봇이 원무과로 돌아가요.</p>`;
  refs.update = () => lockLine(job);
  $('ok-btn').onclick = () => act('/delivery/confirm', { job: job.id, memo: $('recv-memo').value.trim() },
    job.dest === data.homeId ? '수령을 확인했어요' : '수령을 확인했어요. 로봇이 원무과로 돌아가요');
}

function heroProblem(job) {
  const body = heroBox('red', 'alert', '로봇이 멈췄어요', esc(job.problem || '목적지에 가지 못했어요'));
  body.innerHTML = `<div class="btn-row"><button class="btn primary" id="retry-btn" type="button">다시 시도</button>
    <button class="btn soft" id="cancel-btn" type="button">취소하고 원무과로</button></div>`;
  $('retry-btn').onclick = () => act('/delivery/retry', { job: job.id }, '다시 출발해요');
  $('cancel-btn').onclick = () => {
    if (window.confirm('이 배송을 취소하고 로봇을 원무과로 돌려보낼까요?')) act('/delivery/cancel', { job: job.id }, '취소했어요');
  };
}

function renderHomeExtra(incoming, jobs) {
  const box = $('home-extra');
  if (!box) return;
  const dept = data.me.dept;
  const coming = incoming.filter((j) => j.status === 'to_dest');
  const sending = jobs.filter((j) => j.caller === dept && ['to_dest', 'at_dest'].includes(j.status));
  const rows = [];
  if (coming.length > 1) rows.push(`<button class="card link-card" data-go="in" type="button"><span>우리 과로 오는 물품 <b>${coming.length}건</b> 배송 중</span></button>`);
  if (sending.length) rows.push(`<button class="card link-card" data-go="out" type="button"><span>보낸 물품 <b>${sending.length}건</b>, ${esc(sending[0].statusKo)}</span></button>`);
  const reqs = (data.requests || []).filter((q) => ['new', 'read'].includes(q.status));
  if (isHome()) {
    const fresh = reqs.filter((q) => q.status === 'new');
    if (fresh.length) rows.push(`<button class="card link-card req-link" data-go="req" type="button"><span>새 물품 신청 <b>${fresh.length}건</b>${fresh.some((q) => q.urgent) ? ' <span class="tag red">급함 있음</span>' : ''}</span></button>`);
  } else if (reqs.length) {
    const waiting = reqs.filter((q) => q.status === 'new').length;
    rows.push(`<button class="card link-card" data-go="req" type="button"><span>원무과에 신청한 물품 <b>${reqs.length}건</b>, ${waiting ? `확인 전 ${waiting}건` : '원무과가 모두 확인'}</span></button>`);
  }
  box.innerHTML = rows.join('');
  box.querySelectorAll('[data-go]').forEach((b) => { b.onclick = () => setTab(b.dataset.go); });
}

function jobCard(j, route, extra = '', r = null) {
  const [label, cls] = TAGS[j.status] || [j.statusKo, ''];
  const far = r && r.mission && r.mission.job === j.id && r.state === 'moving' && typeof r.remaining_m === 'number'
    ? ` · ${r.remaining_m.toFixed(0)} m` : '';
  const meta = [`#${j.id}`, hhmm(j.created), j.called_by && `호출 ${person(j.called_by)}`, j.sent_by && `보냄 ${person(j.sent_by)}`,
    j.confirmed_by && `확인 ${person(j.confirmed_by)}`, j.canceled_by && `취소 ${person(j.canceled_by)}`,
    j.memo && `메모: ${esc(j.memo)}`].filter(Boolean).map((m) => `<span>${m}</span>`).join('');
  return `<div class="card job"><div class="job-top"><span class="job-route">${route}</span><span class="tag ${cls}">${label}${far}</span></div>
    ${j.items.length ? `<div class="job-items">${itemsLine(j.items)}</div>` : ''}
    <div class="job-meta">${meta}</div>${extra}</div>`;
}

function renderIn(jobs, r) {
  const dept = data.me.dept;
  const list = jobs.filter((j) => j.dest === dept && (['to_dest', 'at_dest'].includes(j.status) || (j.status === 'problem' && j.problem_phase === 'to_dest')));
  $('tab-in').innerHTML = list.length ? list.map((j) => jobCard(j, `${esc(j.callerName)} → 우리 과`,
    j.status === 'at_dest' ? '<button class="btn success block" data-home type="button" style="margin-top:10px">확인하러 가기</button>' : '', r)).join('')
    : '<p class="empty">우리 과로 오고 있는 물품이 없어요</p>';
  $('tab-in').querySelectorAll('[data-home]').forEach((b) => { b.onclick = () => setTab('home'); });
}

function renderOut(jobs, r) {
  const dept = data.me.dept;
  const list = jobs.filter((j) => j.caller === dept && OPEN.includes(j.status));
  $('tab-out').innerHTML = list.length ? list.map((j) => jobCard(j, `우리 과 → ${j.dest ? esc(j.destName) : '보낼 곳 미정'}`, '', r)).join('')
    : '<p class="empty">진행 중인 보낸 물품이 없어요</p>';
}

function renderLog(jobs) {
  const dept = data.me.dept;
  const list = jobs.filter((j) => (j.caller === dept || j.dest === dept) && ['done', 'canceled', 'returning'].includes(j.status))
    .sort((a, b) => b.id - a.id).slice(0, 30);
  $('tab-log').innerHTML = list.length ? list.map((j) => jobCard(j, `${esc(j.callerName)} → ${esc(j.destName || '-')}`)).join('')
    : '<p class="empty">오늘 기록이 없어요</p>';
}

// ── 물품 신청(과) · 신청함(원무과) ──
function renderReq() {
  const reqs = data.requests || [];
  const home = isHome();
  const fresh = home ? reqs.filter((q) => q.status === 'new').length : 0;
  $('badge-req').textContent = String(fresh);
  $('badge-req').classList.toggle('hidden', fresh === 0);
  const formFor = `${curFloor}:${data.me.dept}`;
  if (reqFormFor !== formFor) {                        // 틀은 층·과가 바뀔 때만 새로(입력 중인 신청이 안 지워지게)
    reqFormFor = formFor; reqKey = '';
    $('tab-req').innerHTML = home
      ? `<div class="req-head"><h2>받은 물품 신청</h2>
         <p class="muted small">각 과에서 보낸 신청이에요. 로봇은 움직이지 않아요 — 읽고 준비한 뒤 배송은 따로 해 주세요.</p></div>
         <div id="req-list"></div>`
      : '<div id="req-form"></div><h2 class="req-sub">우리 과 신청 내역</h2><div id="req-list"></div>';
    if (!home) buildReqForm();
  }
  const sig = JSON.stringify(reqs.map((q) => [q.id, q.status, q.reply || '']));
  if (sig === reqKey) return;                           // 목록이 그대로면 안 건드림(답장 입력 유지)
  reqKey = sig;
  const focus = document.activeElement && document.activeElement.id;
  if (home) renderInbox(reqs); else renderMyReqs(reqs);
  if (focus && $(focus)) $(focus).focus();
}

function reqCard(q, extra = '') {
  const home = isHome();
  const open = ['new', 'read'].includes(q.status);
  const [label, cls] = home && q.status === 'new' ? ['새 신청', 'red'] : (REQ_TAGS[q.status] || [q.statusKo, '']);
  const meta = [`#${q.id}`, `${hhmm(q.created)} ${person(q.by)}`,
    q.read_by && q.status !== 'canceled' && `확인 ${person(q.read_by)} ${hhmm(q.t?.read)}`,
    q.done_by && `완료 ${hhmm(q.t?.done)}`, q.canceled_by && `취소 ${person(q.canceled_by)}`].filter(Boolean).map((m) => `<span>${m}</span>`).join('');
  return `<div class="card job req${q.urgent && open ? ' urgent' : ''}">
    <div class="job-top"><span class="job-route">${home ? `${esc(q.deptName)} 신청` : '원무과에 신청'}${q.urgent ? ' <span class="tag red">급함</span>' : ''}</span>
      <span class="tag ${cls}">${label}</span></div>
    <div class="req-dest"><span class="req-k">받을 곳</span>${esc(q.destName)}</div>
    ${q.items.length ? `<div class="job-items">${itemsLine(q.items)}</div>` : ''}
    ${q.memo ? `<p class="req-memo">${esc(q.memo)}</p>` : ''}
    ${q.reply ? `<p class="req-reply"><span class="req-k">원무과 답장</span>${esc(q.reply)}</p>` : ''}
    <div class="job-meta">${meta}</div>${extra}</div>`;
}

function buildReqForm() {
  const dests = data.depts.filter((d) => d.id !== data.homeId);
  reqPick = { items: [], dest: data.me.dept, urgent: false };
  $('req-form').innerHTML = `<div class="card">
    <h2>원무과에 물품 신청</h2>
    <p class="muted small" style="margin:-4px 0 0">로봇이 바로 오지 않아요. 원무과가 신청을 읽고 준비해서 보내 줘요.</p>
    <div class="section-label">1. 필요한 물품 (누르면 추가)</div>
    <div class="chips" id="rq-types">${data.itemTypes.map((t) => `<button class="chip add" data-t="${esc(t)}" type="button">${esc(t)}</button>`).join('')}</div>
    <div class="free-add"><input class="text-input" id="rq-free" maxlength="30" placeholder="직접 입력 (예: 주사기 5cc)">
      <button class="btn soft" id="rq-free-add" type="button">추가</button></div>
    <div class="picked" id="rq-picked"></div>
    <div class="section-label">2. 받을 곳</div>
    <div class="chips" id="rq-dests">${dests.map((d) => `<button class="chip" data-d="${esc(d.id)}" type="button">${esc(d.name)}${d.id === data.me.dept ? ' (우리 과)' : ''}</button>`).join('')}</div>
    <div class="section-label">3. 메모 (선택)</div>
    <textarea class="text-input" id="rq-memo" maxlength="200" rows="3" placeholder="예: 내일 오전까지 필요해요 (환자 개인정보는 적지 마세요)"></textarea>
    <button class="chip urgent" id="rq-urgent" type="button">급해요</button>
    <button class="btn primary block" id="rq-send" type="button" style="margin-top:14px" disabled>원무과로 신청 보내기</button>
  </div>`;
  const redraw = () => {
    document.querySelectorAll('#rq-dests .chip').forEach((c) => c.classList.toggle('on', c.dataset.d === reqPick.dest));
    $('rq-urgent').classList.toggle('on', reqPick.urgent);
    drawPicked($('rq-picked'), reqPick.items, redraw);
    $('rq-send').disabled = !(reqPick.dest && (reqPick.items.length || $('rq-memo').value.trim()));
  };
  const addItem = (name) => {
    const t = String(name || '').trim().slice(0, 30);
    if (!t) return;
    const it = reqPick.items.find((x) => x.type === t);
    if (it) it.qty = Math.min(99, it.qty + 1); else reqPick.items.push({ type: t, qty: 1 });
    redraw();
  };
  document.querySelectorAll('#rq-types .chip').forEach((c) => { c.onclick = () => addItem(c.dataset.t); });
  $('rq-free-add').onclick = () => { addItem($('rq-free').value); $('rq-free').value = ''; };
  $('rq-free').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('rq-free-add').click(); } };
  document.querySelectorAll('#rq-dests .chip').forEach((c) => { c.onclick = () => { reqPick.dest = c.dataset.d; redraw(); }; });
  $('rq-urgent').onclick = () => { reqPick.urgent = !reqPick.urgent; redraw(); };
  $('rq-memo').oninput = redraw;
  $('rq-send').onclick = async () => {
    const memo = $('rq-memo').value.trim();
    const lines = reqPick.items.map((i) => `${i.type} ${i.qty}개`).join(', ') || '(물품은 메모 참고)';
    if (!window.confirm(`원무과로 물품을 신청할까요?\n${lines}\n받을 곳: ${deptName(reqPick.dest)}${reqPick.urgent ? '\n(급함)' : ''}`)) return;
    $('rq-send').disabled = true;
    const out = await act('/delivery/request', { items: reqPick.items, dest: reqPick.dest, memo, urgent: reqPick.urgent }, '원무과로 신청을 보냈어요');
    if (out.error) { $('rq-send').disabled = false; return; }
    buildReqForm();                                     // 양식 비우기
  };
  redraw();
}

function renderMyReqs(reqs) {
  const list = [...reqs].sort((a, b) => {
    const o = (q) => (['new', 'read'].includes(q.status) ? 0 : 1);
    return o(a) - o(b) || b.id - a.id;
  });
  $('req-list').innerHTML = list.length ? list.map((q) => reqCard(q, ['new', 'read'].includes(q.status)
    ? `<div class="btn-row"><button class="link danger" data-cancel="${q.id}" type="button">신청 취소</button></div>` : '')).join('')
    : '<p class="empty">원무과에 신청한 물품이 없어요</p>';
  $('req-list').querySelectorAll('[data-cancel]').forEach((b) => {
    b.onclick = () => {
      if (window.confirm('이 물품 신청을 취소할까요?')) act('/delivery/request/cancel', { req: Number(b.dataset.cancel) }, '신청을 취소했어요');
    };
  });
}

function renderInbox(reqs) {
  const open = reqs.filter((q) => ['new', 'read'].includes(q.status))
    .sort((a, b) => (b.urgent - a.urgent) || ((a.status === 'new' ? 0 : 1) - (b.status === 'new' ? 0 : 1)) || a.id - b.id);
  const past = reqs.filter((q) => !['new', 'read'].includes(q.status)).sort((a, b) => b.id - a.id).slice(0, 30);
  const actions = (q) => `<div class="req-actions">
      <input class="text-input" id="reply-${q.id}" data-reply="${q.id}" maxlength="100" placeholder="답장 (선택, 예: 오후 2시에 보낼게요)" value="${esc(drafts[q.id] || '')}">
      <div class="btn-row">${q.status === 'new' ? `<button class="btn soft" data-ack="${q.id}" type="button">확인했어요</button>` : ''}
        <button class="btn success" data-done="${q.id}" type="button">처리 완료</button></div></div>`;
  $('req-list').innerHTML = (open.length ? open.map((q) => reqCard(q, actions(q))).join('') : '<p class="empty">처리할 물품 신청이 없어요</p>')
    + (past.length ? `<h2 class="req-sub">지난 신청 (최근 ${3}일)</h2>${past.map((q) => reqCard(q)).join('')}` : '');
  const box = $('req-list');
  box.querySelectorAll('[data-reply]').forEach((i) => { i.oninput = () => { drafts[i.dataset.reply] = i.value; }; });
  const send = async (path, id, msg) => {
    const reply = (drafts[id] || '').trim();
    delete drafts[id];                                  // 보내자마자 비움(새로 그릴 때 남지 않게) — 실패하면 되돌림
    const out = await act(path, { req: Number(id), reply }, msg);
    if (out.error && reply) drafts[id] = reply;
  };
  box.querySelectorAll('[data-ack]').forEach((b) => { b.onclick = () => send('/delivery/request/ack', b.dataset.ack, '확인했어요 — 신청한 과에 알려요'); });
  box.querySelectorAll('[data-done]').forEach((b) => {
    b.onclick = () => { if (window.confirm('이 신청을 처리 완료로 바꿀까요?')) send('/delivery/request/done', b.dataset.done, '처리 완료로 바꿨어요'); };
  });
}

// ── 직원 관리 ──
async function openAdmin() {
  const d = await adminApi('/delivery/staff');
  if (d.error) { toast(d.error, true); return; }
  show('admin');
  $('st-role').innerHTML = d.roles.map((r) => `<option>${esc(r)}</option>`).join('');
  $('st-dept').innerHTML = d.depts.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('');
  $('staff-list').innerHTML = d.depts.map((x) => {
    const rows = d.staff.filter((s) => s.dept === x.id);
    return `<div class="card"><h2>${esc(x.name)} <span class="muted small">${rows.length}명</span></h2>${rows.map((s) => `<div class="staff-row">
      <span><b>${esc(s.no)}</b>&ensp;${esc(s.name)} <span class="muted small">${esc(s.role)}</span></span>
      <button class="link danger" data-del="${esc(s.no)}" type="button">삭제</button></div>`).join('') || '<p class="muted small">등록된 직원이 없어요</p>'}</div>`;
  }).join('');
  $('staff-list').querySelectorAll('[data-del]').forEach((b) => {
    b.onclick = async () => {
      if (!window.confirm(`${b.dataset.del} 번 직원을 삭제할까요?`)) return;
      const out = await adminApi('/delivery/staff/remove', { no: b.dataset.del });
      if (out.error) toast(out.error, true); else { toast('삭제했어요'); openAdmin(); }
    };
  });
}
$('st-add').onclick = async () => {
  const out = await adminApi('/delivery/staff/add', {
    no: $('st-no').value.trim(), name: $('st-name').value.trim(), role: $('st-role').value, dept: $('st-dept').value,
  });
  if (out.error) { toast(out.error, true); return; }
  toast('추가했어요'); $('st-no').value = ''; $('st-name').value = ''; openAdmin();
};
$('open-admin').onclick = openAdmin;
$('admin-back').onclick = () => (token ? startApp() : show('login'));

// ── 로그인 ──
$('login-form').onsubmit = async (e) => {
  e.preventDefault();
  try { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); } catch (_) { /* 소리 준비 실패 무시 */ }
  const no = $('login-no').value.trim();
  if (!no) return;
  try {
    const out = await fetch('/delivery/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ no }) }).then((r) => r.json());
    if (out.error) { $('login-err').textContent = out.error; return; }
    $('login-err').textContent = '';
    token = out.token; save('deliveryToken', token);
    startApp();
  } catch (_) { $('login-err').textContent = '서버에 연결할 수 없습니다'; }
};
const doLogout = async () => {
  if (!window.confirm('로그아웃할까요?')) return;
  try { await api('/delivery/logout', {}); } catch (_) { /* 무시 */ }
  logoutLocal();
};
$('logout').onclick = doLogout;
$('f-logout').onclick = doLogout;
$('floor-btn').onclick = () => { curFloor = null; heroKey = ''; renderFloors.sig = ''; show('floors'); if (data) render(); window.scrollTo(0, 0); };
document.querySelectorAll('.tabbar button').forEach((b) => { b.onclick = () => setTab(b.dataset.tab); });

if (token) startApp(); else logoutLocal();
