// 3D 맵 보기 화면: 목적지를 누르면 로봇이 지금 자리에서 그곳까지 경로를 따라 움직인다.
import { createMap3D } from '../assets/js/map3d.js';

const SPEED = 2.0;   // m/s — 화면 연출용(실제 로봇은 약 0.5 m/s)
const $ = (id) => document.getElementById(id);
const box = $('map3d');
const statusEl = $('map-status');

let map;
try {
  map = await createMap3D(box, { capture: new URLSearchParams(location.search).has('capture') });
} catch (e) {
  box.classList.add('m3-fail');
  box.textContent = e.message === 'webgl'
    ? '이 브라우저에서는 3D 화면을 볼 수 없습니다. 최신 크롬, 엣지, 사파리에서 열어 주세요.'
    : '3D 지도를 불러오지 못했습니다. 새로고침해 주세요.';
  throw e;
}

const m = map.meta;
const span = (k) => (m.bounds[`${k}max`] - m.bounds[`${k}min`]).toFixed(0);
$('facts').innerHTML = `
  <dt>크기</dt><dd>${span('x')} m × ${span('y')} m</dd>
  <dt>벽 높이</dt><dd>${m.wall.height} m</dd>
  <dt>지도 칸</dt><dd>${m.source.resolution * 100} cm</dd>
  <dt>목적지</dt><dd>${m.places.length}곳</dd>
  <dt>미리 계산한 경로</dt><dd>${Object.keys(m.paths).length}개</dd>`;

const list = $('place-list');
function renderList(targetId = null) {
  const here = map.currentPlace;
  list.replaceChildren(...m.places.map((p) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `place-btn${p.id === targetId ? ' is-target' : ''}`;
    b.dataset.id = p.id;
    const nm = Object.assign(document.createElement('span'), { className: 'nm', textContent: p.name.ko });
    b.append(nm);
    if (p.id === here && !targetId) {
      b.append(Object.assign(document.createElement('span'), { className: 'tag', textContent: '로봇 위치' }));
    } else if (p.id === targetId) {
      b.append(Object.assign(document.createElement('span'), { className: 'tag', textContent: '가는 중' }));
    } else {
      const d = map.pathLength(here, p.id);
      b.append(Object.assign(document.createElement('span'), { className: 'dist', textContent: d ? `${d.toFixed(0)} m` : '' }));
    }
    li.append(b);
    return li;
  }));
}

async function go(id) {
  if (id === map.currentPlace && !map.pose.moving) {
    statusEl.textContent = `로봇이 이미 ${map.placeName(id)}에 있습니다.`;
    return;
  }
  const name = map.placeName(id);
  renderList(id);
  map.setRobotStatus(`${name}로 가는 중`, 'go');
  const r = await map.drive(id, {
    speed: SPEED,
    onProgress: (done, total) => { statusEl.textContent = `${name}까지 남은 거리 ${(total - done).toFixed(0)} m`; },
  });
  if (r?.stopped) return;
  map.setRobotStatus(`${name} 도착`, '');
  statusEl.textContent = `${name}에 도착했습니다.`;
  renderList();
}

list.addEventListener('click', (e) => {
  const b = e.target.closest('.place-btn');
  if (b) go(b.dataset.id);
});
map.onPlaceClick(go);

const viewBtns = [...document.querySelectorAll('[data-view]')];
viewBtns.forEach((b) => b.addEventListener('click', () => {
  map.setView(b.dataset.view);
  viewBtns.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
}));
const wall = $('wall-low');
wall.addEventListener('click', () => {
  const low = wall.getAttribute('aria-pressed') !== 'true';
  wall.setAttribute('aria-pressed', String(low));
  map.setWallScale(low ? 0.35 : 1);
});

renderList();
map.setRobotStatus('대기 중');
window.__map = map;   // 시험용
