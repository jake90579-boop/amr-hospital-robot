// =========================================================================
// deliveryMap.js — 배송 화면의 '로봇 위치' 지도 (2026-12-08)
//   키오스크 길 안내 이동 화면과 같은 방식: 안내도(모식도) 위 복도를 따라 점을 찍고,
//   로봇 아이콘을 **실제 진행률**(남은 거리 기반, 서버 kiosk_status 의 progress)만큼 옮긴다.
//   위치는 모식이지만 진행은 실제다(안내도는 축척도가 아니라 좌표 변환 불가 — guideRoute.js 참고).
//
//   배송은 구간이 여러 개라(원무과 → 호출한 과 → 보낼 곳 → 원무과) 구간마다 출발점·도착점을 정한다.
//     · 도착점 = 서버 임무(mission.zone, 지도 이름. 원무과 = '초기 위치' = 하부 홀의 대기 자리)
//     · 출발점 = 서버가 구간 시작 때 적어 둔 mission.from (지도 이름, 또는 이동 도중이면 {a, b, t})
//   배송이 없을 때 키오스크 길 안내 주행도 같은 지도에 보인다(원무과 → 안내 장소 → 복귀).
//   휴대폰에서 크게 보이도록 방·복도 부분만 잘라 보여 주고, 지도를 누르면 전체 안내도.
// =========================================================================
import { LOCATIONS } from './data/locations.js';
import { CORRIDOR_Y, HOME_X, HOME_Y, pointAt, routeBetween, routeDots } from './data/guideRoute.js';

const IMG = 'assets/flat_map_guide_m.png';      // flat_map_guide.png 를 2/3 로 줄인 것(비율 같음 → % 좌표 그대로)
const IMG_W = 1804;
const IMG_H = 872;
const CROP = { x0: 37, x1: 93, y0: 16, y1: 59 };  // 기본으로 보이는 범위(%): 진단검사의학과 ~ 마취통증의학과, 방·복도·원무과 홀
const FULL = { x0: 0, x1: 100, y0: 0, y1: 100 };
const HOME = { x: HOME_X, y: HOME_Y };
const MOVE_STATES = ['moving', 'returning'];

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function locByZone(zone) {
  return LOCATIONS.find((l) => l.name === zone && l.rect) || null;
}

/** 지도 이름 → 안내도 위 로봇이 서는 점(방 앞 복도 / 원무과 = 하부 홀) */
function zonePoint(zone, homeZone) {
  if (!zone || zone === homeZone) return HOME;
  const loc = locByZone(zone);
  if (!loc) return HOME;
  return { x: loc.rect.x + loc.rect.w / 2, y: CORRIDOR_Y };
}

/** 서버 mission.from → 점. 이동 도중이면 그 구간 경로 위 진행률 지점 */
function originPoint(from, homeZone) {
  if (from && typeof from === 'object') {
    return pointAt(routeBetween(zonePoint(from.a, homeZone), zonePoint(from.b, homeZone)), Number(from.t) || 0);
  }
  return zonePoint(from || homeZone, homeZone);
}

function zoneLabel(zone, homeZone) {
  return !zone || zone === homeZone ? '원무과' : zone;
}

