/* 우리집 독서기록장 — 오프라인 껍데기(shell) 캐시 서비스 워커 */
/* v3: AI 표지 인식(Gemini) 추가 / v4: 요청 형식 보강
   v5: HTML(화면)은 네트워크 우선으로 받아 새 버전이 바로 보이게 함
   v6: Gemini 최신 모델(gemini-3.5-flash-lite·4-hydrogen 등)과 모델 자동 탐색
   — index.html이 바뀌면 이 값을 꼭 올려 주세요. */
const CACHE = 'reading-log-v6';
const SHELL = './index.html';
const ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png'
];

/* HTML(화면) 요청인지: 주소를 직접 연 경우(navigate), 폴더 주소(/), index.html */
function isHtmlRequest(req, url) {
  return req.mode === 'navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('index.html');
}

/* 브라우저 HTTP 캐시에 옛 사본이 있어도 새 사본을 받도록 no-store로 요청합니다. */
function fetchFresh(req) {
  try {
    return fetch(req, { cache: 'no-store' });
  } catch (err) {
    return fetch(req);
  }
}

function saveToCache(key, res) {
  if (!res || !res.ok) return;
  const copy = res.clone();
  caches.open(CACHE)
    .then((cache) => cache.put(key, copy))
    .catch(() => { /* 캐시 저장 실패는 화면 동작에 영향 없음 */ });
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

/* 화면(HTML): 네트워크 우선 — 온라인이면 항상 최신 index.html을 받아 캐시를 갱신하고,
   오프라인일 때만 캐시된 화면을 보여 줍니다. */
function networkFirst(req) {
  return fetchFresh(req)
    .then((res) => {
      saveToCache(SHELL, res);
      return res;
    })
    .catch(() => caches.match(SHELL)
      .then((hit) => hit || caches.match(req, { ignoreSearch: true }))
      .then((hit) => hit || caches.match('./'))
      .then((hit) => hit || new Response('', { status: 504, statusText: 'offline' })));
}

/* 그 밖의 정적 자산(아이콘·manifest 등): 캐시 우선 + 뒤에서 조용히 갱신. */
function cacheFirst(event, req) {
  return caches.match(req, { ignoreSearch: true }).then((hit) => {
    if (hit) {
      event.waitUntil(
        fetchFresh(req)
          .then((res) => saveToCache(req, res))
          .catch(() => {})
      );
      return hit;
    }
    return fetch(req)
      .then((res) => {
        saveToCache(req, res);
        return res;
      })
      .catch(() => new Response('', { status: 504, statusText: 'offline' }));
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // 다른 출처는 서비스 워커가 가로채지 않고 그대로 네트워크로 보냅니다.
  //  · 구글 시트(Apps Script) API
  //  · Gemini AI 표지 인식(generativelanguage.googleapis.com)
  //  · 사진 글자 읽기 CDN(tesseract.js, jsdelivr)
  if (url.origin !== self.location.origin) return;

  if (isHtmlRequest(req, url)) {
    event.respondWith(networkFirst(req));
    return;
  }
  event.respondWith(cacheFirst(event, req));
});
