// =========================================================================
// speech.js — 키오스크 체험의 '귀와 입'. 브라우저 음성 인식(Web Speech API)과 음성 합성을 쓴다.
//   실제 로봇은 보드 마이크(reSpeaker) + whisper.cpp 로 듣고 MeloTTS 로 말한다. 체험판은 그 자리를 브라우저가 대신한다.
//   마이크가 없거나 막혀 있거나 음성 인식이 안 되는 브라우저(파이어폭스 등)면, 듣는 차례에 글자 입력을 기다린다.
// =========================================================================
const LANG = { ko: 'ko-KR', en: 'en-US', ja: 'ja-JP', zh: 'zh-CN' };
const SR = window.SpeechRecognition || window.webkitSpeechRecognition || null;

export function createSpeech({ onState = () => {}, isTyping = () => false } = {}) {
  let unlocked = false;
  let micDenied = false;
  let pending = null;          // 듣는 중인 요청
  let talking = null;          // 말하는 중인 대사
  let voices = [];
  const synth = window.speechSynthesis || null;
  const loadVoices = () => { voices = synth ? synth.getVoices() : []; };
  if (synth) { loadVoices(); synth.addEventListener?.('voiceschanged', loadVoices); }

  const state = () => ({
    listening: !!pending, phase: pending?.phase || 'idle', typedOnly: !SR || micDenied,
    talking: !!talking, sttSupported: !!SR, micDenied,
  });
  const emit = () => onState(state());

  function pickVoice(lang) {
    const code = LANG[lang] || 'ko-KR';
    const same = voices.filter((v) => v.lang && v.lang.replace('_', '-').toLowerCase().startsWith(code.slice(0, 2).toLowerCase()));
    const exact = same.filter((v) => v.lang.replace('_', '-') === code);
    const pool = exact.length ? exact : same;
    return pool.find((v) => /natural|online|google/i.test(v.name)) || pool[0] || null;
  }

  /** 첫 클릭 때 부른다 — 브라우저가 소리를 내도록 허락받기 */
  function unlock() {
    unlocked = true;
    try {
      if (synth) { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; synth.speak(u); }
    } catch { /* 무시 */ }
  }

  /** 듣기. onPhase(phase): wait(준비) → open(말하세요) → speech(말소리) → think(알아듣는 중). 결과 {text, cancelled?, error?} */
  function listen(lang, onPhase = () => {}) {
    cancelListen();
    return new Promise((resolve) => {
      const p = { phase: 'wait', finished: false, rec: null, timer: 0, waitTyped: false };
      pending = p;
      const setPhase = (ph) => { p.phase = ph; onPhase(ph); emit(); };
      const finish = (res) => {
        if (p.finished) return;
        p.finished = true;
        clearTimeout(p.timer);
        if (pending === p) pending = null;
        try { p.rec?.abort(); } catch { /* 무시 */ }
        resolve(res);
        emit();
      };
      p.finish = finish;
      const waitForTyping = (sec) => {
        p.waitTyped = true;
        setPhase('open');
        clearTimeout(p.timer);
        p.timer = setTimeout(() => finish({ text: '' }), sec * 1000);
      };
      setPhase('wait');
      if (!SR || micDenied) { waitForTyping(25); return; }

      const rec = new SR();
      p.rec = rec;
      rec.lang = LANG[lang] || 'ko-KR';
      rec.interimResults = false;
      rec.continuous = false;
      rec.maxAlternatives = 1;
      rec.onaudiostart = () => setPhase('open');
      rec.onspeechstart = () => setPhase('speech');
      rec.onresult = (e) => {
        const text = Array.from(e.results).map((r) => r[0]?.transcript || '').join(' ').trim();
        setPhase('think');
        setTimeout(() => finish({ text }), 200);
      };
      rec.onerror = (e) => {
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed' || e.error === 'audio-capture') {
          micDenied = true;
          waitForTyping(25);
        } else if (e.error !== 'no-speech' && e.error !== 'aborted') {
          console.warn('[체험] 음성 인식 오류:', e.error);
        }
      };
      rec.onend = () => {
        if (p.finished || p.waitTyped) return;
        if (isTyping()) { waitForTyping(20); return; }      // 글자로 입력하는 중이면 조금 더 기다림
        finish({ text: '' });
      };
      try { rec.start(); } catch (err) { waitForTyping(25); }
      p.timer = setTimeout(() => finish({ text: '' }), 16000);
    });
  }

  /** 글자 입력을 '들은 말'로 넣는다. 듣는 차례가 아니면 false */
  function inject(text) {
    if (!pending) return false;
    pending.finish({ text, typed: true });
    return true;
  }
  function cancelListen() { if (pending) pending.finish({ text: '', cancelled: true }); }

  /** 말하기. 끝나면 {ok:true}, 다른 대사에 밀리거나 멈추면 {skipped:true} */
  function speak(text, lang = 'ko', vol = 10) {
    stopSpeak();
    return new Promise((resolve) => {
      const est = Math.max(1200, String(text).length * (lang === 'en' ? 65 : 150));
      const t = { done: false };
      talking = t;
      emit();
      const fin = (r) => {
        if (t.done) return;
        t.done = true;
        clearTimeout(t.timer);
        if (talking === t) talking = null;
        resolve(r);
        emit();
      };
      t.fin = fin;
      t.timer = setTimeout(() => fin({ ok: true }), est + 4000);   // 끝 알림이 안 와도 멈추지 않게
      if (!synth || !unlocked || vol <= 0) { clearTimeout(t.timer); t.timer = setTimeout(() => fin({ ok: true }), Math.min(est, 2500)); return; }
      const u = new SpeechSynthesisUtterance(text);
      u.lang = LANG[lang] || 'ko-KR';
      const v = pickVoice(lang);
      if (v) u.voice = v;
      u.rate = 1.05;
      u.volume = Math.min(1, 0.45 + vol / 40);
      u.onend = () => fin({ ok: true });
      u.onerror = (e) => fin(e.error === 'interrupted' || e.error === 'canceled' ? { skipped: true } : { ok: true });
      synth.speak(u);
    });
  }
  function stopSpeak() {
    if (talking) talking.fin({ skipped: true });
    try { synth?.cancel(); } catch { /* 무시 */ }
  }

  return { listen, inject, cancelListen, speak, stopSpeak, unlock, get state() { return state(); } };
}
