// =========================================================================
// demo-link.js — 같은 브라우저에 열린 '키오스크 체험'과 '통합 관제'를 잇는다.
//   BroadcastChannel(같은 주소의 탭끼리만 통하는 브라우저 기능)을 쓴다. 서버나 인터넷으로는 아무것도 보내지 않는다.
//
//   const link = createLink('kiosk', (msg, reply) => { ... });
//   link.send('nav', { to: '내과' });                       // 알리기
//   const r = await link.ask('waitlist-add', { dept }, 500); // 묻고 답 기다리기(답 없으면 null)
//   link.alive('monitor')                                    // 상대 탭이 최근 몇 초 안에 신호를 보냈나
// =========================================================================
const CHANNEL = 'amr-hospital-robot-demo-v1';
const BEAT_MS = 2000;
const ALIVE_MS = 6000;

export function createLink(role, onMessage = () => {}) {
  const bc = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL) : null;
  const pending = new Map();
  const seen = {};                      // 상대 역할 → 마지막 신호 시각
  let seq = 0;
  const watchers = new Set();

  const post = (m) => { try { bc?.postMessage({ ...m, from: role }); } catch (e) { /* 닫힌 채널 */ } };
  const notify = () => watchers.forEach((fn) => fn());

  bc?.addEventListener('message', (e) => {
    const m = e.data;
    if (!m || typeof m !== 'object' || m.from === role) return;
    const was = isAlive(m.from);
    seen[m.from] = Date.now();
    if (!was) notify();
    if (m.type === 'bye') { delete seen[m.from]; notify(); }
    if (m.re) {                         // 내가 물은 것에 대한 답
      const done = pending.get(m.re);
      if (done) { pending.delete(m.re); done(m); }
      return;
    }
    if (m.type === 'beat' || m.type === 'bye') return;
    onMessage(m, (data = {}) => post({ ...data, type: 'reply', re: m._rid }));
  });

  function isAlive(who) { return !!seen[who] && Date.now() - seen[who] < ALIVE_MS; }

  const beat = setInterval(() => {
    post({ type: 'beat' });
    for (const who of Object.keys(seen)) if (!isAlive(who)) { delete seen[who]; notify(); }
  }, BEAT_MS);
  post({ type: 'beat' });
  addEventListener('pagehide', () => post({ type: 'bye' }));

  return {
    available: !!bc,
    send(type, data = {}) { post({ ...data, type }); },
    ask(type, data = {}, timeout = 500) {
      if (!bc) return Promise.resolve(null);
      const id = `${role}-${Date.now()}-${++seq}`;
      return new Promise((resolve) => {
        const timer = setTimeout(() => { pending.delete(id); resolve(null); }, timeout);
        pending.set(id, (m) => { clearTimeout(timer); resolve(m); });
        post({ ...data, type, _rid: id });   // 질문 번호는 _rid — data 안의 id(예: 번호표 id)와 섞이지 않게
      });
    },
    alive: isAlive,
    /** 상대 탭이 새로 보이거나 사라질 때 부를 함수 */
    onPresence(fn) { watchers.add(fn); return () => watchers.delete(fn); },
    close() { clearInterval(beat); post({ type: 'bye' }); bc?.close(); },
  };
}
