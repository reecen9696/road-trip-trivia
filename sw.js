/* General Trivia Show service worker.
   - Static app shell is precached and served cache-first (refreshed in the background when online).
   - Audio clips are cached the first time they are played and served from cache afterwards.
   - Only same-origin GET requests are handled; nothing here talks to another origin. */
var STATIC_CACHE = 'gts-static-all-voiced-v2';
var AUDIO_CACHE = 'gts-audio-v1';
var SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'questions.js', 'manifest.webmanifest', 'icon.svg'];

self.addEventListener('install', function (event) {
  event.waitUntil(caches.open(STATIC_CACHE).then(function (c) { return c.addAll(SHELL); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k.indexOf('gts-') === 0 && k !== STATIC_CACHE && k !== AUDIO_CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

function refresh(request) {
  return fetch(request).then(function (res) {
    if (res && res.ok && res.type === 'basic') {
      var copy = res.clone();
      caches.open(STATIC_CACHE).then(function (c) { c.put(request, copy); });
    }
    return res;
  });
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (/\/audio\/[^/]+\.mp3$/.test(url.pathname)) {
    // Cache as played: first play comes from the network, every later play from the cache.
    event.respondWith(caches.match(url.pathname.replace(/^.*\/audio\//, 'audio/'), { ignoreSearch: true }).then(function (hit) {
      return hit || caches.match(req, { ignoreSearch: true });
    }).then(function (hit) {
      if (hit) return hit;
      return fetch(req.url).then(function (res) {
        if (res && res.status === 200) {
          var copy = res.clone();
          caches.open(AUDIO_CACHE).then(function (c) { c.put(req.url, copy); });
        }
        return res;
      });
    }));
    return;
  }

  // App shell: answer from cache immediately, refresh quietly in the background.
  event.respondWith(caches.match(req, { ignoreSearch: true }).then(function (hit) {
    if (hit) { event.waitUntil(refresh(req).catch(function () {})); return hit; }
    return refresh(req).catch(function () {
      if (req.mode === 'navigate') return caches.match('index.html');
      return new Response('', { status: 504, statusText: 'Offline' });
    });
  }));
});
