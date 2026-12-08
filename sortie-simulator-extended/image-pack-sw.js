const scope = new URL(self.registration.scope);
const cacheName = 'sortie-local-images-v1:' + scope.pathname;
const marker = new URL('assets/.local-images-ready', scope);
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
	const url = new URL(event.request.url);
	if (event.request.method !== 'GET' || event.request.destination !== 'image' ||
		url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
	const path = url.pathname.slice(scope.pathname.length);
	if (!/^assets\/(?:(?:icons|items|maps|stats)\/[^/]+|LC14)\.(?:png|jpe?g)$/i.test(path)) return;
	event.respondWith((async () => {
		const normalized = new URL(path, scope);
		try {
			const cache = await caches.open(cacheName);
			if (await cache.match(marker)) {
				const image = await cache.match(normalized);
				if (image) return image;
			}
		} catch { /* The published image remains available if local storage is blocked. */ }
		return fetch(event.request);
	})());
});
