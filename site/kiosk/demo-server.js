// =========================================================================
// demo-server.js — 키오스크 체험용 '브라우저 안 가짜 서버'
//
// 키오스크 화면(app/)은 실제와 똑같이 /listen · /speak · /nav · /robot_status … 를 부른다.
// demo-bridge.js 가 그 요청을 여기 handle() 로 보내고, 여기서 실제 로봇 서버(scripts/kiosk_server.py)와 같은
// 모양의 답을 돌려준다.
//   · 말 알아듣기 규칙(목적지 별칭, 네/아니요, 증상 → 진료과)은 실제 서버 규칙을 그대로 옮겼다.
//     실제 로봇은 규칙으로 못 잡은 말을 보드 안 AI(Gemma)에게 묻는다. 체험판은 AI 대신 별칭·증상 낱말을 조금 더 넣었다.
//   · 로봇 주행은 3D 지도(map3d.js)에서 미리 계산한 경로를 따라 움직이는 것으로 흉내 낸다.
//   · 접수·대기 순번은 이 브라우저 메모리에만 둔다(저장·전송 없음, 새로고침하면 사라짐).
// =========================================================================

/** 키오스크 목적지 id(src/js/data/locations.js) → 화면 이름 */
export const LOC_NAME = {
  reception: '원무과', wonmu: '산부인과', internal: '내과', surgery: '외과', pharmacy: '영상의학과',
  pediatric: '소아청소년과', pain: '마취통증의학과', labmed: '진단검사의학과', toilet: '화장실',
};
const TRIAGE_IDS = new Set(['internal', 'surgery', 'wonmu', 'pediatric', 'pain']);

// ---------------------------------------------------------------- 목적지 찾기
// 실제 서버 EXTRA_ALIASES (순서 그대로)
const ALIASES = [
  ['산부인과', 'wonmu'], ['영상의학과', 'pharmacy'], ['내과', 'internal'], ['외과', 'surgery'],
  ['소아청소년과', 'pediatric'], ['마취통증의학과', 'pain'], ['진단검사의학과', 'labmed'],
  ['화장실', 'toilet'], ['변소', 'toilet'], ['원무과', 'reception'], ['원목과', 'reception'], ['원무', 'reception'], ['수납', 'reception'],
  // 체험판 추가(실제 로봇에선 보드 안 AI 가 맡는 동의어)
  ['청소년과', 'pediatric'], ['소아과', 'pediatric'], ['어린이', 'pediatric'], ['애기', 'pediatric'],
  ['엑스레이', 'pharmacy'], ['방사선', 'pharmacy'], ['영상의학', 'pharmacy'], ['토일렛', 'toilet'],
  ['통증의학과', 'pain'], ['통증 클리닉', 'pain'], ['마취과', 'pain'], ['부인과', 'wonmu'],
  ['피검사', 'labmed'], ['혈액 검사', 'labmed'], ['혈액검사', 'labmed'], ['검사실', 'labmed'],
  ['계산하는 곳', 'reception'], ['계산', 'reception'],
];
// 실제 서버 _FOREIGN_ALIASES + 체험판 추가 — 긴 표현부터 비교
const FOREIGN = Object.entries({
  wonmu: ['obstetrics and gynecology', 'obstetrics', 'gynecology', 'ob-gyn', 'obgyn', '産婦人科', '婦人科', '妇产科', '妇科'],
  pharmacy: ['radiology', 'x-ray', 'x ray', 'xray', '放射線科', 'レントゲン', '放射科', '拍片'],
  pain: ['anesthesiology and pain medicine', 'pain medicine', 'pain clinic', '麻酔科・ペインクリニック', 'ペインクリニック', '麻酔科', '麻醉疼痛科', '疼痛科'],
  labmed: ['laboratory medicine', 'laboratory', 'blood test', '臨床検査科', '検査科', '检验科', '化验'],
  toilet: ['restroom', 'bathroom', 'toilet', 'washroom', 'お手洗い', 'トイレ', '洗手间', '卫生间', '厕所'],
  internal: ['internal medicine', '内科'],
  surgery: ['general surgery', 'surgery', '外科'],
  pediatric: ['pediatrics', 'pediatric', 'children', '小児科', '子供', '儿科', '小孩'],
  reception: ['reception', 'front desk', 'registration', 'billing', 'cashier', '受付', '会計', '挂号收费处', '挂号处', '收费处', '挂号', '前台'],
}).flatMap(([id, words]) => words.map((w) => [w.toLowerCase(), id])).sort((a, b) => b[0].length - a[0].length);

