/* 교통외근 통합보조 — 서비스워커
   목적: ⓐ홈화면 앱 설치(아이콘 생성) 가능화 ⓑ현장 음영지역 오프라인 작동
   v2: 네트워크 요청에 cache:'no-store' — 브라우저/Pages HTTP 캐시 우회.
   v3: 응답 지연 안전장치 — 캐시본이 있으면 NET_TIMEOUT 안에 네트워크가 응답하지 않을 때 캐시본으로 전환.
   v4 (2026-09-02): 「캐시 먼저, 뒤에서 갱신」(stale-while-revalidate).
       종전(v3)은 온라인이면 열 때마다 3MB를 새로 받은 뒤에야 화면이 떴다(no-store라 304도 안 됨).
       이제는 ① 캐시본이 있으면 그것으로 즉시 연다(회선과 무관)
              ② 뒤에서 조건부 요청(cache:'no-cache' → 서버가 같으면 304, 본문 전송 없음)으로 최신본을 확인하고
              ③ 내용이 바뀌었으면 캐시를 갈아 끼우고 열린 화면에 TB_UPDATED 를 보낸다
                 → index.html(v20.1 부터 있는 수신부)이 「🆕 새 판이 준비됐습니다 · 새로고침」 띠를 띄운다.
                 자동 새로고침은 하지 않는다. 현장에서 쓰던 화면이 갑자기 날아가면 안 된다.
       첫 방문(캐시 없음)은 종전대로 네트워크를 끝까지 기다린다.
       캐시 이름은 v2를 유지한다 — 이름을 바꾸면 전 사용자가 3MB를 다시 받는다.
       외부 전송 없음(같은 출처 GET만 다룬다). 다른 출처 요청은 손대지 않는다.
   v5 (2026-12-24, v26.53): 「배포 직후 두 번 열어도 이전 판이 그대로」 고침. 원인은 셋이었다.
       ① 앱 화면을 주소마다(/, index.html, ?nocache=…) 따로 저장해, 한 주소에서 새 판을 받아도 다른 주소는 옛 판으로 남았다
          → 앱 화면은 주소가 어떻든 한 벌(ROOT)만 둔다.
       ② 새 판 알림을 한 번 놓치면 끝이었다 → 화면이 TB_CHECK 로 물으면 저장된 판을 견주어 답한다.
       ③ ?nocache= · ?reset= 도 저장본부터 보여 주었다 → 이 둘은 회선 먼저, 안 되면 저장본.
       배포망이 잠깐 옛 판을 줄 수 있어, 저장본보다 오래된 응답으로는 덮어쓰지 않는다.
       오프라인 열림 · 캐시 이름 · 통신 범위(같은 출처 GET)는 그대로다.
   되돌리려면 v4 파일로 교체하면 된다. */
var CACHE = 'gtw-app-v2';
var CORE = ['./', 'icon.png', 'robots.txt'];
var ROOT = self.registration.scope;                 /* 앱 화면 한 벌의 이름 */
var BASE = new URL(ROOT).pathname;
var FRESH_WAIT = 12000;                             /* ?nocache= 가 회선에 걸려 멈추면 저장본으로 */

function isAppUrl(url) { return url.pathname === BASE || url.pathname === BASE + 'index.html'; }
function isFreshUrl(url) { return /[?&](nocache|reset)(=|&|$)/.test(url.search); }

/* 저장된 앱 화면 — 옛 워커(v4)가 index.html 로만 남긴 것도 찾는다 */
function appCopy(c) {
  return c.match(ROOT).then(function (m) { return m || c.match(BASE + 'index.html'); });
}

/* 파일 머리 몇 KB 에서 판 번호만 읽는다(4.9MB 를 다 읽지 않는다) */
function versionOf(res) {
  if (!res || !res.body) return Promise.resolve('');
  var rd = res.clone().body.getReader(), dec = new TextDecoder(), buf = '';
  function step() {
    return rd.read().then(function (r) {
      if (r.value) buf += dec.decode(r.value, { stream: true });
      var m = /코드 계약서[^\n]*?\((v\d+(?:\.\d+)+)/.exec(buf);
      if (m || r.done || buf.length > 20000) {
        try { rd.cancel().catch(function () {}); } catch (err) {}
        return m ? m[1] : '';
      }
      return step();
    });
  }
  return step().catch(function () { return ''; });
}
function newerVer(a, b) {
  var x = String(a).slice(1).split('.'), y = String(b).slice(1).split('.');
  for (var i = 0; i < 3; i++) { var d = (+x[i] || 0) - (+y[i] || 0); if (d) return d > 0; }
  return false;
}
function olderThan(res, cached) {
  var a = Date.parse(res.headers.get('last-modified') || ''), b = Date.parse(cached.headers.get('last-modified') || '');
  return !!(a && b && a < b);
}

self.addEventListener('install', function (e) {
  self.skipWaiting();
  e.waitUntil(
    caches.open(CACHE).then(function (c) {
      return Promise.all(CORE.map(function (u) {
        return c.add(new Request(u, { cache: 'reload' })).catch(function () { return null; });
      }));
    })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        /* 같은 주소(github.io)의 다른 앱과 저장 공간을 같이 쓴다 — 내 것(gtw-…)의 옛 판만 지운다 */
        if (k.indexOf('gtw-') === 0 && k !== CACHE) return caches.delete(k);
      }));
    }).then(function () { return caches.open(CACHE); }).then(function (c) {
      /* 주소마다 남은 앱 화면 사본 정리 — 한 벌(ROOT)이 있을 때만 */
      return c.match(ROOT).then(function (m) {
        if (!m) return null;
        return c.keys().then(function (rs) {
          return Promise.all(rs.map(function (r) {
            if (r.url !== ROOT && isAppUrl(new URL(r.url))) return c.delete(r);
          }));
        });
      });
    }).catch(function () {}).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('message', function (e) {
  if (e.data && e.data.type === 'TBOOK_SKIP_WAITING') { self.skipWaiting(); }
  /* 화면이 「나 v26.52 인데 새 판 있나」 하고 묻는다. net 이면 회선도 한 번 확인한다 */
  if (e.data && e.data.type === 'TB_CHECK' && e.source) {
    var from = e.source, v = e.data.v;
    e.waitUntil((e.data.net ? refreshApp(ROOT).catch(function () {}) : Promise.resolve()).then(function () {
      return caches.open(CACHE).then(appCopy).then(versionOf);
    }).then(function (nv) {
      if (nv && v && newerVer(nv, v)) from.postMessage({ type: 'TB_UPDATED', version: nv });
    }).catch(function () {}));
  }
});

