// =========================================================================
// map3d.js — 병원 1층 3D 맵 (통합 관제 · 키오스크 체험 · 3D 맵 보기가 함께 씀)
//
//   const map = await createMap3D(document.getElementById('map'), { lang: 'ko' });
//   map.placeRobotAt('원무과');
//   await map.drive('내과', { speed: 1.2, onProgress: (done, total) => … });
//   map.setView('top');            // 'overview' | 'top' | 'follow'
//
// 모델(assets/map/hospital_1f.glb)과 지도 정보(map_meta.json)는 tools/map3d/build_map3d.py 가
// 로봇 지도(my_map.pgm)에서 만든다. 좌표는 로봇 지도 좌표(미터) 그대로: 지도 (x, y) → three (x, 0, -y).
// 화면을 다시 그릴 일이 있을 때만 그린다(가만히 있으면 GPU 를 쓰지 않음).
// =========================================================================
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';

const COL = {
  zone: 0xeef2f5, ground: 0xe4e9ee, ink: 0x1c232b, ink2: 0x4a5663,
  brand: 0x1d5c99, go: 0x0e7c46, hold: 0xffb020, alert: 0xc62828,
};
const LABEL_Y = 2.75;          // 이름표 높이(벽 2.4 m 위). 화면에서 겹치면 위로 비켜 세우고 선으로 잇는다.
const reduceMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** 지도 좌표 → three 좌표 */
export const V = (x, y, z = 0) => new THREE.Vector3(x, z, -y);

export function webglAvailable() {
  try {
    const c = document.createElement('canvas');
    return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
  } catch { return false; }
}