export function matchLocation(text) {
  if (!text) return null;
  for (const [w, id] of ALIASES) if (text.includes(w)) return id;
  const low = text.toLowerCase();
  for (const [w, id] of FOREIGN) if (low.includes(w)) return id;
  return null;
}

// ---------------------------------------------------------------- 네/아니요·처음으로 (실제 서버 규칙 그대로)
const HOME_RE = /처음\s*으로(?!\s*(왔|와|방문|오))|처음\s*화면|첫\s*화면|취소|그만|홈\s*으로|\bstart over\b|\bhome screen\b|\bgo home\b|\bmain menu\b|\bcancel\b|最初に戻|最初の画面|キャンセル|やめ|ホームに|返回首页|回到首页|回首页|取消|重新开始/i;
const HOME_NAV_RE = /처음\s*으로(?!\s*(왔|와|방문|오))|처음\s*화면|첫\s*화면|홈\s*으로|\bstart over\b|\bhome screen\b|\bgo home\b|\bmain menu\b|最初に戻|最初の画面|ホームに|返回首页|回到首页|回首页|重新开始/i;
const YES_KO_EXACT = new Set(['네', '넵', '넹', '녜', '예', '응', '어', '엉', '웅', '내', '네네', '넵넵', '예예', '응응', '네에', '예에']);
const YES_KO_PREFIX = ['그래', '그럼', '당연', '물론', '좋아', '좋습', '맞아', '맞습', '맞죠', '맞는', '부탁', '해줘', '해 주', '해주세', '안내해',
  '가요', '갈게', '갈래', '가주', '가 주', '데려', '오케이', '알겠', '그렇'];
