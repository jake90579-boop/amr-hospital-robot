// =========================================================================
// monitor-sim.js — 통합 관제 화면의 '데모 병원'. 브라우저 안에서만 돈다(서버·로봇 연결 없음).
//
//   로봇 작업: 길 안내(키오스크) · 물품 배송(배송 앱) · 관제에서 넣은 요청. 한 번에 하나씩, 끝나면 원무과로 복귀.
//     배송 단계 이름은 실제 delivery.py 와 같다: 호출한 과로 이동 → 물품 싣기 → 배송 → 수령 확인 → 복귀.
//   진료 대기: 진료과별 번호표(실제 서버처럼 과마다 따로 셈) — 대기 → 호출 → 진료 중 → 끝.
//   장치: 실제 로봇 부품 목록. 가끔 '마이크 응답 없음 → 자동 복구'(실제 기능), '장애물 앞 잠시 멈춤'을 흉내 낸다.
//   체험 키오스크(같은 브라우저 다른 탭)가 안내를 시작하면 그 안내가 먼저다. 하던 일은 멈췄다가 뒤에 이어서 한다.
// =========================================================================
export const DEPTS = [
  ['internal', '내과'], ['surgery', '외과'], ['wonmu', '산부인과'], ['pediatric', '소아청소년과'],
  ['pharmacy', '영상의학과'], ['pain', '마취통증의학과'], ['labmed', '진단검사의학과'],
];
export const ITEMS = ['검체(혈액·소변 등)', '약품', '수액', '의료 소모품', '서류·차트'];
export const KIND_KO = { guide: '안내', delivery: '배송' };
export const SPEED = 1.6;                  // m/s — 키오스크 체험과 같은 값(둘이 나란히 움직이게). 실제 로봇은 이보다 느리다.
const HOURS = 8;                           // '최근 8시간' 실적

const STEPS = {
  guide: [
    { k: 'to_dest', label: '목적지로 이동', drive: 'to' },
    { k: 'at_dest', label: '도착 안내', wait: [5000, 5000], speak: true },
    { k: 'returning', label: '원무과로 복귀', drive: 'home' },
  ],
  delivery: [
    { k: 'to_caller', label: '호출한 과로 이동', drive: 'from' },
    { k: 'at_caller', label: '물품 싣기', wait: [6000, 9000], lock: '해제(싣기)', speak: true },
    { k: 'to_dest', label: '배송', drive: 'to' },
    { k: 'at_dest', label: '수령 확인', wait: [6000, 9000], lock: '해제(수령)', speak: true },
    { k: 'returning', label: '원무과로 복귀', drive: 'home' },
  ],
};

const DEVICES = [
  { id: 'lidar_f', group: '주행', name: '앞 라이다', detail: '10 Hz' },
  { id: 'lidar_r', group: '주행', name: '뒤 라이다', detail: '10 Hz' },
  { id: 'imu', group: '주행', name: '자세 센서(IMU)', detail: '100 Hz' },
  { id: 'motor', group: '주행', name: '모터 드라이버', detail: '멈춤' },
  { id: 'nav', group: '주행', name: '주행 계획(Nav2)', detail: '대기' },
  { id: 'mic', group: '음성·AI', name: '마이크(reSpeaker)', detail: '16 kHz' },
  { id: 'spk', group: '음성·AI', name: '스피커', detail: '음량 10' },
  { id: 'stt', group: '음성·AI', name: '음성 인식(whisper.cpp)', detail: '대기' },
  { id: 'tts', group: '음성·AI', name: '음성 합성(MeloTTS)', detail: '대기' },
  { id: 'llm', group: '음성·AI', name: 'AI(Gemma, 보드 안)', detail: '대기' },
  { id: 'lock', group: '장치', name: '배송함 잠금', detail: '잠김' },
  { id: 'lights', group: '장치', name: '전조등·후미등', detail: '꺼짐' },
  { id: 'board', group: '장치', name: '보드(Jetson AGX Xavier)', detail: '' },
];

