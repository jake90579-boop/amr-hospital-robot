// =========================================================================
// guideRoute.js — 안내도 위 "모식 이동 경로"
//
// 왜 모식 경로인가 (사이클 4 A-1 조사 결과):
//   안내도는 축척도가 아니라 안내판을 재구성한 모식도다.
//   (건물 실측 1:4.28 vs 이미지 2.07:1, 쌍별 축척 2.81배 불일치)
//   게다가 map_labels의 nav_goal은 "방 앞 복도" 좌표라 방 위치를 대표하지 못한다.
//   → 안내도↔맵 2차원 좌표 변환은 성립하지 않는다(similarity 잔차 RMS 3.79m).
//
// 다만 **복도를 따라가는 1차원 위치**는 잘 대응한다:
//   안내도 x% = 0.7734 * (map y) + 30.397
//   검증(원무과): 예측 70.10% vs 실제 70.485% → 오차 0.38%p ≈ 7px
//
// 그래서 정확한 점을 찍는 대신, 복도 중심선을 따라 이동하는 모식 경로를 쓰고
// **진행률(실제 남은 거리 기반)** 만큼 그 위를 움직인다. 경로는 모식이지만 진행은 실제다.
// =========================================================================

const IMG_W = 1804;   // 안내도 원본 크기 (%→비율 보정용)
const IMG_H = 872;

// 복도 중심선 y%. 상단 방들의 아래끝(35.55%)과 하단 방들의 위끝(41.28%) 사이.
export const CORRIDOR_Y = 38.4;

// 로봇 초기 위치(홈)의 안내도상 좌표.
//  실측(nav 맵): 홈(map x=-19.73, y=36.74)은 방들(내과 y47~외과 y58)보다 훨씬 아래,
//  방들이 늘어선 복도가 아니라 그 아래의 '큰 홀'에 있다.
//  안내도에서도 이에 대응하는 하부 홀(복도 아래·방들 왼쪽, 벽 사이 x55~65%)에 둔다.
//  → 로봇은 이 홀에서 위로 올라와 복도에 진입한 뒤 방 앞으로 간다(실제 동선과 동일).
export const HOME_X = 60.0;   // 하부 홀 중앙(세로 통로)
export const HOME_Y = 46.0;   // 복도(38.4%)보다 아래 = 방들과 확실히 구분

/** 방 rect%의 중심 */
export function roomCenter(loc) {
  return { x: loc.rect.x + loc.rect.w / 2, y: loc.rect.y + loc.rect.h / 2 };
}

/**
 * 홈(하부 홀) → 복도 진입 → 목적지 "방 앞"까지의 모식 경로(L자).
 * 실제로도 로봇은 아래 홀에서 복도로 올라와 복도만 따라 이동하므로,
 * 경로도 [홈 → 위로 복도 진입 → 복도를 따라 방 앞]으로 둔다(방 안 진입 안 함).
 * 목적지 방은 별도 하이라이트로 표시된다.
 */
export function routeTo(loc) {
  const c = roomCenter(loc);
  return [
    { x: HOME_X, y: HOME_Y },       // 출발: 하부 홀(방들 아래 별도 공간 = 실제 홈)
    { x: HOME_X, y: CORRIDOR_Y },   // 위로 올라와 복도에 진입
    { x: c.x,    y: CORRIDOR_Y },   // 복도를 따라 방 '앞'까지 (진입 안 함)
  ];
}

/**
 * 임의의 두 지점 사이 모식 경로(배송 화면, 2026-12-08): 출발점에서 복도로 올라가(또는 그대로)
 * 복도를 따라 이동한 뒤 도착점으로. 방 앞 ↔ 방 앞, 방 앞 ↔ 원무과(하부 홀), 이동 도중 지점 모두 같은 규칙.
 * 같은 점이 이어지면 합친다. 키오스크의 routeTo(원무과 → 방 앞)와 같은 모양이 나온다.
 * @param {{x:number,y:number}} a 출발(%)  @param {{x:number,y:number}} b 도착(%)
 */
export function routeBetween(a, b) {
  const pts = [a, { x: a.x, y: CORRIDOR_Y }, { x: b.x, y: CORRIDOR_Y }, b];
  const out = [];
  pts.forEach((p) => {
    const last = out[out.length - 1];
    if (!last || Math.abs(p.x - last.x) > 0.01 || Math.abs(p.y - last.y) > 0.01) out.push({ x: p.x, y: p.y });
  });
  return out.length > 1 ? out : [out[0], out[0]];
}

/**
 * 경로를 일정 간격의 점들로 나눈다(이동 트랙 표시용).
 * 로봇 머리는 이 점들 위를 지나가며 진행한다.
 * @param {number} stepPct 점 간격(안내도 폭 대비 %) — 기본 2.6%
 * @returns {{x:number, y:number}[]}
 */
export function routeDots(route, stepPct = 1.8) {
  // 경로 총 길이(% 기준, 종횡비 보정)
  const segLensPx = [];
  let total = 0;
  for (let i = 0; i < route.length - 1; i++) {
    const l = segLen(route[i], route[i + 1]);
    segLensPx.push(l);
    total += l;
  }
  const stepPx = stepPct / 100 * IMG_W;
  const n = Math.max(1, Math.round(total / stepPx));
  const dots = [];
  for (let k = 0; k <= n; k++) {
    dots.push(pointAt(route, k / n));   // 끝점 포함 → 마지막 점 = 방 앞
  }
  return dots;
}

/** %좌표 두 점 사이의 거리 (이미지 종횡비 보정 → 화면상 실제 비율) */
function segLen(a, b) {
  const dx = (b.x - a.x) / 100 * IMG_W;
  const dy = (b.y - a.y) / 100 * IMG_H;
  return Math.hypot(dx, dy);
}

/**
 * 경로 위에서 진행률 t(0~1) 지점의 좌표와 진행 방향을 구한다.
 * @returns {{x:number, y:number, angleDeg:number}} x,y는 %, angleDeg는 화면 기준 진행 방향
 */
export function pointAt(route, t) {
  const clamped = Math.max(0, Math.min(1, t));
  const lens = [];
  let total = 0;
  for (let i = 0; i < route.length - 1; i++) {
    const l = segLen(route[i], route[i + 1]);
    lens.push(l);
    total += l;
  }
  if (total === 0) return { ...route[0], angleDeg: 0 };

  let want = clamped * total;
  for (let i = 0; i < lens.length; i++) {
    if (want <= lens[i] || i === lens.length - 1) {
      const f = lens[i] === 0 ? 0 : Math.max(0, Math.min(1, want / lens[i]));
      const a = route[i], b = route[i + 1];
      const dxPx = (b.x - a.x) / 100 * IMG_W;
      const dyPx = (b.y - a.y) / 100 * IMG_H;
      return {
        x: a.x + (b.x - a.x) * f,
        y: a.y + (b.y - a.y) * f,
        angleDeg: Math.atan2(dyPx, dxPx) * 180 / Math.PI,
      };
    }
    want -= lens[i];
  }
  const last = route[route.length - 1];
  return { ...last, angleDeg: 0 };
}