const NO_KO = /아니|아뇨|아녜|않아|않습|않을|싫어|싫습|됐어|됐습|괜찮아요|괜찮습|필요\s*없|안\s*할|안\s*해요|안\s*가|안\s*갈|틀렸|틀려|다시/;
const YES_EN = /\b(yes|yeah|yep|yup|sure|ok|okay|please|right|correct|of course|go ahead|let'?s go|absolutely|definitely)\b/i;
const NO_EN = /\b(no|nope|nah|not|don'?t|never|wrong)\b|i'?m (fine|good|ok(ay)?)/i;
const YES_JA = /はい|ええ|うん|お願い|おねがい|そうです|その通り|行きます|いきます|オーケー/;
const NO_JA = /いいえ|いえ|いや|違い|ちがい|結構です|けっこうです|大丈夫です|だいじょうぶです|要りません|いりません|やめ/;
const YES_ZH = /是|对|好|行|可以|嗯|要|麻烦|请/;
const NO_ZH = /不|没有|没|别|错/;
const VISIT_NO = /없어|없습|없는|처음\s*(이|입|왔|와|방문|이에요|이요)|처음\s*으로\s*(왔|와|방문)|초진|first time|never|haven'?t|ありません|ないです|ない|初めて|はじめて|初診|没来过|没去过|第一次|初诊|没有/i;
const VISIT_YES = /있어|있습|있죠|와\s*봤|왔었|다녀|재진|i have|i'?ve been|been here|visited|あります|来たこと|来ました|来ています|来过|去过|复诊|看过/i;

function yesNoRules(text, lang, q = '') {
  const t = (text || '').trim();
  if (!t) return null;
  if (HOME_RE.test(t)) return 'home';
  if (q === 'visit') {
    if (VISIT_NO.test(t)) return 'no';
    if (VISIT_YES.test(t)) return 'yes';
  }
  if (lang === 'ko') {
    if (NO_KO.test(t)) return 'no';
    const toks = t.match(/[가-힣A-Za-z]+/g) || [];
    if (toks.slice(0, 2).some((k) => YES_KO_EXACT.has(k)) || toks.some((k) => YES_KO_PREFIX.some((p) => k.startsWith(p)))
      || ['해주세요', '가주세요'].some((x) => t.replace(/\s/g, '').startsWith(x))) return 'yes';
  } else if (lang === 'ja') {
    if (NO_JA.test(t)) return 'no';
    if (YES_JA.test(t)) return 'yes';
  } else if (lang === 'zh') {
    if (NO_ZH.test(t)) return 'no';
    if (YES_ZH.test(t)) return 'yes';
  }
  if (NO_EN.test(t)) return 'no';
  if (YES_EN.test(t)) return 'yes';
  return null;
}

export function voiceAnswer(text, mode, lang = 'ko', q = '') {
  const t = (text || '').trim();
  if (!t) return null;
  if (HOME_RE.test(t) && !(q === 'visit' && VISIT_NO.test(t))) return 'home';
  if (mode === 'dept') {
    const loc = matchLocation(t);
    if (TRIAGE_IDS.has(loc)) return loc;
  }
  return yesNoRules(t, lang, q);
}

// ---------------------------------------------------------------- 증상 → 진료과
// 한국어 낱말은 실제 서버 _TRIAGE_RULES 그대로(순서 중요: 대상 → 부위·증상 → 내과). 영·일·중은 체험판 추가.
const TRIAGE = [
  ['pediatric', ['아이', '애기', '아기', '소아', '유아', '아들', '딸', '청소년', '우리 애', '子供', '子ども', '赤ちゃん', '息子', '娘', '孩子', '小孩', '宝宝', '婴儿', '儿子', '女儿', '儿童'],
    ['child', 'kid', 'baby', 'son', 'daughter', 'toddler', 'infant']],
  ['wonmu', ['임신', '생리', '월경', '산부', '부인과', '출산', '자궁', '난소', '妊娠', '生理', '月経', '婦人', '怀孕', '月经', '例假', '妇科'],
    ['pregnan', 'period', 'menstrua', 'gynec', 'uterus']],
  ['surgery', ['상처', '베였', '찢어', '골절', '삐', '부러', '외상', '혹', '종기', '탈장', '다쳤', '피가', '찔', '화상', '怪我', 'けが', '骨折', '捻挫', 'ねんざ', 'やけど', '傷', '切った', '割伤', '伤口', '扭伤', '受伤', '烫伤'],
    ['cut', 'wound', 'fracture', 'broke', 'sprain', 'injur', 'bleeding', 'burn', 'lump']],
  ['pain', ['허리', '어깨', '무릎', '관절', '신경통', '저림', '디스크', '만성 통증', '결림', '腰', '肩', '膝', 'ひざ', '関節', 'しびれ', '膝盖', '关节', '麻木'],
    ['back pain', 'lower back', 'shoulder', 'knee', 'joint', 'neck pain', 'numb']],
  ['internal', ['열', '발열', '감기', '기침', '콧물', '가래', '인후', '목감기', '소화', '체했', '복통', '배가', '설사', '변비', '어지', '혈압', '당뇨', '몸살', '두통', '머리', '메스꺼', '구역',
    '熱', '風邪', 'かぜ', '咳', 'せき', '鼻水', '喉', 'のど', 'お腹', '腹痛', '下痢', '頭痛', '頭が痛', 'めまい', '吐き気',
    '发烧', '发热', '感冒', '咳嗽', '流鼻涕', '嗓子', '喉咙', '肚子', '腹泻', '拉肚子', '便秘', '头痛', '头晕', '恶心'],
    ['fever', 'cold', 'cough', 'runny nose', 'sore throat', 'stomach', 'diarrhea', 'constipat', 'dizzy', 'headache', 'nausea', 'flu', 'vomit']],
].map(([dep, words, en]) => [dep, words, new RegExp(`\\b(${en.join('|')})`, 'i')]);

export function triage(text) {
  if (!text) return null;
  for (const [dep, words, en] of TRIAGE) {
    if (words.some((w) => text.includes(w)) || en.test(text)) return dep;
  }
  return null;
}

const FOLLOW_UP = {
  ko: '어디가, 언제부터 어떻게 불편하신지 조금 더 자세히 말씀해 주시겠어요?',
  en: 'Could you tell me a little more about where it bothers you and since when?',
  ja: 'どこが、いつ頃からどのように具合が悪いのか、もう少し詳しく教えていただけますか。',
  zh: '能再具体说一下哪里不舒服、从什么时候开始的吗？',
};

// ---------------------------------------------------------------- 가짜 서버
/**
 * link: 같은 브라우저의 통합 관제 탭과 잇는 손잡이(../assets/js/demo-link.js). 없거나 관제가 안 열려 있으면 혼자 동작한다.
 */
export function createDemoServer({ meta, speech, log = () => {}, onListen = () => {}, onLang = () => {}, link = null }) {
  let map = null;               // 3D 지도(늦게 붙음 · 없으면 시간만으로 주행 흉내)
  const SPEED = 1.6;            // m/s — 화면 연출용(실제 로봇은 약 0.5 m/s)
  const RETURN_DELAY = 5000;    // 도착 뒤 복귀 출발까지(실제 RETURN_DELAY_SEC 5)
  const byKiosk = new Map(meta.places.map((p) => [p.kioskId, p]));
  const home = meta.places.find((p) => p.kind === 'home');
  const now = () => Date.now() / 1000;

  let lang = 'ko';
  let listen = { phase: 'idle' };
  let robot = { state: 'idle', place: '', updated_at: now() };
  let navSeq = 0;
  let navToken = 0;
  let returnTimer = 0;
  let simTimer = 0;
  let robotAt = home?.id;
  const patients = new Map();
  const waits = new Map();
  const tickets = {};

  const setLang = (l) => { if (l && l !== lang && ['ko', 'en', 'ja', 'zh'].includes(l)) { lang = l; onLang(l); } };
  const setRobot = (s) => { robot = { ...s, updated_at: now() }; };
  const pathLen = (a, b) => (meta.paths[`${a}|${b}`] || meta.paths[`${b}|${a}`] || {}).length || 0;
  const short = (s, n = 40) => (s.length > n ? `${s.slice(0, n)}…` : s);

  /** 지도 없이(3D 미지원) 시간만으로 주행 흉내 */
  function simDrive(total, onProgress) {
    clearInterval(simTimer);
    return new Promise((resolve) => {
      const t0 = performance.now();
      simTimer = setInterval(() => {
        const done = Math.min(total, ((performance.now() - t0) / 1000) * SPEED);
        onProgress(done, total);
        if (done >= total) { clearInterval(simTimer); resolve({}); }
      }, 200);
    });
  }
  function drive(toId, onProgress) {
    const total = pathLen(robotAt, toId);
    const p = map ? map.drive(toId, { speed: SPEED, onProgress }) : simDrive(total, onProgress);
    return p.then((r) => { if (!r?.stopped) robotAt = toId; return r || {}; });
  }

  function startNav(place) {
    const token = ++navToken;
    clearTimeout(returnTimer);
    if (robot.state === 'moving' || robot.state === 'returning' || robotAt !== home.id) {
      map?.stop();
      map?.placeRobotAt(home.id);
      robotAt = home.id;
    }
    const name = LOC_NAME[place.kioskId];
    const len = pathLen(home.id, place.id);
    setRobot({ state: 'moving', place: name, progress: 0, remaining_m: len });
    map?.setRobotStatus(`${name} 안내 중`, 'go');
    log(`로봇 출발: 원무과 → ${name} (${len.toFixed(0)} m)`, 'go');
    link?.send('nav', { to: place.id });
    drive(place.id, (done, total) => {
      if (token !== navToken) return;
      setRobot({ state: 'moving', place: name, progress: total ? done / total : 1, remaining_m: Math.max(0, total - done) });
    }).then((r) => {
      if (token !== navToken || r.stopped) return;
      setRobot({ state: 'arrived', place: name, progress: 1, remaining_m: 0 });
      map?.setRobotStatus(`${name} 도착`, '');
      log(`도착: ${name}`, 'go');
      link?.send('arrived', { to: place.id });
      returnTimer = setTimeout(() => goHome(token), RETURN_DELAY);
    });
  }
  function goHome(token) {
    if (token !== navToken) return;
    setRobot({ state: 'returning', place: '원무과' });
    map?.setRobotStatus('원무과로 돌아가는 중', 'hold');
    log('복귀 시작: 원무과로', '');
    link?.send('return');
    drive(home.id, () => {}).then((r) => {
      if (token !== navToken || r.stopped) return;
      map?.placeRobotAt(home.id);
      setRobot({ state: 'idle', place: '' });
      map?.setRobotStatus('대기 중', '');
      log('복귀 완료: 원무과에서 대기', '');
      link?.send('home');
    });
  }

  async function doListen(body) {
    let text;
    let typed = false;
    if (typeof body.text === 'string') {
      text = body.text;
      typed = true;
    } else {
      listen = { phase: 'wait' };
      onListen('wait');
      const r = await speech.listen(lang, (ph) => { listen = { phase: ph }; onListen(ph); });
      listen = { phase: 'idle' };
      onListen('idle');
      if (r.cancelled) return { text: '', locationId: null, confidence: 0, answer: null };
      text = r.text || '';
      typed = !!r.typed;
    }
    const mode = ['place', 'yesno', 'dept'].includes(body.mode) ? body.mode : 'place';
    const heard = text ? `${typed ? '입력' : '들은 말'}: "${short(text)}"` : '말소리 없음';
    if (mode !== 'place') {
      const ans = voiceAnswer(text, mode, lang, String(body.q || ''));
      const label = { yes: '네', no: '아니요', home: '처음으로' }[ans] || (ans ? LOC_NAME[ans] : '알아듣지 못함');
      if (text) { log(`${heard} → ${label}`, 'ear'); link?.send('heard', { text, result: label }); }
      return { text, answer: ans, locationId: null, confidence: ans ? 0.95 : 0.3 };
    }
    if (text && HOME_NAV_RE.test(text)) {
      log(`${heard} → 처음으로`, 'ear');
      link?.send('heard', { text, result: '처음으로' });
      return { text, locationId: null, confidence: 0.95, answer: 'home' };
    }
    const loc = matchLocation(text);
    // 목적지가 없으면 들은 말만 적는다(문진 답일 수도 있어서 '못 찾음'이라고 하지 않음)
    if (text) { log(loc ? `${heard} → ${LOC_NAME[loc]}` : heard, 'ear'); link?.send('heard', { text, result: loc ? LOC_NAME[loc] : '' }); }
    return { text, locationId: loc, confidence: loc ? 0.95 : 0.3, answer: !loc && text && HOME_RE.test(text) ? 'home' : null };
  }

  const userText = (msgs) => (msgs || []).filter((m) => m.role === 'user').map((m) => (m.text || '').trim()).filter(Boolean).join(' ');

  async function handle(path, method, body = {}, query = {}) {
    if (body.lang) setLang(body.lang);
    switch (path) {
      case '/listen/state': return { phase: listen.phase, wait: 8 };
      case '/listen': return doListen(body);
      case '/listen/cancel': speech.cancelListen(); return { ok: true };
      case '/speak': {
        const text = String(body.text || '');
        if (text) log(`음성 안내: "${short(text, 60)}"`, 'mouth');
        return speech.speak(text, body.lang || lang, typeof body.vol === 'number' ? body.vol : 10);
      }
      case '/speak/stop': speech.stopSpeak(); return { ok: true };
      case '/speak/prewarm': return { ok: true };
      case '/config': return { idleSec: 120 };
      case '/goal': {
        const p = byKiosk.get(query.id);
        if (!p) return { error: '좌표 없음' };
        return { x: p.x, y: p.y, yaw_deg: Math.round((p.yaw * 180) / Math.PI), frame_id: 'map', busy: false };
      }
      case '/nav': {
        const p = byKiosk.get(body.id);
        if (!p || p.kind === 'home') return { ok: false, blocked: true };
        navSeq += 1;
        startNav(p);
        return { ok: true, file: `demo_${navSeq}.json`, name: LOC_NAME[body.id] };
      }
      case '/nav_status': return { status: 'accepted' };
      case '/robot_status': return { ...robot };
      case '/interview': {
        const asked = (body.messages || []).filter((m) => m.role === 'assistant').length;
        if (asked === 0 && !triage(userText(body.messages))) return { action: 'ask', question: FOLLOW_UP[body.lang] || FOLLOW_UP.ko };
        return { action: 'done' };
      }
      case '/interview/summarize': {
        const text = userText(body.messages);
        const dep = triage(text);
        log(`문진: "${short(text)}" → ${dep ? `추천 ${LOC_NAME[dep]}` : '진료과를 직접 고르게 함'}`, 'ear');
        return { emergency: false, locationId: dep, summaryKo: text, recap: text };
      }
      case '/triage': return { locationId: triage(String(body.text || '')) };
      case '/patient/register':
        patients.set(String(body.rrn || '').replace(/\D/g, '').slice(0, 7), { name: String(body.name || '').trim() });
        log('환자 등록(체험 — 이 브라우저 안에서만)', '');
        return { ok: true };
      case '/patient/check': {
        const p = patients.get(String(body.rrn || '').replace(/\D/g, '').slice(0, 7));
        return { found: true, nameMatch: !p || p.name === String(body.name || '').trim() };
      }
      case '/reservation/check': return { reservation: null };
      case '/waitlist/add': {
        const dept = String(body.deptId || '');
        const r = link?.alive('monitor') ? await link.ask('waitlist-add', { dept }, 800) : null;
        if (r?.ok) {
          const id = `m:${r.id}`;
          waits.set(id, { dept, ticket: r.ticket, t0: now(), remote: r.id });
          log(`접수: ${LOC_NAME[dept] || dept} 대기 ${r.ticket}번 (앞에 ${r.ahead}명) — 통합 관제 대기열에 들어감`, 'go');
          return { ok: true, ticket: r.ticket, id, ahead: r.ahead };
        }
        tickets[dept] = (tickets[dept] || 100 + Math.floor(Math.random() * 30)) + 1;
        const id = `w${waits.size + 1}`;
        waits.set(id, { dept, ticket: tickets[dept], t0: now(), called: false });
        log(`접수: ${LOC_NAME[dept] || dept} 대기 ${tickets[dept]}번 (앞에 2명)`, 'go');
        return { ok: true, ticket: tickets[dept], id, ahead: 2 };
      }
      case '/waitlist/status': {
        const w = waits.get(body.id);
        if (!w) return { found: false };
        if (w.remote) {
          const r = await link?.ask('waitlist-status', { id: w.remote }, 800);
          if (r) {
            if (r.status === 'called' && !w.called) { w.called = true; log(`호출: ${LOC_NAME[w.dept] || w.dept} ${w.ticket}번 — 진료실로 들어오세요`, 'go'); }
            return { found: true, status: r.status, ahead: r.ahead };
          }
          w.t0 = Math.min(w.t0, now() - 36);   // 관제 탭이 닫혔으면 혼자서 곧 호출한다
        }
        const el = now() - w.t0;
        if (el < 36) return { found: true, status: 'waiting', ahead: Math.max(0, 2 - Math.floor(el / 12)) };
        if (!w.called) { w.called = true; log(`호출: ${LOC_NAME[w.dept] || w.dept} ${w.ticket}번 — 진료실로 들어오세요`, 'go'); }
        return { found: true, status: el < 90 ? 'called' : 'in_progress', ahead: 0 };
      }
      case '/admin/auth': return { required: false, ok: true };
      default:
        return method === 'GET' ? {} : { ok: true };
    }
  }

  /** 3D 지도가 준비되면 붙인다. 로봇을 지금 자리에 놓는다. */
  function setMap(m) {
    map = m;
    if (!m) return;
    m.placeRobotAt(robotAt || home.id);
    m.setLang(lang);
    m.setRobotStatus(robot.state === 'idle' ? '대기 중' : '', '');
  }

  return { handle, setMap, get robot() { return { ...robot }; }, get lang() { return lang; } };
}