export async function createMap3D(container, opts = {}) {
  if (!webglAvailable()) throw new Error('webgl');
  const base = new URL(opts.base || '../map/', import.meta.url);
  const [meta, gltf] = await Promise.all([
    fetch(new URL('map_meta.json', base)).then((r) => {
      if (!r.ok) throw new Error(`map_meta.json ${r.status}`);
      return r.json();
    }),
    new GLTFLoader().loadAsync(new URL('hospital_1f.glb', base).href),
  ]);
  let lang = opts.lang || 'ko';

  // ---------------------------------------------------------------- 그리기 준비
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: !!opts.capture });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = opts.shadows !== false;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  container.classList.add('m3');
  container.appendChild(renderer.domElement);
  const labels = new CSS2DRenderer();
  labels.domElement.className = 'm3-labels';
  container.appendChild(labels.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(COL.ground);
  const camera = new THREE.PerspectiveCamera(35, 1, 0.3, 600);

  const b = meta.bounds;
  const span = { x: b.xmax - b.xmin, y: b.ymax - b.ymin };
  const center = V((b.xmin + b.xmax) / 2, (b.ymin + b.ymax) / 2);

  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(1500, 1500),
    new THREE.MeshLambertMaterial({ color: COL.ground }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(center.x, -0.02, center.z);
  ground.receiveShadow = true;
  scene.add(ground);

  scene.add(new THREE.HemisphereLight(0xffffff, 0xaab6c2, 2.0));
  const sun = new THREE.DirectionalLight(0xffffff, 1.5);
  sun.position.copy(center).add(new THREE.Vector3(18, 40, 12));
  sun.target.position.copy(center);
  if (renderer.shadowMap.enabled) {
    sun.castShadow = true;
    const half = Math.max(span.x, span.y) / 2 + 4;
    Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 1, far: 160 });
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.normalBias = 0.03;
  }
  scene.add(sun, sun.target);

  const model = gltf.scene;
  model.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = o.name !== 'floor';
    o.receiveShadow = true;
  });
  scene.add(model);
  const wallNodes = ['walls', 'wall_tops'].map((n) => model.getObjectByName(n)).filter(Boolean);

  // ---------------------------------------------------------------- 목적지
  const places = new Map();
  const poleGeo = new THREE.CylinderGeometry(0.025, 0.025, 1, 8);
  for (const p of meta.places) {
    const h = LABEL_Y;
    const home = p.kind === 'home';
    const g = new THREE.Group();
    g.position.copy(V(p.x, p.y));
    const ringMat = new THREE.MeshBasicMaterial({ color: home ? COL.brand : COL.ink2, transparent: true, opacity: 0.9, depthWrite: false });
    const discMat = new THREE.MeshBasicMaterial({ color: home ? COL.brand : COL.ink2, transparent: true, opacity: 0.12, depthWrite: false });
    const disc = new THREE.Mesh(new THREE.CircleGeometry(0.5, 40), discMat);
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.44, 0.52, 48), ringMat);
    for (const m of [disc, ring]) { m.rotation.x = -Math.PI / 2; m.position.y = 0.012; m.renderOrder = 1; }
    const pole = new THREE.Mesh(poleGeo, new THREE.MeshBasicMaterial({ color: COL.ink2 }));
    pole.scale.y = h; pole.position.y = h / 2;
    const el = document.createElement('button');
    el.type = 'button';
    el.className = `m3-place${home ? ' is-home' : ''}`;
    el.dataset.id = p.id;
    el.textContent = p.name[lang] || p.name.ko;
    const lab = new CSS2DObject(el);
    lab.position.y = h;
    lab.center.set(0.5, 1);
    g.add(disc, ring, pole, lab);
    scene.add(g);
    places.set(p.id, { p, g, el, lab, ringMat, discMat, home, w: 0, h: 0 });
  }
  const tmpV = new THREE.Vector3();
  /** 이름표가 화면에서 겹치지 않게: 아래쪽(가까운) 것부터 자리를 잡고, 겹치는 것은 위로 올린다. */
  function layoutLabels() {
    const W = container.clientWidth;
    const H = container.clientHeight;
    const items = [];
    for (const o of places.values()) {
      if (!o.w) { o.w = o.el.offsetWidth; o.h = o.el.offsetHeight; }
      o.lab.getWorldPosition(tmpV).project(camera);
      if (tmpV.z > 1 || !o.w) continue;
      items.push({ o, x: (tmpV.x + 1) / 2 * W, y: (1 - tmpV.y) / 2 * H });
    }
    items.sort((a, z) => z.y - a.y);
    const taken = [];
    if (!robotChip.hidden) {                      // 로봇 상태 표시는 움직이지 않는 장애물로 먼저 둔다
      chipObj.getWorldPosition(tmpV).project(camera);
      const cw = robotChip.offsetWidth;
      const chh = robotChip.offsetHeight;
      const cx = (tmpV.x + 1) / 2 * W;
      const cy = (1 - tmpV.y) / 2 * H;
      taken.push({ l: cx - cw / 2 - 3, r: cx + cw / 2 + 3, t: cy - chh - 3, b: cy + 2 });
    }
    for (const a of items) {
      const l = a.x - a.o.w / 2 - 3;
      const r = a.x + a.o.w / 2 + 3;
      let lift = 0;
      for (let k = 0; k < 24; k++) {
        const bot = a.y - lift;
        const top = bot - a.o.h - 3;
        const hit = taken.find((q) => l < q.r && r > q.l && top < q.b && bot > q.t);
        if (!hit) break;
        lift += bot - hit.t;
      }
      taken.push({ l, r, t: a.y - lift - a.o.h - 3, b: a.y - lift });
      a.o.el.style.setProperty('--lift', `${Math.round(lift)}px`);
    }
  }
  let clickHandler = null;
  labels.domElement.addEventListener('click', (e) => {
    const el = e.target.closest?.('.m3-place');
    if (el && clickHandler) clickHandler(el.dataset.id);
  });

  // ---------------------------------------------------------------- 로봇
  const robot = makeRobot();
  scene.add(robot.group);
  const robotChip = document.createElement('div');
  robotChip.className = 'm3-robot';
  robotChip.hidden = true;
  const chipObj = new CSS2DObject(robotChip);
  chipObj.position.y = 1.75;
  chipObj.center.set(0.5, 1);
  robot.group.add(chipObj);
  const pose = { x: 0, y: 0, yaw: 0 };
  let currentPlace = null;

  function setRobot(x, y, yaw = pose.yaw) {
    Object.assign(pose, { x, y, yaw });
    robot.group.position.copy(V(x, y));
    robot.group.rotation.y = yaw;
    need();
  }
  function placeRobotAt(id) {
    const pl = places.get(id);
    if (!pl) return;
    stop();
    currentPlace = id;
    setRobot(pl.p.x, pl.p.y, pl.p.yaw);
  }
  function setRobotStatus(text, tone = '') {
    robotChip.hidden = !text;
    robotChip.textContent = text || '';
    robotChip.dataset.tone = tone;
    need();
  }

  // ---------------------------------------------------------------- 경로
  const routeMat = new THREE.MeshBasicMaterial({ color: COL.brand, transparent: true, opacity: 0.85, depthWrite: false });
  let route = null;
  function showRoute(pts) {
    if (route) { scene.remove(route); route.geometry.dispose(); route = null; }
    if (pts && pts.length > 1) {
      route = new THREE.Mesh(ribbon(pts, 0.28, 0.03), routeMat);
      route.renderOrder = 2;
      scene.add(route);
    }
    need();
  }
  function pathBetween(a, z) {
    if (a === z) return null;
    const f = meta.paths[`${a}|${z}`];
    if (f) return f.points.map((p) => p.slice());
    const r = meta.paths[`${z}|${a}`];
    return r ? r.points.slice().reverse() : null;
  }
  let target = null;
  function setActivePlace(id) {
    target = id;
    for (const [pid, o] of places) {
      const on = pid === id;
      o.el.classList.toggle('is-target', on);
      o.ringMat.color.setHex(on ? COL.alert : o.home ? COL.brand : COL.ink2);
      o.discMat.color.setHex(on ? COL.alert : o.home ? COL.brand : COL.ink2);
    }
    need();
  }

  // ---------------------------------------------------------------- 주행 연출
  let anim = null;
  function drive(toId, { from = currentPlace, speed = 1.2, onProgress } = {}) {
    stop();
    const pts = pathBetween(from, toId);
    setActivePlace(toId);
    if (!pts) { placeRobotAt(toId); return Promise.resolve(); }
    showRoute(pts);
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    return new Promise((resolve) => {
      anim = { pts, cum, total: cum[cum.length - 1], s: 0, seg: 0, speed, onProgress, resolve, to: toId };
      need();
    });
  }
  function stop() {
    if (!anim) return;
    const a = anim;
    anim = null;
    a.resolve?.({ stopped: true });
  }
  function stepDrive(dt) {
    if (!anim) return false;
    const a = anim;
    a.s = Math.min(a.total, a.s + a.speed * dt);
    while (a.seg < a.pts.length - 2 && a.cum[a.seg + 1] < a.s) a.seg += 1;
    const i = a.seg;
    const segLen = a.cum[i + 1] - a.cum[i] || 1;
    const t = (a.s - a.cum[i]) / segLen;
    const [x0, y0] = a.pts[i];
    const [x1, y1] = a.pts[i + 1];
    const want = Math.atan2(y1 - y0, x1 - x0);
    const yaw = lerpAngle(pose.yaw, want, 1 - Math.exp(-dt * 7));
    setRobot(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, yaw);
    if (route) route.geometry.setDrawRange(i * 6, Infinity);
    a.onProgress?.(a.s, a.total);
    if (a.s >= a.total) {
      anim = null;
      currentPlace = a.to;
      showRoute(null);
      a.resolve({ arrived: a.to });
    }
    return true;
  }

  // ---------------------------------------------------------------- 카메라
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.12;
  controls.maxPolarAngle = Math.PI * 0.44;
  controls.minDistance = 4;
  controls.maxDistance = 220;
  controls.screenSpacePanning = false;
  controls.addEventListener('start', () => { if (view === 'follow') view = 'free'; camTween = null; });

  let view = 'overview';
  let camTween = null;
  const outline = (meta.outlines[0] || []).flatMap(([x, y]) => [V(x, y, 0), V(x, y, meta.wall.height)]);
  const probe = new THREE.PerspectiveCamera();
  /** dir 방향에서 건물 윤곽이 화면의 margin 안에 다 들어오는 가장 가까운 거리 */
  function fitDistance(dir, tgt, margin = 0.9) {
    probe.copy(camera);
    let lo = 3;
    let hi = 500;
    const p = new THREE.Vector3();
    for (let i = 0; i < 24; i++) {
      const d = (lo + hi) / 2;
      probe.position.copy(tgt).addScaledVector(dir, d);
      probe.up.set(0, 1, 0);
      probe.lookAt(tgt);
      probe.updateMatrixWorld();
      let fits = true;
      for (const q of outline) {
        p.copy(q).project(probe);
        if (p.z > 1 || Math.abs(p.x) > margin || Math.abs(p.y) > margin) { fits = false; break; }
      }
      if (fits) hi = d; else lo = d;
    }
    return hi;
  }
  function viewPose(mode) {
    const aspect = camera.aspect || 1;
    const portrait = aspect < 0.9;
    if (mode === 'follow') {
      const back = new THREE.Vector3(-Math.cos(pose.yaw), 0, Math.sin(pose.yaw));
      const tgt = V(pose.x, pose.y, 0.6);
      return { pos: tgt.clone().addScaledVector(back, 7).add(new THREE.Vector3(0, 6, 0)), tgt };
    }
    // 가로 화면: 지도 +y 가 오른쪽(키오스크 안내도와 같은 방향). 세로 화면: 지도 +y 가 위쪽.
    // 전체 보기는 비스듬히(방위 az) 내려다봐서 긴 복도가 대각선으로 놓이게 한다.
    const top = mode === 'top';
    const el = top ? Math.PI / 2 - 0.002 : THREE.MathUtils.degToRad(50);
    const az = top ? 0 : THREE.MathUtils.degToRad(portrait ? -14 : 24);
    const h = Math.cos(el);
    const dir = portrait
      ? new THREE.Vector3(h * Math.sin(-az), Math.sin(el), h * Math.cos(az))
      : new THREE.Vector3(h * Math.cos(az), Math.sin(el), h * Math.sin(az));
    dir.normalize();
    const tgt = center.clone();
    return { pos: tgt.clone().addScaledVector(dir, fitDistance(dir, tgt)), tgt };
  }
  function setView(mode, { instant = false } = {}) {
    view = mode;
    const to = viewPose(mode);
    if (instant || reduceMotion()) {
      camera.position.copy(to.pos);
      controls.target.copy(to.tgt);
      camTween = null;
      if (mode === 'top') camera.up.set(0, 1, 0);
    } else {
      camTween = { t: 0, dur: 0.8, p0: camera.position.clone(), t0: controls.target.clone(), ...to };
    }
    need();
  }
  function stepCamera(dt) {
    if (camTween) {
      camTween.t = Math.min(1, camTween.t + dt / camTween.dur);
      const k = 1 - (1 - camTween.t) ** 3;
      if (view === 'follow') { const to = viewPose('follow'); camTween.pos = to.pos; camTween.tgt = to.tgt; }
      camera.position.lerpVectors(camTween.p0, camTween.pos, k);
      controls.target.lerpVectors(camTween.t0, camTween.tgt, k);
      if (camTween.t >= 1) camTween = null;
      return true;
    }
    if (view === 'follow' && anim) {
      const to = viewPose('follow');
      const k = 1 - Math.exp(-dt * 3);
      camera.position.lerp(to.pos, k);
      controls.target.lerp(to.tgt, k);
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- 크기·반복
  function resize() {
    const w = container.clientWidth || 1;
    const h = container.clientHeight || 1;
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    labels.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (view === 'overview' || view === 'top') setView(view, { instant: true });
    need();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(container);

  let dirty = true;
  function need() { dirty = true; }
  controls.addEventListener('change', need);
  let last = performance.now();
  let raf = 0;
  function frame(now) {
    const dt = Math.min(0.25, (now - last) / 1000);
    last = now;
    const moving = stepDrive(dt);
    const camMoving = stepCamera(dt);
    controls.update();
    if (dirty || moving || camMoving) {
      renderer.render(scene, camera);
      layoutLabels();
      labels.render(scene, camera);
      dirty = false;
    }
    raf = requestAnimationFrame(frame);
  }
  resize();
  setView('overview', { instant: true });
  if (meta.home) placeRobotAt(meta.home);
  raf = requestAnimationFrame(frame);

  return {
    meta, scene, camera,
    get places() { return meta.places; },
    get currentPlace() { return currentPlace; },
    get pose() { return { ...pose }; },
    get view() { return view; },
    placeName: (id) => { const p = places.get(id)?.p; return p ? p.name[lang] || p.name.ko : id; },
    pathLength: (a, z) => { const k = meta.paths[`${a}|${z}`] || meta.paths[`${z}|${a}`]; return k ? k.length : 0; },
    setRobot, placeRobotAt, setRobotStatus, drive, stop, showRoute, setActivePlace, setView,
    get driving() { return !!anim; },
    /** 주행 중 속도 바꾸기(0 = 그 자리에 잠시 멈춤). 주행 중이 아니면 아무 일 없음 */
    setDriveSpeed(v) { if (anim) { anim.speed = Math.max(0, v); need(); } },
    setWallScale(s) { wallNodes.forEach((n) => { n.scale.y = s; }); need(); },
    setLang(l) {
      lang = l;
      for (const o of places.values()) { o.el.textContent = o.p.name[lang] || o.p.name.ko; o.w = 0; }
      need();
    },
    onPlaceClick(fn) { clickHandler = fn; },
    render() { need(); },
    dispose() {
      cancelAnimationFrame(raf);
      ro.disconnect();
      controls.dispose();
      renderer.dispose();
      container.replaceChildren();
    },
  };
}

// ---------------------------------------------------------------- 도우미
function lerpAngle(a, b, t) {
  let d = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

/** 지도 좌표 선을 바닥에 까는 띠(너비 w, 높이 y). 구간마다 사각형 1개 = 인덱스 6개. */
function ribbon(pts, w, y) {
  const pos = [];
  const idx = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)];
    const c = pts[Math.min(n - 1, i + 1)];
    let tx = c[0] - a[0];
    let ty = c[1] - a[1];
    const l = Math.hypot(tx, ty) || 1;
    tx /= l; ty /= l;
    const nx = -ty * w / 2;
    const ny = tx * w / 2;
    const [x, yy] = pts[i];
    pos.push(x + nx, y, -(yy + ny), x - nx, y, -(yy - ny));
  }
  for (let i = 0; i < n - 1; i++) {
    const k = i * 2;
    idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

/** 안내 로봇 모형: 아래 주행부 + 기둥 + 앞으로 기운 화면. 앞쪽 = +x(지도 방향 yaw 로 돌림). */
function makeRobot() {
  const group = new THREE.Group();
  const dark = new THREE.MeshStandardMaterial({ color: 0x2b3440, roughness: 0.6 });
  const shell = new THREE.MeshStandardMaterial({ color: 0xf4f6f8, roughness: 0.45 });
  const blue = new THREE.MeshStandardMaterial({ color: COL.brand, roughness: 0.35, emissive: COL.brand, emissiveIntensity: 0.35 });
  const screen = new THREE.MeshStandardMaterial({ color: 0x10161d, roughness: 0.2, emissive: 0x1d5c99, emissiveIntensity: 0.25 });
  const add = (geo, mat, x, y, z, ry = 0, rz = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.rotation.set(0, ry, rz);
    m.castShadow = true;
    group.add(m);
    return m;
  };
  add(new THREE.BoxGeometry(0.72, 0.26, 0.56), dark, 0, 0.16, 0);           // 주행부
  add(new THREE.BoxGeometry(0.74, 0.04, 0.58), blue, 0, 0.3, 0);             // 상태 띠
  add(new THREE.BoxGeometry(0.5, 0.62, 0.46), shell, -0.08, 0.63, 0);        // 몸통
  add(new THREE.BoxGeometry(0.12, 0.3, 0.16), shell, -0.12, 1.08, 0);        // 목
  const head = add(new THREE.BoxGeometry(0.07, 0.42, 0.62), shell, -0.02, 1.36, 0, 0, -0.32);
  const face = new THREE.Mesh(new THREE.PlaneGeometry(0.54, 0.34), screen);   // 화면(앞을 봄)
  face.position.set(0.04, 0, 0);
  face.rotation.y = Math.PI / 2;
  head.add(face);
  for (const z of [-0.24, 0.24]) {                                          // 바퀴
    const w = add(new THREE.CylinderGeometry(0.09, 0.09, 0.06, 20), dark, 0.18, 0.09, z);
    w.rotation.x = Math.PI / 2;
  }
  const halo = new THREE.Mesh(
    new THREE.RingGeometry(0.62, 0.74, 48),
    new THREE.MeshBasicMaterial({ color: COL.brand, transparent: true, opacity: 0.55, depthWrite: false }),
  );
  halo.rotation.x = -Math.PI / 2;
  halo.position.y = 0.014;
  halo.renderOrder = 1;
  group.add(halo);
  return { group };
}
