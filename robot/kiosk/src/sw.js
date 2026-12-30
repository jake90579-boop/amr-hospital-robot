// sw.js — 웹앱 설치용 최소 서비스 워커(2026-12-04). 저장(캐시)하지 않고 항상 서버에서 받는다
//  → 화면 코드를 고쳐도 옛 버전이 남지 않는다. 서버가 꺼져 있으면 브라우저 기본 오류 화면.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => e.respondWith(fetch(e.request)));
