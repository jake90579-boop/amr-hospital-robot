/* =========================================================================
   demo-bridge.js — 키오스크 화면(app/index.html) 안에서 가장 먼저 실행된다.
   화면이 로봇 서버에 보내는 요청(/listen, /speak, /nav, /robot_status …)을 가로채
   바깥 체험 페이지의 가짜 서버(window.parent.kioskDemo.handle)로 보낸다. 그 밖의 요청(그림·글꼴 등)은 그대로.
   체험 페이지 밖에서 이 화면을 직접 열면 체험 페이지로 돌려보낸다.
   ========================================================================= */
(function () {
  var API = /^\/(listen|speak|goal|nav|nav_status|robot_status|config|interview|triage|patient|reservation|waitlist|admin|callboard|doctor|delivery)(\/|$)/;
  var host = null;
  try { host = window.parent !== window ? window.parent.kioskDemo : null; } catch (e) { host = null; }
  if (!host) { location.replace('../'); return; }

  var realFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    init = init || {};
    var raw = typeof input === 'string' ? input : (input && input.url) || String(input);
    var url = new URL(raw, location.href);
    if (url.origin !== location.origin || !API.test(url.pathname)) return realFetch(input, init);

    var body = {};
    if (typeof init.body === 'string' && init.body) {
      try { body = JSON.parse(init.body); } catch (e) { body = {}; }
    }
    var query = {};
    url.searchParams.forEach(function (v, k) { query[k] = v; });
    var method = (init.method || 'GET').toUpperCase();
    var signal = init.signal;

    return new Promise(function (resolve, reject) {
      if (signal && signal.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
      var onAbort = function () { reject(new DOMException('Aborted', 'AbortError')); };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      Promise.resolve()
        .then(function () { return window.parent.kioskDemo.handle(url.pathname, method, body, query); })
        .then(function (obj) {
          if (signal) signal.removeEventListener('abort', onAbort);
          resolve(new Response(JSON.stringify(obj == null ? {} : obj), {
            status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' },
          }));
        }, function (err) {
          if (signal) signal.removeEventListener('abort', onAbort);
          reject(err);
        });
    });
  };

  // 화면 스크립트가 모두 준비되면(버튼 연결까지 끝난 뒤) 바깥 체험 페이지에 알린다
  window.addEventListener('load', function () {
    try { if (window.parent.kioskDemo && window.parent.kioskDemo.ready) window.parent.kioskDemo.ready(); } catch (e) { /* 무시 */ }
  });
})();
