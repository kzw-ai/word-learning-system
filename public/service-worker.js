// Service Worker for offline caching
//
// v1 对所有同源 GET 一律「缓存优先」，连页面和 /api/ 接口都只取第一次缓存的结果：
// 老用户永远看不到新部署的页面，到期复习、练习题等接口数据也冻结在第一次请求时。
// v2 改为：接口不缓存；页面网络优先、断网才用缓存；只有带内容哈希的
// /_next/static/ 静态资源缓存优先。改名为 v2 后，activate 会删掉 v1 的旧缓存。
// v3：界面改为英文，换掉缓存里的中文离线页与清单。
// v7：改名 Zici，换掉缓存里的旧清单和离线页。v5：离线页的字号跟着新界面改了。v4：界面和图标改成 App 的样子，换掉缓存里的旧离线页、清单和图标。从 v4 起，新版本装好后等旧标签页都关掉再接管（见 install）。
const CACHE_NAME = 'word-learning-v7';
const urlsToCache = [
  '/manifest.json',
  '/offline.html'
];

// 安装 Service Worker。离线页没存下来（部署切换、弱网）就让这次安装失败：旧版本和它的缓存继续用，浏览器以后再试。
// 以前失败也照样接管、删掉旧缓存，随后断网时连离线页都没有。
// 装好了不抢着接管：接管会让所有开着的标签页刷新（见 src/lib/serviceWorker.ts），正在做的练习、正在填的表单就没了；
// 页面本来就是网络优先，不接管看到的也是新版。只有还在用 v1（页面缓存优先，不换掉就一直是旧页面）的才立即接管
self.addEventListener('install', (event) => {
  console.log('[Service Worker] 安装中...');
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(urlsToCache))
      .then(() => caches.has('word-learning-v1'))
      .then((fromV1) => (fromV1 ? self.skipWaiting() : undefined))
  );
});

// 激活 Service Worker：删掉旧版本的缓存，再接管所有页面
self.addEventListener('activate', (event) => {
  console.log('[Service Worker] 激活中...');
  event.waitUntil(
    caches.keys()
      .then((cacheNames) => Promise.all(
        cacheNames.filter((cacheName) => cacheName !== CACHE_NAME).map((cacheName) => {
          console.log('[Service Worker] 删除旧缓存:', cacheName);
          return caches.delete(cacheName);
        })
      ))
      .then(() => self.clients.claim())
  );
});

// 拦截请求
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // 非 GET、非 http(s)、跨域请求不处理
  if (request.method !== 'GET' || !url.protocol.startsWith('http') || url.origin !== location.origin) {
    return;
  }

  // 后端数据接口（由 Next 转发到 Flask）永远走网络，绝不缓存
  if (url.pathname.startsWith('/api/') || url.pathname === '/words' || url.pathname.startsWith('/word/')) {
    return;
  }

  // 文件名带内容哈希（字体也是），内容变了文件名就变，可以安全地缓存优先
  if (url.pathname.startsWith('/_next/static/') || (url.pathname.startsWith('/fonts/') && url.pathname.endsWith('.woff2'))) {
    event.respondWith(
      caches.match(request).then((cached) => cached || fetchAndCache(request))
    );
    return;
  }

  // 页面与其他资源：网络优先，失败时才用缓存，页面再退到离线页
  event.respondWith(
    fetchAndCache(request).catch(() =>
      caches.match(request).then((cached) => {
        if (cached) return cached;
        if (request.mode === 'navigate') {
          // 离线页万一不在（浏览器清过缓存），也给一句话，不留浏览器自己的错误页
          return caches.match('/offline.html').then((page) => page || new Response(
            '<!doctype html><meta name="viewport" content="width=device-width"><title>Offline</title><p>You’re offline. Check your connection and reload.</p>',
            { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
          ));
        }
        return new Response('Network error', {
          status: 408,
          statusText: 'Network Error',
          headers: { 'Content-Type': 'text/plain' }
        });
      })
    )
  );
});

function fetchAndCache(request) {
  return fetch(request).then((response) => {
    if (response && response.status === 200 && response.type === 'basic') {
      const copy = response.clone();
      caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
    }
    return response;
  });
}

// 监听消息（可用于手动触发缓存更新）
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
  
  if (event.data && event.data.type === 'CLEAR_CACHE') {
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((cacheName) => caches.delete(cacheName))
      );
    }).then(() => {
      event.ports[0].postMessage({ success: true });
    });
  }
});

// 同步后台数据（可选）
self.addEventListener('sync', (event) => {
  if (event.tag === 'sync-learning-data') {
    event.waitUntil(
      fetch('/api/sync')
        .then((response) => response.json())
        .then((data) => {
          console.log('[Service Worker] 数据同步成功:', data);
        })
        .catch((error) => {
          console.error('[Service Worker] 数据同步失败:', error);
        })
    );
  }
});

