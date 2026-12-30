// =========================================================================
// locations.js — 안내 가능한 장소(진료과/시설) 정의
// rect: flat_map_labeled.png(1804x872) 상의 방 영역 → 지도 위 빨간 하이라이트에 사용.
//       값은 이미지 대비 백분율(%) (left, top, width, height).
// desc:    "어디에 있는지" 안내 문구(한국어).
// name_en/ja/zh · desc_en/ja/zh: 영어·일본어·중국어(간체) 질문일 때 쓰는 답변용 이름·위치설명.
//       지도 이미지 라벨은 한글 그대로 두고(방 안에 안 들어감), 답변 텍스트에만 외국어를 쓴다.
//       → 길이 제약이 없어 정식 진료과명을 사용.
// =========================================================================

export const LOCATIONS = [
  {
    id: 'wonmu', name: '산부인과', room: '415',
    rect: { x: 65.47, y: 41.28, w: 10.03, h: 13.07 },
    desc: '우측 복도 초입',
    name_en: 'Obstetrics and Gynecology', desc_en: 'at the entrance of the right corridor',
    name_ja: '産婦人科', desc_ja: '右側廊下の入口',
    name_zh: '妇产科', desc_zh: '右侧走廊入口处',
  },
  {
    id: 'pharmacy', name: '영상의학과', room: '414',
    rect: { x: 75.94, y: 41.28, w: 2.99, h: 13.07 },
    desc: '우측 복도 중간',
    name_en: 'Radiology', desc_en: 'in the middle of the right corridor',
    name_ja: '放射線科', desc_ja: '右側廊下の中ほど',
    name_zh: '放射科', desc_zh: '右侧走廊中段',
  },
  {
    id: 'pain', name: '마취통증의학과', room: '413',
    rect: { x: 79.16, y: 41.28, w: 10.90, h: 13.07 },
    desc: '우측 복도 끝',
    name_en: 'Anesthesiology and Pain Medicine', desc_en: 'at the end of the right corridor',
    name_ja: '麻酔科・ペインクリニック', desc_ja: '右側廊下の突き当り',
    name_zh: '麻醉疼痛科', desc_zh: '右侧走廊尽头',
  },
  {
    id: 'labmed', name: '진단검사의학과', room: '416',
    rect: { x: 41.20, y: 41.10, w: 10.85, h: 13.70 },
    desc: '좌측 복도 중간',
    name_en: 'Laboratory Medicine', desc_en: 'in the middle of the left corridor',
    name_ja: '臨床検査科', desc_ja: '左側廊下の中ほど',
    name_zh: '检验科', desc_zh: '左侧走廊中段',
  },
  // 원무과(접수·수납 창구) = 로봇 초기 위치(대기 자리). 안내 후 항상 이곳으로 복귀한다.
  // 2026-12-04: 위치 안내에서 '원무과'를 인식하되, 로봇이 이미 이곳에 있으므로 주행하지 않고
  //   "바로 이곳입니다"로 안내한다(here: true → app.js showHere). 진료과 목록(접수·간호사 화면)에는 넣지 않는다.
  //   ※ id 'wonmu' 는 예전 이름 그대로 산부인과가 쓰고 있어 원무과는 새 id 'reception' 을 쓴다.
  {
    id: 'reception', name: '원무과', room: '', here: true,
    rect: null,
    desc: '바로 이곳',
    name_en: 'Reception (Registration & Payment)', desc_en: 'right here',
    name_ja: '受付', desc_ja: 'こちら',
    name_zh: '挂号收费处', desc_zh: '就在这里',
  },
  {
    // 화장실: 안내도에 남/녀 아이콘이 이미 있어 글자 라벨은 넣지 않는다. rect는 하이라이트용.
    id: 'toilet', name: '화장실', room: '',
    rect: { x: 46.40, y: 18.50, w: 6.60, h: 17.50 },
    desc: '좌측 복도 초입',
    name_en: 'Restroom', desc_en: 'at the entrance of the left corridor',
    name_ja: 'お手洗い', desc_ja: '左側廊下の入口',
    name_zh: '洗手间', desc_zh: '左侧走廊入口处',
  },
  {
    id: 'internal', name: '내과', room: '410',
    rect: { x: 62.97, y: 22.25, w: 7.76, h: 13.30 },
    desc: '우측 복도 초입',
    name_en: 'Internal Medicine', desc_en: 'at the entrance of the right corridor',
    name_ja: '内科', desc_ja: '右側廊下の入口',
    name_zh: '内科', desc_zh: '右侧走廊入口处',
  },
  {
    id: 'surgery', name: '외과', room: '411',
    rect: { x: 71.18, y: 22.25, w: 7.76, h: 13.30 },
    desc: '우측 복도 중간',
    name_en: 'General Surgery', desc_en: 'in the middle of the right corridor',
    name_ja: '外科', desc_ja: '右側廊下の中ほど',
    name_zh: '外科', desc_zh: '右侧走廊中段',
  },
  {
    id: 'pediatric', name: '소아청소년과', room: '412',
    rect: { x: 79.16, y: 22.25, w: 8.26, h: 13.30 },
    desc: '우측 복도 끝',
    name_en: 'Pediatrics', desc_en: 'at the end of the right corridor',
    name_ja: '小児科', desc_ja: '右側廊下の突き当り',
    name_zh: '儿科', desc_zh: '右侧走廊尽头',
  },
];

/** id 또는 이름으로 장소를 찾는다. */
export function findLocation(key) {
  return LOCATIONS.find((l) => l.id === key || l.name === key);
}
