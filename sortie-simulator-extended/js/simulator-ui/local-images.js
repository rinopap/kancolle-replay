(() => {
	const scope = new URL('.', location.href);
	const selected = document.getElementById('pack');
	const status = document.getElementById('status');
	const apply = document.getElementById('apply');
	const remove = document.getElementById('remove');
	const marker = new URL('assets/.local-images-ready', scope);
	const cacheName = 'sortie-local-images-v1:' + scope.pathname;
	const hex = bytes => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2,'0')).join('');

	async function register() {
		await navigator.serviceWorker.register('image-pack-sw.js', {scope:scope.pathname});
		await navigator.serviceWorker.ready;
	}
	async function configure(action) {
		apply.disabled = remove.disabled = true;
		try { await action(); }
		catch { status.textContent = '画像設定を変更できませんでした。対応する画像パックと空き容量を確認してください。'; }
		finally { apply.disabled = remove.disabled = false; }
	}
	apply.addEventListener('click', () => configure(async () => {
		const file = selected.files[0];
		if (!file || file.size > 16 * 1024 * 1024) throw new Error('Unsupported file');
		status.textContent = '画像を検証しています…';
		const manifest = await (await fetch('RELEASE_MANIFEST.json')).json();
		const catalog = manifest.localImages;
		const pack = JSON.parse(await file.text());
		if (pack?.format !== 1 || !pack.images || Object.keys(pack.images).length !== catalog.length) throw new Error('Unknown pack');
		const checked = [];
		for (const {path,size,sha256} of catalog) {
			const encoded = Object.hasOwn(pack.images,path) && pack.images[path];
			if (typeof encoded !== 'string' || encoded.length !== Math.ceil(size/3)*4) throw new Error('Invalid image size');
			const bytes = Uint8Array.from(atob(encoded), ch => ch.charCodeAt(0));
			if (bytes.length !== size || hex(await crypto.subtle.digest('SHA-256',bytes)) !== sha256) throw new Error('Invalid image hash');
			checked.push({path,bytes});
		}
		await register();
		const cache = await caches.open(cacheName);
		await cache.delete(marker);
		for (const {path,bytes} of checked) {
			const type = path.endsWith('.png') ? 'image/png' : 'image/jpeg';
			await cache.put(new URL(path,scope), new Response(bytes,{headers:{'Content-Type':type}}));
		}
		await cache.put(marker,new Response('ready'));
		selected.value = '';
		status.textContent = checked.length + '点を読み込みました。シミュレータを開き直してください。';
	}));
	remove.addEventListener('click', () => configure(async () => {
		await caches.delete(cacheName);
		status.textContent = 'ローカル画像を解除しました。シミュレータを開き直してください。';
	}));
})();
