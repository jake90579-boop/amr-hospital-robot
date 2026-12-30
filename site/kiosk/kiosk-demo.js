// =========================================================================
// kiosk-demo.js — 키오스크 체험 페이지.
//   왼쪽: 실제 키오스크 화면(app/, 1920×1080 을 줄여서) · 오른쪽: 3D 지도, 글자 입력, 로봇이 하는 일 기록.
//   키오스크 화면의 서버 요청은 demo-bridge.js → window.kioskDemo.handle → demo-server.js 로 온다.
// =========================================================================
import { createMap3D } from '../assets/js/map3d.js';
import { createSpeech } from './speech.js';
import { createDemoServer } from './demo-server.js';
import { createLink } from '../assets/js/demo-link.js';

const $ = (id) => document.getElementById(id);
const stage = $('kd-stage');
const frame = $('kd-frame');
const iframe = $('kiosk');
const input = $('kd-input');
const ear = $('kd-ear');
const logEl = $('kd-log');

// ---------------------------------------------------------------- 기록
function log(text, kind = '') {
  const li = document.createElement('li');
  li.dataset.kind = kind;
  const t = document.createElement('time');
  const d = new Date();
  t.textContent = [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
  li.append(t, document.createTextNode(text));
  logEl.prepend(li);
  while (logEl.children.length > 60) logEl.lastChild.remove();
}

// ---------------------------------------------------------------- 듣기 상태 표시
let started = false;
let lastKey = 0;
let deniedShown = false;
input.addEventListener('input', () => { lastKey = Date.now(); });
const isTyping = () => document.activeElement === input && (input.value.trim() !== '' || Date.now() - lastKey < 4000);

function renderEar(s) {
  if (!started) return;
  let text;
  let tone = '';
  if (s.listening && (s.phase === 'open' || s.phase === 'speech')) {
    text = s.typedOnly ? '지금 입력하세요. 마이크 없이 글자로 진행합니다.' : '지금 말하세요. 글자로 입력해도 됩니다.';
    tone = 'go';
  } else if (s.listening && s.phase === 'think') {
    text = '알아듣는 중…';
    tone = 'go';
  } else if (s.listening) {
    text = '마이크를 여는 중…';
  } else if (s.talking) {
    text = '로봇이 말하는 중입니다. 끝나면 말할 차례가 옵니다.';
    tone = 'hold';
  } else {
    text = '지금은 듣지 않습니다. 키오스크 화면에서 메뉴를 고르세요.';
  }
  ear.textContent = text;
  ear.dataset.tone = tone;
  if (s.micDenied && !deniedShown) {
    deniedShown = true;
    log(s.sttSupported ? '마이크를 쓸 수 없어 글자 입력으로 진행합니다.' : '이 브라우저는 음성 인식을 지원하지 않아 글자 입력으로 진행합니다.', '');
  }
}
const speech = createSpeech({ onState: renderEar, isTyping });

// ---------------------------------------------------------------- 가짜 서버 → 키오스크 화면 불러오기
let map = null;
const meta = await fetch('../assets/map/map_meta.json').then((r) => r.json());
// 같은 브라우저에 통합 관제 탭이 열려 있으면 안내·접수가 거기에도 나타난다
const link = createLink('kiosk');
function renderMonitorLink() {
  const el = $('kd-mon');
  if (!el) return;
  const on = link.alive('monitor');
  el.dataset.on = on ? '1' : '0';
  el.querySelector('span').textContent = on
    ? '통합 관제 화면과 연결됨: 안내와 접수가 관제에도 나타납니다.'
    : '통합 관제를 다른 탭에서 열면 이 체험이 거기에도 나타납니다.';
}
link.onPresence(renderMonitorLink);
renderMonitorLink();
const server = createDemoServer({
  meta, speech, log, link,
  onListen: () => renderEar(speech.state),
  onLang: (l) => map?.setLang(l),
});
// 키오스크 화면이 다 준비되기 전에는 '체험 시작'을 잠가 둔다(느린 인터넷에서 버튼이 먹지 않는 일 방지)
let appReady = false;
function markReady() {
  if (appReady) return;
  appReady = true;
  const b = $('kd-start-btn');
  b.disabled = false;
  b.textContent = '체험 시작';
}
setTimeout(markReady, 20000);   // 혹시 알림이 오지 않아도 20초 뒤에는 열어 둔다
window.kioskDemo = { handle: (...a) => server.handle(...a), ready: markReady };
iframe.src = `app/${matchMedia('(pointer: coarse)').matches ? '?vkb=1' : ''}`;

// ---------------------------------------------------------------- 3D 지도
try {
  map = await createMap3D($('kd-map'), { shadows: false });
  server.setMap(map);
} catch (e) {
  const box = $('kd-map');
  box.classList.add('m3-fail');
  box.textContent = '이 브라우저에서는 3D 지도를 볼 수 없습니다. 체험은 그대로 할 수 있습니다.';
}

// ---------------------------------------------------------------- 화면 크기
function fit() {
  iframe.style.transform = `scale(${frame.clientWidth / 1920})`;
}
new ResizeObserver(fit).observe(frame);
fit();

// ---------------------------------------------------------------- 시작·크게 보기
$('kd-start-btn').addEventListener('click', () => {
  speech.unlock();
  started = true;
  $('kd-start').hidden = true;
  log('체험 시작', '');
  renderEar(speech.state);
  iframe.focus();
});

function setFull(on) {
  stage.classList.toggle('is-full', on);
  $('kd-exit').hidden = !on;
  if (on && stage.requestFullscreen && !document.fullscreenElement) stage.requestFullscreen().catch(() => {});
  if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  requestAnimationFrame(fit);
}
$('kd-full').addEventListener('click', () => setFull(true));
$('kd-exit').addEventListener('click', () => setFull(false));
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && stage.classList.contains('is-full')) setFull(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && stage.classList.contains('is-full')) setFull(false); });

// ---------------------------------------------------------------- 글자로 말하기
function say(text) {
  const t = text.trim();
  if (!t) return;
  if (!started) { ear.textContent = '먼저 왼쪽 화면의 체험 시작을 누르세요.'; ear.dataset.tone = 'alert'; return; }
  if (speech.inject(t)) {
    input.value = '';
  } else {
    ear.textContent = '지금은 듣는 차례가 아닙니다. 화면 아래 띠가 초록색이 되면 보내세요.';
    ear.dataset.tone = 'alert';
  }
}
$('kd-type').addEventListener('submit', (e) => { e.preventDefault(); say(input.value); });
$('kd-chips').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) say(b.textContent);
});

window.__demo = { server, speech, get map() { return map; }, get ready() { return appReady; } };   // 시험용
