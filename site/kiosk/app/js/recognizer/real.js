// =========================================================================
// recognizer/real.js — 실제 인식기 (STT + 장소 매칭)
//
// 계약(recognizer/index.js)의 listen()/cancel() 구현.
// 같은 출처의 POST /listen 을 호출한다 (kiosk_server.py 가 처리):
//   서버가 stt_package로 1회 녹음·인식 + 장소 매칭 → {text, locationId, confidence}
//
// ※ 실제 동작은 whisper-server(127.0.0.1:8080) + 마이크가 필요.
//   kiosk_server.py 로 실행해야 한다.
// =========================================================================

export const realRecognizer = {
  _abort: null,
  _lid: 0,
  /** 듣기 단계 알림(2026-12-29): onPhase(phase, lid, wait) — phase = wait(준비)·open(마이크 열림, 지금 말하기)·
   *  speech(말소리 감지)·think(알아듣는 중)·idle(끝). lid = 이 listen 의 번호(취소된 이전 listen 의 알림을 화면이 무시하게).
   *  서버 GET /listen/state 를 0.15초마다 물어 마이크가 실제로 열린 순간을 안다. 예전 서버(주소 없음)면 요청 직후 open. */
  onPhase: null,

  _emit(phase, lid, wait) {
    try { if (this.onPhase) this.onPhase(phase, lid, wait); } catch (_) { /* 표시 오류가 인식을 막지 않게 */ }
  },

  /** lang = 화면 언어(ko/en/ja/zh). 서버가 그 언어로 음성인식한다(없으면 한국어).
   *  opts(2026-12-29 음성 대답): {mode: 'place'|'yesno'|'dept', q, question, strict} → 결과에 answer 포함. */
  async listen(lang = 'ko', opts = {}) {
    this._abort = new AbortController();
    const lid = ++this._lid;
    let polling = true;
    this._emit('wait', lid);
    (async () => {
      while (polling) {
        try {
          const r = await fetch('/listen/state', { cache: 'no-store' });
          const s = r.ok ? await r.json() : null;
          if (!polling) break;
          if (!s || !s.phase) { this._emit('open', lid, 0); break; }      // 예전 서버: 단계 모름 → 바로 '말씀하세요'
          this._emit(s.phase === 'idle' ? 'wait' : s.phase, lid, s.wait);
        } catch (_) { /* 잠깐 끊김 → 다음에 다시 */ }
        await new Promise((res) => setTimeout(res, 150));
      }
    })();
    try {
      const res = await fetch('/listen', {
        method: 'POST', signal: this._abort.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lang, ...opts }),
      });
      const data = await res.json();

      if (data.error) {
        console.warn('[stt] 인식 오류:', data.error);
        return { text: data.text || '', locationId: null, confidence: 0, error: data.error };
      }
      return {
        text: data.text || '',
        locationId: data.locationId || null,
        confidence: typeof data.confidence === 'number' ? data.confidence : 0,
        answer: data.answer || null,          // yes/no/home/진료과 id (mode 가 yesno·dept 일 때, place 는 home 만)
      };
    } catch (err) {
      if (err.name === 'AbortError') return null;   // 사용자가 취소
      console.error('[stt] /listen 요청 실패:', err);
      return { text: '', locationId: null, confidence: 0 };
    } finally {
      polling = false;
      this._abort = null;
      this._emit('idle', lid);
    }
  },

  cancel() {
    if (this._abort) {
      this._abort.abort();
      // 브라우저 요청만 끊으면 보드 서버는 말소리를 계속 기다리며 마이크·스피커를 잡고 있다 → 서버 녹음도 취소
      fetch('/listen/cancel', { method: 'POST', keepalive: true }).catch(() => {});
    }
  },
};
