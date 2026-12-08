// The distribution builder sets the channel in the HTML before this script runs.
var SORTIE_RELEASE = (() => {
	const channel = document.documentElement.dataset.releaseChannel;
	const hosted = channel === 'hosted-beta';
	const inspection = channel === 'inspection' || hosted;
	const prefix = inspection ? 'sortie-beta:' : '';
	const storageName = key => prefix + key;
	const storage = new Proxy(Object.create(null), {
		get(_target, key) {
			if (key === 'getItem') return name => localStorage.getItem(storageName(name));
			if (key === 'setItem') return (name, value) => localStorage.setItem(storageName(name), value);
			if (key === 'removeItem') return name => localStorage.removeItem(storageName(name));
			return localStorage.getItem(storageName(key)) ?? undefined;
		},
		set(_target, key, value) {
			localStorage.setItem(storageName(key), value);
			return true;
		},
		deleteProperty(_target, key) {
			localStorage.removeItem(storageName(key));
			return true;
		},
	});
	const name = 'Sortie Simulator Extended';
	const version = 'v0.9.0-beta.1';
	const maxImport = 32 * 1024 * 1024;
	const decoderURL = new URL('backup-decoder.js', document.currentScript.src);
	function parseImport(text) {
		if (typeof text !== 'string' || text.length > maxImport) throw new RangeError('Import size');
		const value = JSON.parse(text);
		const pending = [[value, 0]];
		let count = 0;
		while (pending.length) {
			const [item, depth] = pending.pop();
			if (++count > 2_000_000 || depth > 160) throw new RangeError('Import complexity');
			if (typeof item === 'number' && !Number.isFinite(item)) throw new RangeError('Import number');
			if (!item || typeof item !== 'object') continue;
			for (const key of Object.keys(item)) {
				if (key === '__proto__' || key === 'prototype' || key === 'constructor') throw new TypeError('Import key');
				if (pending.length + count >= 2_000_000) throw new RangeError('Import complexity');
				pending.push([item[key], depth + 1]);
			}
		}
		return value;
	}
	function checkFile(file) {
		if (file.size > maxImport) throw new RangeError('Import size');
		return file;
	}
	function allowsCompressedLink(bytes) {
		if (bytes.length < 13 || bytes.length > 1024 * 1024) return false;
		const header = new DataView(Uint8Array.from(bytes.slice(0, 13)).buffer);
		return header.getUint32(1, true) <= maxImport &&
			header.getUint32(5, true) <= maxImport && header.getUint32(9, true) === 0;
	}
	function decodeBackup(kind, payload) {
		if (kind === 'link' && !allowsCompressedLink(payload)) return Promise.reject(new RangeError('Link size'));
		if (kind === 'backup' && (typeof payload !== 'string' || payload.length > maxImport)) {
			return Promise.reject(new RangeError('Backup size'));
		}
		return new Promise((resolve,reject) => {
			const worker = new Worker(decoderURL);
			const finish = (ok,value) => {
				clearTimeout(timeout);
				worker.terminate();
				if (ok) resolve(value);
				else reject(new Error('Invalid or oversized backup'));
			};
			const timeout = setTimeout(() => finish(false),8000);
			worker.onmessage = ({data}) => finish(data.ok,data.value);
			worker.onmessageerror = () => finish(false);
			worker.onerror = event => { event.preventDefault(); finish(false); };
			try { worker.postMessage({kind,payload,limit:maxImport}); }
			catch { finish(false); }
		});
	}
	function blockExternal() {
		if (!inspection) return false;
		const en = storage.sim2_lang === 'en';
		window.alert(hosted ? (en ?
			'External integrations are paused in this beta. Use file or text export.' :
			'このベータでは外部連携を休止しています。ファイルまたはテキスト出力をご利用ください。') : en ?
			'External services are paused in this local beta review. Use local file or text export.' :
			'ローカルレビュー版では外部サービス連携を保留しています。ファイルまたはテキストでの保存をご利用ください。');
		return true;
	}
	document.addEventListener('DOMContentLoaded', () => {
		if (!inspection) return;
		const footer = document.querySelector('#release-information');
		if (!footer) return;
		footer.hidden = false;
		footer.querySelector('span').textContent = name + ' ' + version;
	});
	return Object.freeze({ hosted, inspection, name, version, storage, storageName,
		parseImport, checkFile, allowsCompressedLink, decodeBackup, blockExternal });
})();