// ---------------------------------------------------------------- 도우미
function seeded(seed) {                    // 같은 날 다시 열면 같은 '지난 실적'이 나오게
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = Math.random;
const between = (a, b, r = rnd) => a + (b - a) * r();
const pick = (arr, r = rnd) => arr[Math.floor(r() * arr.length)];
/** '내과로', '화장실로', '병동으로' — 받침에 따라 로/으로 */
export function ro(word) {
  const c = word.charCodeAt(word.length - 1) - 0xac00;
  if (c < 0 || c > 11171) return `${word}(으)로`;
  const jong = c % 28;
  return `${word}${jong === 0 || jong === 8 ? '로' : '으로'}`;
}

export function createSim({ meta, map = null }) {
  const home = meta.places.find((p) => p.kind === 'home');
  const placeById = new Map(meta.places.map((p) => [p.id, p]));
  const byKiosk = new Map(meta.places.map((p) => [p.kioskId, p]));
  const guideTargets = meta.places.filter((p) => p.kind !== 'home');
  const deptPlaces = DEPTS.map(([k]) => byKiosk.get(k)).filter(Boolean);
  const nameOf = (id) => placeById.get(id)?.name.ko || id;
  const pathLen = (a, b) => (a === b ? 0 : (meta.paths[`${a}|${b}`] || meta.paths[`${b}|${a}`] || {}).length || 0);

  const listeners = { change: new Set(), log: new Set() };
  const emit = (type, v) => listeners[type].forEach((fn) => fn(v));
  let changeQueued = false;
  const changed = () => {
    if (changeQueued) return;
    changeQueued = true;
    setTimeout(() => { changeQueued = false; emit('change'); }, 120);
  };
  function log(text, tone = '') { emit('log', { t: Date.now(), text, tone }); }

  // ---------------------------------------------------------------- 지난 실적(같은 날이면 같은 값)
  const now0 = new Date();
  const day = now0.getFullYear() * 10000 + (now0.getMonth() + 1) * 100 + now0.getDate();
  const sr = seeded(day);
  const hourly = [];
  for (let i = HOURS - 1; i >= 0; i--) {
    const d = new Date(now0.getTime() - i * 3600e3);
    const part = i === 0 ? now0.getMinutes() / 60 : 1;
    hourly.push({
      hour: d.getHours(),
      guide: Math.round(between(3, 9, sr) * part),
      delivery: Math.round(between(1, 4, sr) * part),
    });
  }
  const past = { canceled: 1 + Math.floor(sr() * 2), problem: Math.floor(sr() * 2) };
  let nextId = 100 + hourly.reduce((s, h) => s + h.guide + h.delivery, 0) + past.canceled + past.problem;

  // 지난 작업 몇 개(이력 표가 처음부터 비어 있지 않게)
  const history = [];
  for (let i = 0; i < 5; i++) {
    const kind = sr() < 0.62 ? 'guide' : 'delivery';
    const to = kind === 'guide' ? pick(guideTargets, sr) : pick(deptPlaces, sr);
    const from = kind === 'delivery' ? pick(deptPlaces.filter((p) => p !== to), sr) : home;
    history.push({
      id: nextId - 1 - i, kind, from: from.id, to: to.id, item: kind === 'delivery' ? pick(ITEMS, sr) : '',
      src: kind === 'guide' ? '키오스크' : '배송 앱',
      endedAt: now0.getTime() - (i * 7 + 3 + Math.floor(sr() * 5)) * 60e3,
      status: i === 3 && past.canceled ? 'canceled' : 'done',
      note: i === 3 && past.canceled ? '요청한 쪽에서 취소' : '',
      dist: pathLen(from.id, to.id) + (kind === 'delivery' ? pathLen(home.id, from.id) : 0) + pathLen(to.id, home.id),
    });
  }

  // ---------------------------------------------------------------- 장치
  const devices = DEVICES.map((d) => ({ ...d, status: 'ok' }));
  const dev = (id) => devices.find((d) => d.id === id);
  function setDev(id, patch) { Object.assign(dev(id), patch); changed(); }
  function boardTick() {
    const b = dev('board');
    const temp = Math.round(between(44, 52));
    const mem = (19.2 + rnd() * 1.6).toFixed(1);
    b.detail = `${temp}°C, 메모리 ${mem}/31 GB`;
  }
  boardTick();

  // ---------------------------------------------------------------- 로봇
  const robot = { phase: 'idle', label: '대기 중', sub: '원무과', tone: '', remaining: 0, total: 0 };
  let robotAt = home.id;
  const queue = [];
  let current = null;
  let paused = null;
  let run = null;          // 지금 실행 중인 작업의 제어 손잡이 { task, aborted, cancel, mover, skipToEnd }

  function makeTask(kind, { to, from = home.id, item = '', src }) {
    return {
      id: nextId++, kind, to, from, item, src, created: Date.now(),
      steps: STEPS[kind].map((s) => ({ ...s })), step: 0, status: 'queued', note: '',
    };
  }
  function describe(t) {
    return t.kind === 'guide' ? `${nameOf(t.to)} 안내` : `${nameOf(t.from)} → ${nameOf(t.to)} 배송(${t.item})`;
  }

  /** 이동 손잡이: 3D 지도가 있으면 지도로, 없으면 시간으로만 */
  function move(dest, onProgress) {
    const from = map ? map.currentPlace : robotAt;
    const total = pathLen(from, dest);
    if (map) {
      return {
        total,
        promise: map.drive(dest, { from, speed: SPEED, onProgress }),
        setSpeed: (v) => map.setDriveSpeed(v),
        stop: () => map.stop(),
      };
    }
    let v = SPEED;
    let done = 0;
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    let last = performance.now();
    const timer = setInterval(() => {
      const t = performance.now();
      done = Math.min(total, done + ((t - last) / 1000) * v);
      last = t;
      onProgress?.(done, total);
      if (done >= total) { clearInterval(timer); resolve({ arrived: dest }); }
    }, 200);
    return { total, promise, setSpeed: (x) => { v = x; }, stop: () => { clearInterval(timer); resolve({ stopped: true }); } };
  }

  function sleep(ms, r) {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      r.cancel = () => { clearTimeout(timer); resolve(); };
    });
  }

  function setRobot(patch) { Object.assign(robot, patch); changed(); }
  function chip(text, tone) { map?.setRobotStatus(text, tone); }

  async function driveLeg(task, st, r) {
    const dest = st.drive === 'home' ? home.id : st.drive === 'from' ? task.from : task.to;
    const going = st.drive === 'home';
    const label = going ? '복귀 중' : task.kind === 'guide' ? '안내 중' : st.k === 'to_caller' ? '물품 받으러 가는 중' : '배송 중';
    const where = ro(going ? '원무과' : nameOf(dest));
    // 장애물 연출: 체험 키오스크와 함께 움직일 때는 하지 않는다(두 화면이 어긋나지 않게)
    let obstacle = !task.kiosk && obstacleArmed && pathLen(map ? map.currentPlace : robotAt, dest) > 8;
    if (obstacle) obstacleArmed = false;
    setDev('motor', { detail: '주행' });
    setDev('nav', { detail: '경로 따라가는 중' });
    setDev('lights', { detail: '켜짐' });
    const mv = move(dest, (done, total) => {
      robot.remaining = Math.max(0, total - done);
      robot.total = total;
      if (obstacle && total && done / total > 0.4) {
        obstacle = false;
        mv.setSpeed(0);
        setRobot({ phase: 'pause', label: '잠시 멈춤', sub: '앞에 장애물 — 비켜 갈 길을 찾는 중', tone: 'hold' });
        setDev('nav', { status: 'warn', detail: '장애물 앞 잠시 멈춤' });
        chip('잠시 멈춤', 'hold');
        log(`장애물 앞에서 잠시 멈춤 (${where} 가는 길). 주행 계획이 비켜 갈 길을 다시 찾습니다.`, 'hold');
        setTimeout(() => {
          if (run !== r || r.aborted) return;
          mv.setSpeed(SPEED);
          setRobot({ phase: 'drive', label, sub: where, tone: 'go' });
          setDev('nav', { status: 'ok', detail: '경로 따라가는 중' });
          chip(going ? '원무과로 복귀 중' : `${nameOf(dest)} ${task.kind === 'guide' ? '안내 중' : '가는 중'}`, 'go');
          log('길이 열려 다시 출발했습니다.', 'go');
        }, 3500);
      }
      changed();
    });
    r.mover = mv;
    setRobot({ phase: 'drive', label, sub: where, tone: 'go', remaining: mv.total, total: mv.total });
    chip(going ? '원무과로 복귀 중' : `${nameOf(dest)} ${task.kind === 'guide' ? '안내 중' : '가는 중'}`, going ? 'hold' : 'go');
    const res = await mv.promise;
    r.mover = null;
    if (r.aborted) return;                       // 다른 일이 끼어듦 — 장치 상태는 새 일이 정한다
    setDev('motor', { detail: '멈춤' });
    setDev('nav', { status: 'ok', detail: '대기' });
    setDev('lights', { detail: '꺼짐' });
    if (res?.stopped) {                          // 키오스크가 '도착'을 먼저 알린 경우: 그 자리로 맞춘다
      map?.placeRobotAt(dest);
      map?.showRoute(null);
    }
    robotAt = dest;
  }

  async function runTask(task) {
    const r = { task, aborted: false, cancel: null, mover: null, skipToEnd: false };
    run = r;
    current = task;
    task.status = 'running';
    if (!task.startedAt) {
      task.startedAt = Date.now();
      log(`#${task.id} 시작: ${describe(task)}${task.src ? ` — ${task.src} 요청` : ''}`, task.kiosk ? 'kiosk' : '');
    } else {
      log(`#${task.id} 이어서: ${describe(task)} (${task.steps[task.step].label}부터)`, '');
    }
    changed();
    while (task.step < task.steps.length) {
      if (r.skipToEnd) break;
      const st = task.steps[task.step];
      changed();
      if (st.drive) {
        await driveLeg(task, st, r);
      } else {
        const where = nameOf(task.step === 1 && task.kind === 'delivery' ? task.from : task.to);
        const label = st.k === 'at_dest' && task.kind === 'guide' ? '도착 안내' : st.label;
        setRobot({ phase: 'wait', label, sub: `${where}에서`, tone: 'hold', remaining: 0 });
        chip(`${where} ${task.kind === 'guide' ? '도착' : st.k === 'at_caller' ? '싣는 중' : '수령 대기'}`, 'hold');
        if (st.lock) setDev('lock', { detail: st.lock });
        if (st.speak) {
          setDev('tts', { detail: '말하는 중' });
          setTimeout(() => setDev('tts', { detail: '대기' }), 2600);
        }
        if (task.kind === 'guide') log(`도착: ${where}. "${where}에 도착했습니다." 안내`, 'go');
        else if (st.k === 'at_caller') log(`#${task.id} ${where} 도착 — 배송함 잠금을 풀고 물품(${task.item})을 기다립니다.`, 'hold');
        else log(`#${task.id} ${where} 도착 — 받는 사람의 수령 확인을 기다립니다.`, 'hold');
        await sleep(Math.round(between(...st.wait)), r);
        if (st.lock) setDev('lock', { detail: '잠김' });
        if (!r.aborted && st.k === 'at_caller') log(`#${task.id} 물품을 싣고 배송함을 잠갔습니다.`, '');
        if (!r.aborted && st.k === 'at_dest' && task.kind === 'delivery') log(`#${task.id} 수령 확인 완료.`, 'go');
      }
      if (r.aborted) return;
      task.step += 1;
    }
    if (r.skipToEnd) { map?.placeRobotAt(home.id); robotAt = home.id; }
    finish(task, 'done');
  }

  function finish(task, status, note = '') {
    task.status = status;
    task.note = note || task.note;
    task.endedAt = Date.now();
    const legs = task.kind === 'delivery' ? pathLen(home.id, task.from) + pathLen(task.from, task.to) : pathLen(home.id, task.to);
    task.dist = legs + pathLen(task.to, home.id);
    history.unshift(task);
    if (history.length > 30) history.pop();
    const h = hourly[hourly.length - 1];
    if (status === 'done') {
      h[task.kind] += 1;
      log(`#${task.id} 완료: ${describe(task)}. 원무과에서 대기합니다.`, 'go');
    } else if (status === 'canceled') past.canceled += 1;
    if (current === task) { current = null; run = null; }
    setRobot({ phase: 'idle', label: '대기 중', sub: '원무과', tone: '', remaining: 0 });
    chip('대기 중', '');
    setTimeout(next, 1500);
  }

  function next() {
    if (current) return;
    const t = paused || queue.shift();
    paused = null;
    if (t) runTask(t);
    changed();
  }

  function enqueue(t) {
    queue.push(t);
    log(`새 요청 #${t.id}: ${describe(t)} — ${t.src}`, '');
    changed();
    if (!current) setTimeout(next, 800);
  }

  // ---------------------------------------------------------------- 요청이 저절로 들어옴
  function randomTask(src) {
    if (rnd() < 0.6) return makeTask('guide', { to: pick(guideTargets).id, src: src || '키오스크' });
    const to = pick(deptPlaces);
    const from = pick([home, ...deptPlaces].filter((p) => p !== to));
    return makeTask('delivery', { to: to.id, from: from.id, item: pick(ITEMS), src: src || '배송 앱' });
  }
  let nextRequestAt = Date.now() + 1500;

  // ---------------------------------------------------------------- 진료 대기
  const waits = DEPTS.map(([kid, name]) => {
    const counter = 12 + Math.floor(between(0, 28, sr));
    const w = Math.floor(between(0, 6, sr));
    const entries = [];
    let tk = counter - w - 1;
    if (tk > 0) entries.push({ id: `${kid}-${tk}`, ticket: tk, status: 'in_progress', src: '키오스크' });
    for (let i = 1; i <= w; i++) entries.push({ id: `${kid}-${tk + i}`, ticket: tk + i, status: i === 1 && sr() < 0.5 ? 'called' : 'waiting', src: '키오스크' });
    return { kid, name, counter: Math.max(counter, tk + w), entries, doneToday: Math.round(counter * 0.8), nextAt: Date.now() + between(8e3, 40e3) };
  });
  const waitOf = (kid) => waits.find((w) => w.kid === kid);

  function advance(w) {
    const i = w.entries.findIndex((e) => e.status === 'in_progress');
    if (i >= 0) { w.entries.splice(i, 1); w.doneToday += 1; }
    const c = w.entries.find((e) => e.status === 'called');
    if (c) c.status = 'in_progress';
    const n = w.entries.find((e) => e.status === 'waiting');
    if (n) {
      n.status = 'called';
      if (n.src === '체험 키오스크') log(`호출: ${w.name} ${n.ticket}번 (체험 키오스크에서 접수한 분) — 진료실로 들어오세요`, 'kiosk');
    }
    const hasKiosk = w.entries.some((e) => e.src === '체험 키오스크');
    w.nextAt = Date.now() + (hasKiosk ? between(10e3, 16e3) : between(25e3, 50e3));
    changed();
  }
  function arrive(w, src = '키오스크') {
    w.counter += 1;
    const e = { id: `${w.kid}-${w.counter}`, ticket: w.counter, status: 'waiting', src };
    w.entries.push(e);
    changed();
    return e;
  }
  let nextArrivalAt = Date.now() + between(6e3, 12e3);
  const aheadOf = (w, e) => w.entries.filter((x) => x.status === 'waiting' && x.ticket < e.ticket).length;

  // ---------------------------------------------------------------- 가끔 생기는 일
  let obstacleArmed = false;
  let nextIncidentAt = Date.now() + between(45e3, 70e3);
  let incidentCount = 0;
  function incident() {
    incidentCount += 1;
    // 처음엔 마이크 복구를 보여 주고, 그다음부터는 섞는다
    if (incidentCount === 1 || rnd() < 0.45) {
      setDev('mic', { status: 'bad', detail: '응답 없음' });
      log('마이크 응답 없음 — 자동 복구를 시작합니다.', 'alert');
      setTimeout(() => {
        setDev('mic', { status: 'fix', detail: 'USB 다시 연결 중' });
        log('마이크 USB 전원을 껐다 켜는 중 (사람이 뽑았다 꽂는 것과 같은 동작)', 'hold');
      }, 2500);
      setTimeout(() => {
        setDev('mic', { status: 'ok', detail: '16 kHz' });
        log('마이크 복구 완료. 다시 들을 수 있습니다.', 'go');
      }, 9500);
    } else {
      obstacleArmed = true;      // 다음 긴 주행 때 장애물 앞에서 잠시 멈춘다
    }
    nextIncidentAt = Date.now() + between(150e3, 240e3);
  }

  // ---------------------------------------------------------------- 1초마다
  let boardAt = 0;
  const tick = setInterval(() => {
    const t = Date.now();
    if (t >= nextRequestAt) {
      if (queue.length < 3 && !(current?.kiosk && queue.length >= 1)) enqueue(randomTask());
      nextRequestAt = t + between(14e3, 28e3);
    }
    for (const w of waits) if (t >= w.nextAt) advance(w);
    if (t >= nextArrivalAt) {
      const w = pick(waits);
      if (w.entries.filter((e) => e.status === 'waiting').length < 9) arrive(w);
      nextArrivalAt = t + between(7e3, 14e3);
    }
    if (t >= nextIncidentAt) incident();
    if (t - boardAt > 5000) { boardAt = t; boardTick(); changed(); }
    // 시간이 넘어가면 실적 칸을 한 칸 민다
    const h = new Date(t).getHours();
    if (hourly[hourly.length - 1].hour !== h) { hourly.shift(); hourly.push({ hour: h, guide: 0, delivery: 0 }); changed(); }
  }, 1000);

  // ---------------------------------------------------------------- 체험 키오스크에서 온 일
  function kioskNav(toId) {
    const place = placeById.get(toId);
    if (!place) return;
    if (current) {
      const r = run;
      r.aborted = true;
      r.cancel?.();
      r.mover?.stop();
      if (current.kiosk) {
        finish(current, 'canceled', '체험 키오스크에서 새 안내를 시작함');
      } else {
        current.status = 'paused';
        // 싣기·수령 대기 중이었다면 그 과로 다시 가는 단계부터 이어서 한다
        if (!current.steps[current.step].drive) current.step -= 1;
        if (paused) queue.unshift(paused);
        paused = current;
        log(`체험 키오스크 안내가 먼저입니다 — #${current.id}(${describe(current)})는 잠시 멈추고 뒤에 이어서 합니다.`, 'kiosk');
        current = null;
        run = null;
      }
    }
    map?.placeRobotAt(home.id);
    robotAt = home.id;
    const t = makeTask('guide', { to: place.id, src: '체험 키오스크' });
    t.kiosk = true;
    runTask(t);
  }
  function kioskSignal(kind, toId) {
    const r = run;
    if (!r || !current?.kiosk) return;
    const st = current.steps[current.step];
    if (kind === 'arrived' && st?.k === 'to_dest' && (!toId || toId === current.to)) r.mover?.stop();
    else if (kind === 'return' && st?.k === 'at_dest') r.cancel?.();
    else if (kind === 'home') {
      r.skipToEnd = true;
      if (st?.drive) r.mover?.stop(); else r.cancel?.();
    }
  }
  function kioskWaitAdd(kid) {
    const w = waitOf(kid);
    if (!w) return { ok: false };
    const e = arrive(w, '체험 키오스크');
    w.nextAt = Math.min(w.nextAt, Date.now() + between(10e3, 16e3));
    const ahead = aheadOf(w, e);
    log(`체험 키오스크 접수: ${w.name} ${e.ticket}번 (앞에 ${ahead}명)`, 'kiosk');
    return { ok: true, ticket: e.ticket, id: e.id, ahead };
  }
  function kioskWaitStatus(id) {
    for (const w of waits) {
      const e = w.entries.find((x) => x.id === id);
      if (e) return { found: true, status: e.status, ahead: aheadOf(w, e) };
    }
    return { found: true, status: 'done', ahead: 0 };
  }

  // ---------------------------------------------------------------- 관제에서 넣는 요청
  function request({ kind, to, from, item }) {
    if (!placeById.has(to)) return null;
    const t = kind === 'delivery'
      ? makeTask('delivery', { to, from: placeById.has(from) && from !== to ? from : home.id, item: item || ITEMS[0], src: '관제' })
      : makeTask('guide', { to, src: '관제' });
    enqueue(t);
    return t;
  }

  // 처음 한 건은 대기열에 넣어 둔다(로봇이 바로 움직이게)
  enqueue(randomTask());

  return {
    meta, home, nameOf, describe,
    robot, devices, waits, queue, history, hourly, past,
    get current() { return current; },
    get paused() { return paused; },
    request, kioskNav, kioskSignal, kioskWaitAdd, kioskWaitStatus, log,
    on(type, fn) { listeners[type].add(fn); return () => listeners[type].delete(fn); },
    stop() { clearInterval(tick); },
  };
}
