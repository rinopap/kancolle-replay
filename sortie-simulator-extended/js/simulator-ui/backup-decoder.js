importScripts('../../reader/lz-string.js', '../lib/lzma_worker-min.js');

self.onmessage = ({data:{kind, payload, limit}}) => {
	const finish = value => {
		if (typeof value !== 'string' || value.length === 0 || value.length > limit) {
			self.postMessage({ok:false});
			return;
		}
		self.postMessage({ok:true,value});
	};
	try {
		if (kind === 'link') {
			LZMA.decompress(payload, (value,error) => error ? self.postMessage({ok:false}) : finish(value));
		} else if (kind === 'backup') {
			const input = payload.trim();
			if (input.startsWith('{')) finish(input);
			else if (input.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,3}$/.test(input)) {
				finish(LZString.decompressFromBase64(input, limit));
			} else self.postMessage({ok:false});
		} else self.postMessage({ok:false});
	} catch {
		self.postMessage({ok:false});
	}
};