export function createDeliveryMap(box) {
  box.innerHTML = `
    <div class="dmap-head"><span class="dmap-title">로봇 위치</span><span class="dmap-hint" id="dmap-hint">누르면 전체 지도</span></div>
    <div class="dmap" id="dmap" role="img" aria-label="로봇 위치 지도">
      <div class="dmap-inner" id="dmap-inner">
        <img src="${IMG}" alt="" draggable="false" />
        <div class="dmap-room mine" id="dmap-mine"></div>
        <div class="dmap-room dest" id="dmap-dest"></div>
        <div class="dmap-dots" id="dmap-dots"></div>
        <div class="dmap-robot" id="dmap-robot" aria-label="로봇"></div>
      </div>
    </div>
    <div class="dmap-cap"><span id="dmap-cap"></span><span id="dmap-pct" class="dmap-pct"></span></div>`;
  const $ = (id) => box.querySelector(`#${id}`);
  const robot = $('dmap-robot');
  let view = CROP;
  let routeKey = '';
  let route = null;
  let dots = [];
  let lastPt = HOME;          // 마지막으로 그린 로봇 위치(키오스크 복귀·문제 발생처럼 위치를 모를 때 씀)
  let guideFrom = null;       // 키오스크 길 안내 복귀를 시작한 지점(복귀하는 동안 고정)
  let placed = false;

  function applyView() {
    const w = view.x1 - view.x0;
    const h = view.y1 - view.y0;
    const outer = $('dmap');
    outer.style.paddingTop = `${(h * IMG_H) / (w * IMG_W) * 100}%`;   // 가로세로 비율 유지(잘라 보이는 부분 기준)
    const inner = $('dmap-inner');
    inner.style.width = `${10000 / w}%`;
    inner.style.height = `${10000 / h}%`;
    inner.style.left = `${(-view.x0 * 100) / w}%`;
    inner.style.top = `${(-view.y0 * 100) / h}%`;
    outer.classList.toggle('full', view === FULL);
    $('dmap-hint').textContent = view === FULL ? '누르면 가까이' : '누르면 전체 지도';
  }
  $('dmap').addEventListener('click', () => { view = view === FULL ? CROP : FULL; applyView(); });
  applyView();

  function setRoom(el, zone) {
    const loc = zone ? locByZone(zone) : null;
    el.classList.toggle('on', !!loc);
    if (!loc) return;
    el.style.left = `${loc.rect.x}%`; el.style.top = `${loc.rect.y}%`;
    el.style.width = `${loc.rect.w}%`; el.style.height = `${loc.rect.h}%`;
  }

  function setRoute(key, r) {
    if (key === routeKey) return;
    routeKey = key;
    route = r;
    const wrap = $('dmap-dots');
    wrap.innerHTML = '';
    dots = [];
    if (!r) return;
    const pts = routeDots(r, 2.2);
    const n = pts.length - 1;
    pts.forEach((p, i) => {
      const d = document.createElement('div');
      d.className = 'dmap-dot';
      d.style.left = `${p.x}%`; d.style.top = `${p.y}%`;
      wrap.appendChild(d);
      dots.push({ el: d, t: n === 0 ? 1 : i / n });
    });
  }

  function putRobot(pt, progress) {
    if (!placed) robot.style.transition = 'none';
    robot.style.left = `${pt.x}%`; robot.style.top = `${pt.y}%`;
    if (!placed) { void robot.offsetWidth; robot.style.transition = ''; placed = true; }
    dots.forEach((d) => d.el.classList.toggle('passed', progress != null && d.t <= progress + 1e-6));
    lastPt = pt;
  }

  /** 1초마다(서버 상태가 올 때마다) 호출 */
  function update(data) {
    const r = data.robot || {};
    const homeZone = data.homeZone || '초기 위치';
    const m = r.mission;
    const myLoc = LOCATIONS.find((l) => l.id === data.me?.dept && l.rect);
    setRoom($('dmap-mine'), myLoc ? myLoc.name : null);

    let from = null; let to = null; let progress = null; let at = null; let cap = ''; let problem = false;
    let stay = false;          // 진행률을 모를 때 마지막으로 본 자리에 둠
    const guideReturning = !m && ['returning', 'aligning'].includes(r.state);
    if (!guideReturning) guideFrom = null;
    if (m) {
      to = m.zone || homeZone;
      if (['to_caller', 'to_dest', 'homing', 'problem'].includes(m.phase)) {
        from = originPoint(m.from, homeZone);
        const here = r.zone === to;
        if (here && MOVE_STATES.includes(r.state)) progress = typeof r.progress === 'number' ? r.progress : 0;
        else if (here && ['arrived', 'aligning'].includes(r.state)) progress = 1;
        else progress = 0;
        problem = m.phase === 'problem';
        stay = problem;
        const fromName = m.from && typeof m.from === 'object' ? '가던 길' : zoneLabel(m.from || homeZone, homeZone);
        cap = problem ? `<span class="dmap-warn">${esc(zoneLabel(to, homeZone))}(으)로 가다 멈춤</span>`
          : `${esc(fromName)} → <b>${esc(zoneLabel(to, homeZone))}</b>`;
      } else {
        at = zonePoint(to, homeZone);
        cap = `<b>${esc(zoneLabel(to, homeZone))}</b>에 서 있어요`;
      }
    } else if (['moving', 'departing'].includes(r.state) && r.zone && r.zone !== homeZone) {
      to = r.zone; from = HOME;                                        // 키오스크 길 안내(원무과에서 출발)
      progress = r.state === 'moving' && typeof r.progress === 'number' ? r.progress : 0;
      cap = `길 안내 · 원무과 → <b>${esc(r.zone)}</b>`;
    } else if (r.state === 'arrived' && r.zone) {
      to = r.zone; at = zonePoint(r.zone, homeZone);
      cap = `길 안내 · <b>${esc(r.zone)}</b> 도착`;
    } else if (guideReturning) {
      if (!guideFrom) guideFrom = lastPt;
      to = homeZone; from = guideFrom;
      progress = r.state === 'aligning' ? 1 : (typeof r.progress === 'number' ? r.progress : 0);
      cap = '<b>원무과</b>로 돌아가는 중';
    } else {
      at = HOME;
      cap = '<b>원무과</b>에서 대기 중';
    }

    setRoom($('dmap-dest'), to && to !== homeZone ? to : null);
    $('dmap-dest').classList.toggle('problem', problem);
    if (at) {
      setRoute('', null);
      putRobot(at, null);
      $('dmap-pct').textContent = '';
    } else {
      const toPt = zonePoint(to, homeZone);
      const key = `${from.x.toFixed(2)},${from.y.toFixed(2)}>${toPt.x.toFixed(2)},${toPt.y.toFixed(2)}`;
      setRoute(key, routeBetween(from, toPt));
      if (stay) putRobot(lastPt, null);
      else putRobot(pointAt(route, progress || 0), progress || 0);
      const far = MOVE_STATES.includes(r.state) && typeof r.remaining_m === 'number' ? ` · ${r.remaining_m.toFixed(0)} m 남음` : '';
      $('dmap-pct').textContent = problem ? '' : `${Math.round((progress || 0) * 100)}%${far}`;
    }
    robot.classList.toggle('problem', problem);
    $('dmap-cap').innerHTML = cap;
  }

  return { update };
}
