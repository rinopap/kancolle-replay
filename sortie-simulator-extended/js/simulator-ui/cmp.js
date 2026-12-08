(() => {

const modalComponents = new WeakMap();
COMMON.isComposingKey = e => e.isComposing || e.keyCode === 229;
const visualViewport=window.visualViewport;
const compactViewport=matchMedia('(max-width: 660px), (pointer: coarse)');
if (visualViewport) {
	let frame;
	const resize=()=>{
		if (frame!=null) return;
		frame=requestAnimationFrame(()=>{
			frame=null;
			const style=document.documentElement.style;
			if (compactViewport.matches && visualViewport.scale===1) {
				style.setProperty('--p3-visible-height',visualViewport.height+'px');
				style.setProperty('--p3-visible-top',visualViewport.offsetTop+'px');
			} else {
				style.removeProperty('--p3-visible-height');
				style.removeProperty('--p3-visible-top');
			}
		});
	};
	visualViewport.addEventListener('resize',resize);
	visualViewport.addEventListener('scroll',resize);
	compactViewport.addEventListener('change',resize);
	resize();
}

document.addEventListener('keydown', e => {
	if (e.key !== 'Escape' || e.defaultPrevented || e.repeat || COMMON.isComposingKey(e)) return;
	const files = COMMON.UI_FILES;
	const main = COMMON.UI_MAIN;
	if (files?.dragId || main?.isDragging || COMMON.isDraggingEquipment || main?.routeDragging != null) return;

	const modal = Array.from(document.querySelectorAll('.modalContent')).reverse()
		.find(el => modalComponents.has(el) && el.getClientRects().length);
	if (files?.share.show) {
		files.closeShare();
	} else if (modal) {
		const component = modalComponents.get(modal);
		if (component.escapeClose) component.$emit('vclose');
	} else if (!files?.dismissEscape()) {
		return;
	}
	e.preventDefault();
});

COMMON.CMP_MODAL = {
	props: { active: Boolean, escapeClose: { type: Boolean, default: true } },
	emits: ['vclose'],
	data: () => ({
		
	}),
	methods: {
		focusContentTop: function() {
			this.$refs.contentTop.focus();
		},
		focusContentBottom: function() {
			this.$refs.contentBottom.focus();
		},
		setModalActive(active) {
			if (active === !!this._activeLock) return;
			this._activeLock = active;
			if (active) {
				this._previousFocus = document.activeElement;
				if (COMMON.modalCount++ <= 0) document.body.style.overflow = 'hidden';
				this.$nextTick(() => {
					if (!this._activeLock) return;
					const content=this.$refs.content;
					const title=content?.querySelector('h1,h2,h3,[aria-label]');
					const label=title?.getAttribute('aria-label') || title?.textContent.trim();
					if (label) content.setAttribute('aria-label',label);
					this.focusContentTop();
				});
			} else {
				if (--COMMON.modalCount <= 0) document.body.style.overflow = '';
				const focus=this._previousFocus;
				this._previousFocus=null;
				this.$nextTick(()=>{
					if (focus?.isConnected && focus.getClientRects().length &&
						(!COMMON.modalCount || focus.closest('.modalContent'))) focus.focus({preventScroll:true});
				});
			}
		},
	},
	mounted: function() {
		modalComponents.set(this.$refs.content, this);
		this.setModalActive(this.active);
	},
	beforeUnmount: function() {
		modalComponents.delete(this.$refs.content);
		this.setModalActive(false);
	},
	watch: {
		active(value) { this.setModalActive(value); },
	},
	template: document.getElementById('tmpModal')
};
COMMON.modalCount = 0;

COMMON.CMP_LOADING = {
	props: [],
	emits: [],
	data: () => ({
		txtLoading: '',
		active: false,
	}),
	methods: {
		_update: function() {
			setTimeout(function() {
				if (!this.txtLoading) {
					this.active = false;
					return;
				}
				this.txtLoading += ' •';
				if (this.txtLoading.length > 6) this.txtLoading = ' •';
				this._update();
			}.bind(this),500);
		},
		start: function() {
			if (this.txtLoading) return;
			this.txtLoading = ' •';
			if (!this.active) this._update();
		},
		stop: function() {
			this.txtLoading = '';
		},
	},
	template: document.getElementById('tmpLoading')
};

let messages = {
	en: {
		
	},
	ja: {
		
	},
}
for (let id in SHIPDATA) {
	let key = 'ship_name_'+SHIPDATA[id].name;
	messages.en[key] = SHIPDATA[id].name;
	messages.ja[key] = SHIPDATA[id].nameJP;
}
for (let id in EQDATA) {
	let key = 'equip_name_'+EQDATA[id].name;
	messages.en[key] = EQDATA[id].name;
	messages.ja[key] = EQDATA[id].nameJP;
}
async function init() {
	let datas = await Promise.all([
		fetch('js/data/strings_en.json').then(resp => resp.json()),
		fetch('js/data/strings_ja.json').then(resp => resp.json())
	]);
	let stringsEN = datas[0];
	let stringsJA = datas[1];
	for (let key in stringsEN) {
		messages.en[key] = stringsEN[key];
	}
	for (let key in stringsJA) {
		messages.ja[key] = stringsJA[key];
	}
	
	//note: using dev because prod behaves different? (component locale not reactive on $t)
	const locale=SORTIE_RELEASE.storage.sim2_lang === 'en' ? 'en' : 'ja';
	document.documentElement.lang=locale;
	COMMON.i18n = VueI18n.createI18n({
		locale,
		fallbackLocale: 'en',
		messages,
	});
}
COMMON.promiseI18n = init();

})();