/* 두 응답이 같은 내용인지 — 검증 헤더가 있으면 그걸로, 없으면 본문을 비교한다 */
function sameContent(a, b) {
  try {
    var ea = a.headers.get('etag'), eb = b.headers.get('etag');
    if (ea && eb) return Promise.resolve(ea === eb);
    var la = a.headers.get('last-modified'), lb = b.headers.get('last-modified');
    if (la && lb) return Promise.resolve(la === lb);
  } catch (err) {}
  return Promise.all([a.clone().text(), b.clone().text()]).then(function (t) {
    return t[0] === t[1];
  }).catch(function () { return false; });
}

/* 알림은 바로 한 번, 화면이 늦게 뜬 때를 위해 두 번 더(수신부가 띠 중복을 막는다) */
function notifyClients(msg) {
  function send() {
    return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (cs) {
      cs.forEach(function (c) { try { if (isAppUrl(new URL(c.url))) c.postMessage(msg); } catch (err) {} });
    });
  }
  function later(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  return send().then(function () { return later(2500); }).then(send).then(function () { return later(5000); }).then(send);
}

/* 앱 화면을 회선에서 받아 한 벌을 갈아 끼운다. 응답은 그대로 돌려준다. */
function refreshApp(req) {
  return fetch(req, { cache: 'no-cache' }).then(function (res) {
    if (!(res && res.status === 200 && res.type === 'basic') || res.redirected) return res;
    var copy = res.clone();
    return caches.open(CACHE).then(function (c) {
      return appCopy(c).then(function (cached) {
        if (!cached) return c.put(ROOT, copy);
        if (olderThan(res, cached)) return null;
        return sameContent(cached, res).then(function (same) {
          if (same) return null;
          return c.put(ROOT, copy).then(function () { return c.match(ROOT); }).then(versionOf).then(function (nv) {
            notifyClients({ type: 'TB_UPDATED', version: nv });
          });
        });
      });
    }).catch(function () {}).then(function () { return res; });
  });
}

function offlinePage() {
  return caches.open(CACHE).then(appCopy).catch(function () { return null; }).then(function (m) {
    return m || new Response(
      '<meta charset="utf-8"><body style="font-family:sans-serif;padding:40px;text-align:center;background:#0f172a;color:#fff">' +
      '<h3>오프라인 사본이 아직 없습니다</h3><p style="color:#cbd5e1">인터넷이 되는 곳에서 한 번 열면 이후에는 음영지역에서도 열립니다.</p></body>',
      { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  });
}

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url;
  try { url = new URL(req.url); } catch (err) { return; }
  if (url.origin !== self.location.origin) return;

  var isDoc = (req.mode === 'navigate') ||
              (req.headers.get('accept') || '').indexOf('text/html') >= 0;

  /* 앱 화면 — 저장본 한 벌로 바로 열고 뒤에서 확인한다. ?nocache= · ?reset= 만 회선 먼저 */
  if (isDoc && isAppUrl(url)) {
    var haveP = caches.open(CACHE).then(appCopy).catch(function () { return null; });
    var newP = haveP.then(function () { return refreshApp(req); });
    e.waitUntil(newP.catch(function () {}));
    e.respondWith(haveP.then(function (have) {
      if (!have) return newP.catch(offlinePage);
      if (!isFreshUrl(url)) return have;
      return Promise.race([
        newP.then(function (r) { return r && r.status === 200 ? r : have; }),
        new Promise(function (ok) { setTimeout(function () { ok(have); }, FRESH_WAIT); })
      ]).catch(function () { return have; });
    }));
    return;
  }

  var cachedP = caches.open(CACHE).then(function (c) { return c.match(req); });

  /* 뒤에서 최신본 확인·갱신. 조건부 요청이라 내용이 같으면 서버가 304로 답하고 본문은 안 온다. */
  var netP = cachedP.then(function (cached) {
    return fetch(req, { cache: 'no-cache' }).then(function (res) {
      if (!(res && res.status === 200 && res.type === 'basic')) return res;
      var copy = res.clone();
      var update = caches.open(CACHE).then(function (c) {
        if (!cached) return c.put(req, copy);
        return sameContent(cached, res).then(function (same) {
          if (same) return null;
          return c.put(req, copy);
        });
      }).catch(function () {});
      return update.then(function () { return res; });
    });
  });
  e.waitUntil(netP.catch(function () {}));

  e.respondWith(
    cachedP.then(function (cached) {
      /* (2) 캐시본 있음 — 즉시 캐시본으로 연다. 최신본은 뒤에서 확인한다. */
      if (cached) return cached;
      /* (1) 캐시본 없음(첫 방문) — 네트워크를 끝까지 기다린다 */
      return netP.catch(function () {
        return isDoc ? offlinePage() : Response.error();
      });
    })
  );
});
