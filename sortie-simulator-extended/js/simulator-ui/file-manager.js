// File manager: saves whole simulator states (all slots A-G, settings, results) as files that live in
// folders, shown as a tree in a left drawer with the opened files as tabs along the top.
// Storage is IndexedDB (falls back to memory when unavailable); files can be exported/imported as JSON.
COMMON.promiseI18n.then(() => {

const UI_MAIN = COMMON.UI_MAIN;

var FM_UI_KEY = 'sim2_fm_ui';
var FM_DRAWER_W = 300;
var FM_DIRTY_POLL_MS = 1500;   // how often unsaved changes of the open file are checked
var FM_RESTORE_POLL_MS = 300;  // wait for the simulator to finish starting up
const compactFiles=matchMedia('(max-width: 1000px), (max-width: 1100px) and (pointer: coarse)');

var FILE_DB = {
	db: null,
	mem: { nodes: {}, data: {} },
	ok: false,
	open: function() {
		// ask the browser not to evict this origin's storage when disk space runs low
		try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch(e) { console.warn('fm: persist failed',e); }
		return new Promise((resolve) => {
			try {
				let req = indexedDB.open(SORTIE_RELEASE.storageName('kcsim_files'),1);
				req.onupgradeneeded = () => {
					req.result.createObjectStore('nodes',{ keyPath: 'id' });
					req.result.createObjectStore('data');
				};
				req.onsuccess = () => { this.db = req.result; this.ok = true; resolve(true); };
				req.onerror = () => resolve(false);
				req.onblocked = () => resolve(false);
			} catch(e) { console.error(e); resolve(false); }
		});
	},
	_req: function(store,mode,fn) {
		return new Promise((resolve,reject) => {
			let tx = this.db.transaction(store,mode), os = tx.objectStore(store), r = fn(os);
			tx.oncomplete = () => resolve(r && r.result !== undefined ? r.result : undefined);
			tx.onerror = () => reject(tx.error);
			tx.onabort = () => reject(tx.error);
		});
	},
	getAllNodes: function() {
		if (!this.ok) return Promise.resolve(Object.values(this.mem.nodes).map(n => Object.assign({},n)));
		return this._req('nodes','readonly',os => os.getAll());
	},
	putNode: function(node) {
		let n = JSON.parse(JSON.stringify(node));
		if (!this.ok) { this.mem.nodes[n.id] = n; return Promise.resolve(); }
		return this._req('nodes','readwrite',os => {
			const read=os.get(n.id);
			read.onsuccess=()=>os.put({...n,revision:read.result?.revision ?? n.revision});
		}).then(() => this._notify({ kind: 'node', id: n.id }));
	},
	moveToFolder(id,parent) {
		const move=rows=>{
			const nodes=new Map(rows.map(node=>[node.id,node]));
			const node=nodes.get(id);
			const seen=new Set([id]);
			for (let ancestor=parent;ancestor;) {
				const folder=nodes.get(ancestor);
				if (seen.has(ancestor) || folder?.type!=='folder') return null;
				seen.add(ancestor);
				ancestor=folder.parent;
			}
			return node ? {...node,parent,order:Date.now()} : null;
		};
		if (!this.ok) {
			const next=move(Object.values(this.mem.nodes));
			if (next) this.mem.nodes[id]=next;
			return Promise.resolve(next);
		}
		return new Promise((resolve,reject)=>{
			const tx=this.db.transaction('nodes','readwrite'), store=tx.objectStore('nodes');
			const request=store.getAll();
			let next;
			request.onsuccess=()=>{ next=move(request.result);if(next) store.put(next); };
			tx.onabort=()=>reject(tx.error);
			tx.oncomplete=()=>{ if(next) this._notify({kind:'node',id});resolve(next); };
		});
	},
	writeFile(node,data,expected,existing) {
		const n=JSON.parse(JSON.stringify(node));
		const revision=crypto.randomUUID();
		const validate=current=>existing ? !!current&&(expected===undefined||expected===(current.revision ?? null)) : !current;
		const record=current=>({...current||n,updated:Date.now(),revision});
		if (!this.ok) {
			const current=this.mem.nodes[n.id];
			if (!validate(current)) return Promise.resolve(null);
			const next=record(current);
			const serialized=JSON.stringify(data);
			this.mem.nodes[n.id]=next; this.mem.data[n.id]=serialized;
			return Promise.resolve(next);
		}
		return new Promise((resolve,reject)=>{
			const tx=this.db.transaction(['nodes','data'],'readwrite');
			const nodes=tx.objectStore('nodes');
			const read=nodes.get(n.id);
			let next=null, failure;
			read.onsuccess=()=>{
				if (!validate(read.result)) return;
				try {
					next=record(read.result);
					nodes.put(next);
					tx.objectStore('data').put(data,n.id);
				} catch (error) { failure=error;tx.abort(); }
			};
			tx.oncomplete=()=>{
				if (next) this._notify({kind:'data',id:n.id});
				resolve(next);
			};
			tx.onabort=()=>reject(failure || tx.error);
		});
	},
	_notify: function(msg) { if (this.onWrite) this.onWrite(msg); },
	getData: function(id) {
		if (!this.ok) return Promise.resolve(this.mem.data[id] ? JSON.parse(this.mem.data[id]) : null);
		return this._req('data','readonly',os => os.get(id)).then(d => d || null);
	},
	readFile(id) {
		if (!this.ok) return this.getData(id).then(data=>({node:this.mem.nodes[id],data}));
		return new Promise((resolve,reject)=>{
			const tx=this.db.transaction(['nodes','data'],'readonly');
			const node=tx.objectStore('nodes').get(id);
			const data=tx.objectStore('data').get(id);
			tx.oncomplete=()=>resolve({node:node.result,data:data.result});
			tx.onabort=()=>reject(tx.error);
		});
	},
	insertTree(records,parent) {
		if (!this.ok) {
			if (parent && this.mem.nodes[parent]?.type!=='folder') return Promise.reject(new Error('Import folder was removed'));
			const data=records.map(row=>row.data==null?null:JSON.stringify(row.data));
			for (const {node} of records) if (this.mem.nodes[node.id]) return Promise.reject(new Error('Duplicate file ID'));
			for (const [index,{node}] of records.entries()) {
				this.mem.nodes[node.id]=node;
				if (data[index]!=null) this.mem.data[node.id]=data[index];
			}
			return Promise.resolve();
		}
		return new Promise((resolve,reject)=>{
			const tx=this.db.transaction(['nodes','data'],'readwrite');
			const nodes=tx.objectStore('nodes'), data=tx.objectStore('data');
			let failure;
			const insert=()=>{
				try {
					for (const row of records) {
						nodes.add(row.node);
						if (row.data!=null) data.add(row.data,row.node.id);
					}
				} catch(error) { failure=error;tx.abort(); }
			};
			if (parent) {
				const read=nodes.get(parent);
				read.onsuccess=()=>{
					if (read.result?.type==='folder') insert();
					else { failure=new Error('Import folder was removed');tx.abort(); }
				};
			} else insert();
			tx.oncomplete=()=>{ this._notify({kind:'node'});resolve(); };
			tx.onabort=()=>reject(failure || tx.error);
		});
	},
	putData: function(id,data,isPlain) {
		// plain JSON copy: IndexedDB cannot clone Vue proxies, and this also drops anything non-serialisable
		// (skipped when the caller already built plain JSON data, which matters for large results)
		let plain = isPlain ? data : JSON.parse(JSON.stringify(data));
		if (!this.ok) { this.mem.data[id] = JSON.stringify(plain); return Promise.resolve(); }
		return this._req('data','readwrite',os => os.put(plain,id)).then(() => this._notify({ kind: 'data', id: id }));
	},
	deleteNode: function(id) {
		if (!this.ok) { delete this.mem.nodes[id]; delete this.mem.data[id]; return Promise.resolve(); }
		return Promise.all([ this._req('nodes','readwrite',os => os.delete(id)), this._req('data','readwrite',os => os.delete(id)) ]).then(() => this._notify({ kind: 'delete', id: id }));
	},
};

const closedDrafts=new Map();
let autoTimer, autoTab, autoState;
var FILE_UI = Vue.createApp({
	data: () => ({
		appPrefs: COMMON.APP_PREFS.values,
		settingsError: '',
		closeDecision: null,
		saving: false,
		ready: false,
		persistent: true,
		nodes: [],
		expanded: {},
		tabs: [],
		activeId: null,
		drawerOpen: false,
		pinned: false,
		narrowFiles: compactFiles.matches,
		moreToolsOpen: false,
		moveRequest: null,
		search: '',
		selectedId: null,

		ctx: { show: false, x: 0, y: 0, id: null },
		renameId: null,
		renameText: '',
		dragId: null,
		drop: { id: null, pos: null },

		toast: '',
		toastTone: '',
		share: { show: false, url: '', loading: false, error: false, copied: false, name: '' },
		busy: false,
		scratchWarned: false,
		saveResults: true,
		homeOpen: false,
		settingsOpen: false,
	}),
	computed: {
		mainUI() { return UI_MAIN; },
		inventory() { return COMMON.INVENTORY.state; },
		recentFiles() {
			const files = this.nodes.filter(node => node.type === 'file').sort((a,b) => b.updated-a.updated);
			return files.slice(0,8);
		},
		rows: function() {
			let q = this.search.trim().toLowerCase(), rows = [];
			let keep = null;
			if (q) {
				// matching nodes plus their ancestors
				keep = new Set();
				for (let n of this.nodes) {
					if (n.name.toLowerCase().includes(q)) {
						let c = n;
						while (c && !keep.has(c.id)) { keep.add(c.id); c = this.nodeById(c.parent); }
					}
				}
			}
			let walk = (pid,depth) => {
				for (let n of this.children(pid)) {
					if (keep && !keep.has(n.id)) continue;
					rows.push({ node: n, depth: depth });
					if (n.type == 'folder' && (keep || this.expanded[n.id])) walk(n.id,depth+1);
				}
			};
			walk(null,0);
			return rows;
		},
		hasTabs: function() { return this.tabs.length > 0; },
	},
	methods: {
		changeAppPreference(name,value,event) {
			this.settingsError='';
			if (COMMON.APP_PREFS.set({[name]:value})) return;
			this.settingsError=this.$t('p221_setting_failed');
			if (event) {
				if (event.target.type==='checkbox') event.target.checked=this.appPrefs[name];
				else event.target.value=this.appPrefs[name];
			}
		},
		setPreferenceLanguage(locale) {
			try { SORTIE_RELEASE.storage.setItem('sim2_lang',locale); }
			catch { this.settingsError=this.$t('p221_setting_failed'); return; }
			this.settingsError='';
			this.mainUI.$i18n.locale=locale;
			document.documentElement.lang=locale;
		},
		resetAppPreferences() {
			if (!window.confirm(this.$t('p221_reset_confirm'))) return;
			const ranks=Object.fromEntries(this.planeTypes().map(type=>[type,7]));
			if (!COMMON.APP_PREFS.set({...COMMON.APP_PREFS.defaults,ranks})) {
				this.settingsError=this.$t('p221_setting_failed');
				return;
			}
			this.setPreferenceLanguage('ja');
		},
		exportAppPreferences() {
			this.download('sortie-preferences.json',{sortiePreferences:1,values:{...this.appPrefs}});
		},
		async importAppPreferences(event) {
			const file=event.target.files[0];
			if (!file) return;
			event.target.value='';
			this.settingsError='';
			try {
				const data=SORTIE_RELEASE.parseImport(await SORTIE_RELEASE.checkFile(file).text());
				const values=data?.values;
				if (data?.sortiePreferences!==1 || !values || typeof values!=='object' || Array.isArray(values) ||
					!Object.keys(values).length) throw new Error();
				if (!window.confirm(this.$t('p221_preferences_restore_confirm'))) return;
				if (!COMMON.APP_PREFS.set(values)) throw new Error();
				this.showToast(this.$t('p221_preferences_restored'),'success');
			} catch { this.settingsError=this.$t('p221_setting_failed'); }
		},
		planeTypes() { return COMMON.APP_PREFS.planeTypes; },
		planeLabel(type) {
			const key=COMMON.PICKER_CATEGORIES.types[type]?.[1];
			return key ? this.$t(key) : EQTDATA[type].name;
		},
		planeRank(type) { return COMMON.APP_PREFS.rank(type); },
		rankLabel(rank) { return ['—','|','||','|||','/','//','///','»'][rank]; },
		setPlaneRank(type,rank) {
			const types=type ? [type] : this.planeTypes();
			this.changeAppPreference('ranks',{...this.appPrefs.ranks,...Object.fromEntries(types.map(id=>[id,rank]))});
		},
		jumpToSection(event) {
			const [ref,index]=event.target.value.split(':');
			if (ref) this.mainUI.onclickNavButton(ref,index==null ? undefined : +index);
			event.target.value='';
		},
		openInventory() { COMMON.INVENTORY_MANAGER?.open(); },
		pauseAutoSaveForRestore() {
			clearTimeout(autoTimer); autoTimer=null;
			const tab=this.tabs.find(t=>t.id===this.activeId);
			if (tab) tab.revisionKnown=false;
		},
		inventoryPreference(key,event) {
			COMMON.INVENTORY.preferences({[key]:event.target.checked}).catch(()=>{
				event.target.checked=COMMON.INVENTORY.state.data.settings[key];
				this.settingsError=this.$t('p221_setting_failed');
			});
		},
		resetSelectorPreferences() {
			COMMON.WORKBENCH?.clearPickerPreferences();
			COMMON.INVENTORY.preferences({shipType:'',shipSort:'',shipDirection:-1,itemType:'',itemSorts:{}}).catch(()=>{});
		},
		tr: function(key,args) { return this.$t(key,args || []); },
		nodeById: function(id) { return id == null ? null : this.nodes.find(n => n.id == id) || null; },
		children: function(pid) {
			return this.nodes.filter(n => (n.parent || null) == (pid || null)).sort((a,b) => {
				if (a.type != b.type) return a.type == 'folder' ? -1 : 1;
				return (a.order - b.order) || a.name.localeCompare(b.name);
			});
		},
		isDescendant: function(id,ancestorId) {
			let c = this.nodeById(id);
			while (c) {
				if (c.id == ancestorId) return true;
				c = this.nodeById(c.parent);
			}
			return false;
		},
		newId: function() { return 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2,8); },
		uniqueName: function(parent,base) {
			let names = new Set(this.children(parent).map(n => n.name));
			if (!names.has(base)) return base;
			for (let i=2; ; i++) if (!names.has(base+' '+i)) return base+' '+i;
		},
		showToast: function(msg,tone = '') {
			this.toast = msg;
			this.toastTone = tone;
			clearTimeout(this._toastTimer);
			this._toastTimer = setTimeout(this.dismissToast, tone==='success' ? 2600 : 5000);
		},
		dismissToast() { clearTimeout(this._toastTimer); this.toast=''; },
		clearPickerHistory(kind) { COMMON.WORKBENCH?.clearHistory(kind); },

		// ---- persistence of the UI itself ----
		persistUI: function() {
			try {
				SORTIE_RELEASE.storage[FM_UI_KEY] = JSON.stringify({
					expanded: this.expanded, pinned: this.pinned, drawerOpen: this.drawerOpen, saveResults: this.saveResults,
					tabs: this.tabs.map(t => t.id), activeId: this.activeId,
				});
			} catch(e) { console.warn('fm: could not store UI state',e); }
		},
		applyLayout: function() {
			this.narrowFiles=compactFiles.matches;
			let open = this.drawerOpen && this.pinned && !this.narrowFiles;
			document.body.classList.toggle('fmPinned',open);
			document.body.style.setProperty('--fmw',open ? FM_DRAWER_W+'px' : '0px');
		},

		// ---- tree operations ----
		onclickToggleDrawer: function() {
			if (this.drawerOpen) { this.closeDrawer(); return; }
			this.drawerOpen = true;
			this.applyLayout();
			this.persistUI();
			if (this.narrowFiles) this.$nextTick(()=>this.$refs.drawerClose?.focus({preventScroll:true}));
		},
		closeDrawer: function() {
			const restore=this.narrowFiles && this.$refs.drawer?.contains(document.activeElement);
			this.drawerOpen = false;
			this.ctx.show = false;
			this.applyLayout();
			this.persistUI();
			if (restore) this.$refs.drawerToggle?.focus({preventScroll:true});
		},
		drawerTab(event) {
			if (!this.narrowFiles) return;
			const controls=[...this.$refs.drawer.querySelectorAll('button,input,select,[tabindex="0"]')]
				.filter(element=>!element.disabled && element.getClientRects().length);
			if (!controls.length) return;
			if (event.shiftKey && document.activeElement===controls[0]) {
				event.preventDefault();controls.at(-1).focus();
			} else if (!event.shiftKey && document.activeElement===controls.at(-1)) {
				event.preventDefault();controls[0].focus();
			}
		},
		onDocumentClick: function(e) {
			const target = e.target;
			if (!(target instanceof Element) || target.closest('.fmDrawer, .fmCtx, .fmBurger')) return;
			if (this.share.show || COMMON.modalCount || target.closest('.fmShareBack, .modalContent, .overlayDark')) return;
			this.ctx.show = false;
			if (this.drawerOpen && !this.pinned && !this.dragId && !this.renameId &&
				!this.busy && !UI_MAIN.isDragging && !COMMON.isDraggingEquipment && UI_MAIN.routeDragging == null &&
				!target.closest('.fmTabBar, .fmFileControl')) {
				this.closeDrawer();
			}
		},
		dismissEscape: function() {
			if (this.ctx.show) {
				this.ctx.show=false;
				this._contextAnchor?.focus({preventScroll:true});
				return true;
			}
			if (this.moreToolsOpen && this.narrowFiles && !this.drawerOpen) {
				this.moreToolsOpen=false;
				this.$refs.moreTools?.focus({preventScroll:true});
				return true;
			}
			if (!this.drawerOpen || (this.pinned&&!this.narrowFiles) || this.renameId || this.busy) return false;
			const restoreFocus = this.$refs.drawer.contains(document.activeElement);
			this.closeDrawer();
			if (restoreFocus) this.$refs.drawerToggle.focus({ preventScroll: true });
			return true;
		},
		closeShare: function() {
			this.share.show = false;
			const target = this.drawerOpen ? this.$refs.drawer.querySelector('button') : this.$refs.drawerToggle;
			target.focus({ preventScroll: true });
		},
		onclickPin: function() {
			this.pinned = !this.pinned;
			this.applyLayout();
			this.persistUI();
		},
		parentForNew: function() {
			let n = this.nodeById(this.selectedId);
			if (!n) n = this.nodeById(this.activeId);
			if (!n) return null;
			return n.type == 'folder' ? n.id : (n.parent || null);
		},
		onclickRow: function(node,e) {
			this.selectedId = node.id;
			this.ctx.show = false;
			if (node.type == 'folder') {
				this.expanded[node.id] = !this.expanded[node.id];
				this.persistUI();
			} else if (e.detail < 2 || e.type==='keydown') {
				this.openFile(node.id);
			}
		},
		onclickNewFolder: function(parent) {
			if (parent === undefined) parent = this.parentForNew();
			let node = { id: this.newId(), parent: parent, type: 'folder', name: this.uniqueName(parent,this.tr('fm_new_folder')), order: Date.now(), updated: Date.now() };
			this.nodes.push(node);
			FILE_DB.putNode(node);
			if (parent) this.expanded[parent] = true;
			this.drawerOpen = true;
			this.selectedId = node.id;
			this.startRename(node.id);
			this.persistUI();
		},
		onclickNewFile: async function(parent) {
			if (this.saving || this.busy) return;
			if (parent === undefined) parent = this.parentForNew();
			if (!this.checkScratch()) return;
			let node = { id: this.newId(), parent: parent, type: 'file', name: this.uniqueName(parent,this.tr('fm_new_file')), order: Date.now(), updated: Date.now() };
			// a new file starts out as a blank simulator
			if (!(await this.leaveCurrent())) return;
			this.nodes.push(node);
			if (parent) this.expanded[parent] = true;
			this.selectedId = node.id;
			if (!UI_MAIN.loadFileData(null)) { this.nodes.pop(); this.showToast(this.tr('fm_busy'),'warning'); return; }
			this.tabs.push({ id: node.id, working: null, baseline: '', dirty: false });
			this.activeId = node.id;
			const created=await this.saveTab(node,{create:true});
			if (!created) {
				this.nodes=this.nodes.filter(entry=>entry.id!==node.id);
				const draft=this.tabs.find(tab=>tab.id===node.id);
				if (draft) {
					draft.detachedName=node.name;
					draft.dirty=true;
					draft.revisionKnown=false;
				}
				this.persistUI();
				return;
			}
			if (this.drawerOpen) this.startRename(node.id);
			this.persistUI();
		},
		checkScratch: function() {
			// no file open: whatever is on screen is an unsaved scratch state that opening a file would replace
			if (this.activeId || this.scratchWarned) return true;
			if (!window.confirm(this.tr('fm_scratch_warn'))) return false;
			this.scratchWarned = true;
			return true;
		},
		// keeps unsaved edits of the open tab in memory before the screen is taken over by another file
		leaveCurrent: async function() {
			if (!UI_MAIN.canSim) { this.showToast(this.tr('fm_busy'),'warning'); return false; }
			let tab = this.tabs.find(t => t.id == this.activeId);
			if (tab) {
				this.refreshDirty();
				tab.working = tab.dirty ? UI_MAIN.uiToFileData() : null;
			}
			return true;
		},
		openFile: async function(id) {
			let node = this.nodeById(id);
			const detached=this.tabs.find(tab=>tab.id===id && tab.detachedName && tab.working);
			if (!node && detached) node={id,type:'file',name:detached.detachedName};
			if (!node || node.type != 'file' || this.busy || this.saving) return;
			if (id == this.activeId) return;
			if (!this.checkScratch()) return;
			this.busy=true;
			if (!(await this.leaveCurrent())) { this.busy=false;return; }
			let tab = this.tabs.find(t => t.id == id);
			if (!tab) {
				const draft=closedDrafts.get(id);
				this.tabs.push({ id, working:draft?.working||null, baseline:draft?.baseline||'', dirty:!!draft,
					revision:draft ? draft.revision : node.revision ?? null,revisionKnown:!draft||draft.revisionKnown });
				closedDrafts.delete(id);
				tab = this.tabs.find(t => t.id == id); // the reactive object, not the plain one that was pushed
			}
			// what is on screen now, so a failed load cannot leave a blank screen that a later save writes into the old file
			let backup = null;
			try {
				const stored=tab.working ? null : await FILE_DB.readFile(id);
				if (stored && stored.node?.type!=='file') throw new Error('missing file');
				let data = tab.working || stored?.data;
				if (!this.validFileData(data)) throw new Error('invalid file data');
				backup = UI_MAIN.uiToFileData();
				if (!UI_MAIN.loadFileData(data)) throw new Error('busy');
				this.activeId = id;
				this.selectedId = id;
				if (!tab.working) {
					tab.dirty = false;
					tab.revision=stored.node.revision ?? null;
					tab.revisionKnown=true;
					tab.remoteChanged=false;
					// compare against the state as the UI normalised it, not the raw file
					tab.baseline=UI_MAIN.fileStateStr(this.saveResults);
				} else {
					tab.dirty = true;
				}
			} catch(e) {
				console.error(e);
				this.tabs = this.tabs.filter(t => t.id != id);
				if (backup) { try { UI_MAIN.loadFileData(backup); } catch(e2) { console.error(e2); } }
				this.showToast(this.tr('fm_open_error'),'error');
			}
			this.busy = false;
			this.persistUI();
		},
		// minimal shape check for data read from IndexedDB or imported files
		validFileData: function(d) {
			let isObj = o => o !== null && typeof o === 'object' && !Array.isArray(o);
			if (!isObj(d) || !isObj(d.save)) return false;
			if (d.slots != null && !Array.isArray(d.slots)) return false;
			if ((d.slots || []).some(s => s !== null && !isObj(s))) return false;
			if (d.active != null && !Number.isInteger(d.active)) return false;
			if (d.fileVersion != null && d.fileVersion !== 1) return false;
			const valid = COMMON.FLEET_WORKSPACE.validSave;
			if (!valid(d.save) || (d.slots || []).some(slot => slot?.save && !valid(slot.save))) return false;
			return true;
		},
		onclickTab: function(id) { this.openFile(id); },
		closeTab: async function(id) {
			let tab = this.tabs.find(t => t.id == id);
			if (!tab || this.saving || this.busy || !UI_MAIN.canSim) return;
			if (id == this.activeId) this.refreshDirty();
			if (tab.dirty && this.appPrefs.confirmClose) { this.closeDecision=id; return; }
			if (tab.dirty) {
				const working=id===this.activeId ? UI_MAIN.uiToFileData(this.saveResults) : tab.working;
				if (working) {
					closedDrafts.set(id,{working,baseline:tab.baseline,revision:tab.revision,revisionKnown:tab.revisionKnown});
					if (closedDrafts.size>4) closedDrafts.delete(closedDrafts.keys().next().value);
				}
			}
			await this.finishClose(tab);
		},
		async resolveClose(save) {
			const id=this.closeDecision;
			const tab=this.tabs.find(t=>t.id===id);
			if (!tab || this.saving || this.busy || !UI_MAIN.canSim) return;
			if (save) {
				const node=this.nodeById(id);
				const active=id===this.activeId;
				if (!active&&!tab.working) return;
				const saved=await this.saveTab(node,{working:active?null:tab.working});
				if (!saved) return;
				if (tab.dirty) return;
			}
			this.closeDecision=null;
			await this.finishClose(tab);
		},
		async finishClose(tab) {
			const id=tab.id;
			let ind = this.tabs.indexOf(tab);
			if (id == this.activeId) {
				let next = this.tabs[ind+1] || this.tabs[ind-1];
				if (next) {
					tab.dirty = false; tab.working = null;
					this.tabs.splice(ind,1);
					this.activeId = null;
					this.scratchWarned=true;
					await this.openFile(next.id);
					this.persistUI();
					return;
				}
				this.activeId = null;
			}
			this.tabs.splice(ind,1);
			this.persistUI();
		},
		nodeName: function(id) { return this.nodeById(id)?.name ?? this.tabs.find(tab=>tab.id===id)?.detachedName ?? ''; },
		refreshDirty: function() {
			let tab = this.tabs.find(t => t.id == this.activeId);
			if (!tab || !UI_MAIN.canSave || !UI_MAIN.canSim) return;
			if (!tab.baseline) return; // still settling after load
			const state=UI_MAIN.fileStateStr(this.saveResults);
			tab.dirty = !!tab.detachedName || state !== tab.baseline;
			if (tab.dirty) this.queueAutoSave(tab,state);
		},
		queueAutoSave(tab,state) {
			if (!this.appPrefs.autoSave || !this.persistent || !tab.revisionKnown || tab.remoteChanged ||
				tab.failedAutoState===state || COMMON.modalCount || this.busy || this.saving) return;
			if (autoTimer && autoTab===tab.id && autoState===state) return;
			clearTimeout(autoTimer);
			autoTab=tab.id; autoState=state;
			autoTimer=setTimeout(async ()=>{
				autoTimer=null;
				if (this.activeId!==tab.id || !this.appPrefs.autoSave || this.busy || this.saving ||
					!UI_MAIN.canSim || !UI_MAIN.canSave || COMMON.modalCount || tab.remoteChanged) return;
				const latest=UI_MAIN.fileStateStr(this.saveResults);
				if (latest!==state) { if (latest!==tab.baseline) this.queueAutoSave(tab,latest); return; }
				if (latest===tab.baseline) return;
				if (!(await this.saveTab(this.nodeById(tab.id)))) tab.failedAutoState=state;
			},1000);
		},

		// ---- save ----
		writeCurrentTo: async function(node,{working,expected,create=false}={}) {
			const tab=this.tabs.find(t=>t.id===node.id);
			const baseline=working ? UI_MAIN.fileStateStrFromData(working,this.saveResults) : UI_MAIN.fileStateStr(this.saveResults);
			const data=working ? {...working} : UI_MAIN.uiToFileData(this.saveResults);
			if (working && !this.saveResults) data.slots=(data.slots||[]).map(slot=>slot&&({...slot,summary:null,results:null}));
			const revision=expected!==undefined ? expected : (tab ? tab.revision : node.revision) ?? null;
			const next=await FILE_DB.writeFile(node,data,revision,!create);
			if (!next) {
				if (tab) tab.remoteChanged=true;
				return null;
			}
			Object.assign(node,next);
			if (tab) {
				tab.baseline=baseline; tab.working=null; tab.remoteChanged=false;
				tab.revision=next.revision; tab.revisionKnown=true;
				tab.failedAutoState=null;
				tab.dirty=this.activeId===tab.id && UI_MAIN.fileStateStr(this.saveResults)!==baseline;
			}
			return data;
		},
		async saveTab(node,options) {
			if (!node || this.saving) return false;
			this.saving=true;
			try {
				if (!(await this.writeCurrentTo(node,options))) {
					this.showToast(this.tr('fm_conflict',[node.name]),'warning');
					return false;
				}
				this.showToast(this.tr('fm_saved',[node.name]),'success');
				return true;
			} catch(e) { this.saveFailed(e); return false; }
			finally { this.saving=false; }
		},
		onclickSave: async function() {
			if (!UI_MAIN.canSim || this.saving || this.busy) { this.showToast(this.tr('fm_busy'),'warning'); return; }
			let node = this.nodeById(this.activeId);
			if (!node) return this.onclickSaveAs();
			let curTab = this.tabs.find(t => t.id == this.activeId);
			if (!curTab?.remoteChanged) return this.saveTab(node);
			try {
				const latest=await FILE_DB.readFile(node.id);
				if (this.activeId!==node.id || !UI_MAIN.canSim || this.saving || this.busy) return;
				if (!latest.node) {
					this.showToast(this.tr('fm_conflict',[node.name]),'warning');
					return;
				}
				if (window.confirm(this.tr('fm_overwrite_confirm',[node.name]))) {
					await this.saveTab(node,{expected:latest.node.revision ?? null});
				}
			} catch(error) { this.saveFailed(error); }
		},
		saveFailed: function(e) {
			console.error(e);
			this.showToast(this.tr('fm_save_error') + ' (' + ((e && (e.name || e.message)) ? [e.name,e.message].filter(Boolean).join(': ') : String(e)).slice(0,120) + ')','error');
		},
		onclickSaveAs: async function() {
			if (!UI_MAIN.canSim || this.busy || this.saving) { this.showToast(this.tr('fm_busy'),'warning'); return; }
			let cur = this.nodeById(this.activeId);
			let parent = cur ? (cur.parent || null) : this.parentForNew();
			let name = window.prompt(this.tr('fm_saveas_prompt'),this.uniqueName(parent,this.nodeName(this.activeId) || this.tr('fm_new_file')));
			if (name == null) return;
			name = name.trim();
			if (!name) return;
			let node = { id: this.newId(), parent: parent, type: 'file', name: name, order: Date.now(), updated: Date.now() };
			const priorId=this.activeId;
			const baseline=UI_MAIN.fileStateStr(this.saveResults);
			this.saving=true;
			try {
				if (!(await this.writeCurrentTo(node,{create:true}))) throw new Error(this.tr('fm_save_error'));
				this.nodes.push(node);
				if (this.activeId!==priorId) return;
				// the tab of the old file (unchanged on disk) is replaced by the new file
				let oldInd = this.tabs.findIndex(t => t.id === priorId);
				let tab = { id: node.id, working: null, baseline, dirty: UI_MAIN.fileStateStr(this.saveResults)!==baseline,
					revision:node.revision,revisionKnown:true };
				if (oldInd >= 0) this.tabs.splice(oldInd,1,tab); else this.tabs.push(tab);
				this.activeId = node.id;
				this.selectedId = node.id;
				this.scratchWarned = true;
				if (parent) this.expanded[parent] = true;
				this.drawerOpen = true;
				this.persistUI();
				this.showToast(this.tr('fm_saved',[node.name]),'success');
			} catch(e) {
				this.saveFailed(e);
			} finally { this.saving=false; }
		},
		onclickDuplicate: async function(id) {
			let node = this.nodeById(id);
			if (!node) return;
			this.ctx.show = false;
			let copy = async (src,parent,rename) => {
				let n = { id: this.newId(), parent: parent, type: src.type, name: rename ? this.uniqueName(parent,this.tr('fm_copy_of',[src.name])) : src.name, order: Date.now(), updated: Date.now() };
				this.nodes.push(n);
				await FILE_DB.putNode(n);
				if (src.type == 'file') {
					let d = await FILE_DB.getData(src.id);
					if (d) await FILE_DB.putData(n.id,d);
				} else {
					for (let c of this.children(src.id)) await copy(c,n.id,false);
				}
				return n;
			};
			try {
				let n = await copy(node,node.parent || null,true);
				this.selectedId = n.id;
				if (node.parent) this.expanded[node.parent] = true;
			} catch(e) { console.error(e); this.showToast(this.tr('fm_save_error'),'error'); }
		},

		// ---- rename / delete / move ----
		startRename: function(id) {
			let n = this.nodeById(id);
			if (!n) return;
			this.ctx.show = false;
			this.renameId = id;
			this.renameText = n.name;
			this.$nextTick(() => {
				let el = this.$refs['rename'+id];
				if (el) el = Array.isArray(el) ? el[0] : el;
				if (el) { el.focus(); el.select(); }
			});
		},
		commitRename: function() {
			let n = this.nodeById(this.renameId);
			this.renameId = null;
			if (!n) return;
			let name = this.renameText.trim();
			if (!name || name == n.name) return;
			n.name = name;
			n.updated = Date.now();
			FILE_DB.putNode(n);
		},
		cancelRename: function() { this.renameId = null; },
		onRenameKey: function(e) {
			if (COMMON.isComposingKey(e) || !['Enter', 'Escape'].includes(e.key)) return;
			e.preventDefault();
			e.stopPropagation();
			if (e.key === 'Enter') this.commitRename();
			else this.cancelRename();
		},
		onclickDelete: async function(id) {
			let node = this.nodeById(id);
			if (!node) return;
			this.ctx.show = false;
			let ids = [id];
			let collect = pid => { for (let c of this.nodes.filter(n => n.parent == pid)) { ids.push(c.id); collect(c.id); } };
			collect(id);
			let msg = node.type == 'folder' ? this.tr('fm_delete_folder',[node.name,ids.length-1]) : this.tr('fm_delete_file',[node.name]);
			if (!window.confirm(msg)) return;
			// children first; the tree only forgets what was really deleted, so a failure cannot leave it out of step with the DB
			let done = [];
			try {
				for (let did of ids.slice().reverse()) {
					await FILE_DB.deleteNode(did);
					done.push(did);
				}
			} catch(e) {
				console.error(e);
				this.showToast(this.tr('fm_delete_error'),'error');
			}
			this.tabs = this.tabs.filter(t => !done.includes(t.id));
			this.nodes = this.nodes.filter(n => !done.includes(n.id));
			if (done.includes(this.activeId)) this.activeId = null;
			if (done.includes(this.selectedId)) this.selectedId = null;
			this.persistUI();
		},
		onclickDeleteTree: function() { if (this.selectedId) this.onclickDelete(this.selectedId); },

		onDragStart: function(node,e) {
			this.dragId = node.id;
			e.dataTransfer.effectAllowed = 'move';
			try { e.dataTransfer.setData('text/plain',node.id); } catch(err) { console.warn('fm: setData failed',err); }
		},
		onDragOver: function(node,e) {
			if (!this.dragId) return;
			if (this.dragId == node.id || this.isDescendant(node.id,this.dragId)) {
				this.drop = { id: node.id, pos: 'invalid' };
				e.dataTransfer.dropEffect = 'none';
				return;
			}
			e.preventDefault();
			let r = e.currentTarget.getBoundingClientRect(), y = (e.clientY-r.top)/r.height;
			let pos = node.type == 'folder' ? (y < 0.25 ? 'before' : y > 0.75 ? 'after' : 'into') : (y < 0.5 ? 'before' : 'after');
			this.drop = { id: node.id, pos: pos };
		},
		onDragOverRoot: function(e) {
			if (!this.dragId) return;
			e.preventDefault();
			this.drop = { id: null, pos: 'root' };
		},
		onDragEnd: function() {
			this.dragId = null;
			this.drop = { id: null, pos: null };
		},
		onDrop: function(node,e) {
			e.preventDefault();
			e.stopPropagation();
			let id = this.dragId, pos = this.drop.pos;
			this.onDragEnd();
			if (!id || !node || id == node.id) return;
			this.moveNode(id,node,pos);
		},
		onDropRoot: function(e) {
			e.preventDefault();
			let id = this.dragId;
			this.onDragEnd();
			if (id) this.moveNode(id,null,'root');
		},
		moveNode: function(id,target,pos) {
			let node = this.nodeById(id);
			if (!node || (target && this.isDescendant(target.id,id))) return;
			let parent, siblings;
			if (pos == 'into') parent = target.id;
			else if (pos == 'root' || !target) parent = null;
			else parent = target.parent || null;
			siblings = this.children(parent).filter(n => n.id != id);
			let at = siblings.length;
			if (pos == 'before') at = siblings.findIndex(n => n.id == target.id);
			else if (pos == 'after') at = siblings.findIndex(n => n.id == target.id)+1;
			node.parent = parent;
			siblings.splice(at,0,node);
			siblings.forEach((n,i) => {
				let o = (i+1)*10;
				if (n.order != o || n.id == id) { n.order = o; FILE_DB.putNode(n); }
			});
			if (parent) this.expanded[parent] = true;
			this.persistUI();
		},

		// ---- context menu ----
		openMove(id) {
			const node=this.nodeById(id);
			if (!node || this.busy) return;
			this.ctx.show=false;
			this.moveRequest={id,parent:node.parent||''};
		},
		async confirmMove() {
			const move=this.moveRequest;
			if (!move || this.busy) return;
			this.busy=true;
			try {
				const node=await FILE_DB.moveToFolder(move.id,move.parent||null);
				if (!node) { this.showToast(this.$t('p3_move_changed'),'warning');return; }
				const local=this.nodeById(node.id);
				if (local) Object.assign(local,node);
				if (node.parent) this.expanded[node.parent]=true;
				this.moveRequest=null;
				this.persistUI();
			} catch(error) {this.saveFailed(error);}
			finally {this.busy=false;}
		},
		onctxRow: function(node,e) {
			e.preventDefault();
			this._contextAnchor=e.currentTarget;
			this.selectedId = node.id;
			const rect=e.currentTarget?.getBoundingClientRect?.();
			this.ctx = { show: true, x: Math.max(8,Math.min(e.clientX||rect?.left||8,window.innerWidth-190)),
				y: Math.max(8,Math.min(e.clientY||rect?.bottom||8,window.innerHeight-280)), id: node.id };
			this.$nextTick(()=>this.$refs.contextMenu?.querySelector('button')?.focus({preventScroll:true}));
		},
		onctxEmpty: function(e) {
			e.preventDefault();
			this.selectedId = null;
			this.ctx = { show: true, x: Math.min(e.clientX,window.innerWidth-190), y: Math.min(e.clientY,window.innerHeight-200), id: null };
		},
		ctxNode: function() { return this.nodeById(this.ctx.id); },
		ctxParent: function() {
			let n = this.ctxNode();
			if (!n) return null;
			return n.type == 'folder' ? n.id : (n.parent || null);
		},

		// ---- export / import ----
		fileDataFor: async function(id) {
			let tab = this.tabs.find(t => t.id == id);
			if (id == this.activeId && UI_MAIN.canSim) return UI_MAIN.uiToFileData();
			if (tab && tab.working) return tab.working;
			return FILE_DB.getData(id);
		},
		buildExportTree: async function(node) {
			if (node.type == 'file') return { type: 'file', name: node.name, data: await this.fileDataFor(node.id) };
			let kids = [];
			for (let c of this.children(node.id)) kids.push(await this.buildExportTree(c));
			return { type: 'folder', name: node.name, children: kids };
		},
		download: function(name,obj) {
			let blob = new Blob([JSON.stringify(obj)],{ type: 'application/json' });
			let a = document.createElement('a');
			a.href = URL.createObjectURL(blob);
			a.download = name;
			document.body.appendChild(a);
			a.click();
			setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); },1000);
		},
		onclickExport: async function(id) {
			this.ctx.show = false;
			let node = this.nodeById(id);
			if (!node) return;
			try {
				let tree = await this.buildExportTree(node);
				let safe = node.name.replace(/[\\/:*?"<>|]/g,'_');
				this.download(safe + (node.type == 'folder' ? '.kcsim-folder.json' : '.kcsim.json'),{ kcsimFiles: 1, tree: tree });
			} catch(e) { console.error(e); this.showToast(this.tr('fm_export_error'),'error'); }
		},
		onclickExportAll: async function() {
			this.ctx.show = false;
			try {
				let kids = [];
				for (let c of this.children(null)) kids.push(await this.buildExportTree(c));
				this.download('kcsim-all.kcsim-folder.json',{ kcsimFiles: 1, tree: { type: 'folder', name: 'all', children: kids, isRoot: true } });
			} catch(e) { console.error(e); this.showToast(this.tr('fm_export_error'),'error'); }
		},
		onclickImport: function() {
			this.ctx.show = false;
			this._importParent = this.parentForNew();
			this.$refs.importInput.value = '';
			this.$refs.importInput.click();
		},
		onchangeImport: async function(e) {
			const files=Array.from(e.target.files || []);
			if (!files.length || this.busy || this.saving || !UI_MAIN.canSim) return;
			const parent=this._importParent ?? null;
			const records=[], names=new Map();
			const stage=(item,par)=>{
				if (!names.has(par)) names.set(par,new Set(this.children(par).map(node=>node.name)));
				const used=names.get(par), base=String(item.name || this.tr('fm_new_file'));
				let name=base;
				for (let suffix=2;used.has(name);suffix++) name=base+' ('+suffix+')';
				used.add(name);
				const node={id:this.newId(),parent:par,type:item.type,name,order:Date.now()+records.length,updated:Date.now()};
				if (node.type==='file') node.revision=crypto.randomUUID();
				records.push({node,data:node.type==='file'?item.data:null});
				if (node.type==='folder') item.children.forEach(child=>stage(child,node.id));
			};
			this.busy=true;
			try {
				if (SORTIE_RELEASE.inspection && files.reduce((size, file) => size + file.size, 0) > 32 * 1024 * 1024) throw new RangeError('Import size');
				const trees = [];
				const validTree = (item,depth=0) => item && depth<100 &&
					(item.type==='file' ? this.validFileData(item.data) :
						item.type==='folder' && Array.isArray(item.children) && item.children.every(child=>validTree(child,depth+1)));
				for (let f of files) {
					let obj = SORTIE_RELEASE.parseImport(await SORTIE_RELEASE.checkFile(f).text());
					if (!obj || obj.kcsimFiles!==1 || !validTree(obj.tree)) throw new Error('format');
					if (obj.tree.type==='folder' && obj.tree.isRoot) trees.push(...obj.tree.children);
					else trees.push(obj.tree);
				}
				for (const tree of trees) stage(tree,parent);
				await FILE_DB.insertTree(records,parent);
				const existing=new Set(this.nodes.map(node=>node.id));
				for (const {node} of records) if (!existing.has(node.id)) this.nodes.push(node);
				if (parent) this.expanded[parent] = true;
				this.drawerOpen = true;
				this.persistUI();
				this.showToast(this.tr('fm_imported'),'success');
			} catch(err) {
				console.error(err);
				this.showToast(this.tr('fm_import_error'),'error');
			} finally { this.busy=false; }
		},

		// ---- share URL (same format as the simulator's share link) ----
		onclickShare: async function(id) {
			this.ctx.show = false;
			let node = this.nodeById(id);
			if (!node || node.type != 'file') return;
			if (SORTIE_RELEASE.inspection) {
				const message = this.$i18n.locale === 'en' ?
					'Create a link that contains this formation and its battle settings? Anyone with the link can read them.' :
					'編成と戦闘設定を含むリンクを作成しますか？ リンクを入手した人は内容を読み取れます。';
				if (!window.confirm(message)) return;
			}
			this.share = { show: true, url: '', loading: true, error: false, copied: false, name: node.name };
			const share = this.share;
			try {
				let data = await this.fileDataFor(id);
				let save = COMMON.FLEET_WORKSPACE.stripPrivate(JSON.parse(JSON.stringify(data.save)));
				if (SORTIE_RELEASE.inspection) delete save.memo;
				save.simSlotsShare = {
					active: data.active,
					slots: (data.slots || []).map((s,i) => {
						if (!s || !s.save) return null;
						let sv = COMMON.FLEET_WORKSPACE.stripPrivate(JSON.parse(JSON.stringify(s.save)));
						if (SORTIE_RELEASE.inspection) delete sv.memo;
						if (i != 0 && s.enemySync) { delete sv.battles; delete sv.startBranches; delete sv.startRoute; }
						return { save: sv, enemySync: s.enemySync };
					}),
				};
				LZMA.compress(JSON.stringify(save),9,(ab) => {
					if (!share.show) return;
					try {
						if (!ab || !SORTIE_RELEASE.allowsCompressedLink(ab)) throw new Error('Share link size');
						let url = new URL('simulator.html', window.location.href).href + '#backup=' + COMMON.arrayBufferToBase64(ab);
						share.url = url;
						share.loading = false;
						this.$nextTick(() => { let el = this.$refs.shareInput; if (el) el.select(); });
					} catch(err) { console.error(err); share.error = true; share.loading = false; }
				});
			} catch(e) {
				console.error(e);
				share.error = true;
				share.loading = false;
			}
		},
		onclickCopyShare: async function() {
			try {
				await navigator.clipboard.writeText(this.share.url);
				this.share.copied = true;
			} catch(e) {
				let el = this.$refs.shareInput;
				if (el) { el.select(); try { this.share.copied = document.execCommand('copy'); } catch(err) { console.warn('fm: copy failed',err); } }
			}
		},

		// ---- sync between several open simulator pages ----
		// whichever page saved last wins: the others reload the file list and, for a file they have open without
		// unsaved changes, the file itself
		broadcast: function(msg) { try { if (this._bc) this._bc.postMessage(msg); } catch(e) { console.warn('fm: broadcast failed',e); } },
		onRemoteChange: async function(msg) {
			try {
				const nodes=await FILE_DB.getAllNodes();
				const existing=new Set(nodes.map(node=>node.id));
				const removed=this.tabs.filter(tab=>!existing.has(tab.id)&&!tab.detachedName);
				for (const tab of removed) {
					if (!tab.working && tab.id!==this.activeId) continue;
					tab.detachedName=this.nodeById(tab.id)?.name || this.tr('fm_new_file');
					tab.dirty=true;
					tab.remoteChanged=true;
					tab.revisionKnown=false;
					this.showToast(this.$t('p3_detached_draft',[tab.detachedName]),'warning');
				}
				this.nodes=nodes;
				this.tabs=this.tabs.filter(tab=>existing.has(tab.id)||tab.detachedName);
				if (this.selectedId && !this.nodeById(this.selectedId)) this.selectedId = null;
				if (msg && msg.kind == 'data') {
					// a tab with unsaved changes of its own is not overwritten; it is flagged so that saving asks first
					let other = this.tabs.find(t => t.id == msg.id && t.id != this.activeId && t.working);
					if (other) { other.remoteChanged = true; this.showToast(this.tr('fm_conflict',[this.nodeName(other.id)]),'warning'); }
				}
				if (msg && msg.kind == 'data' && msg.id == this.activeId && existing.has(msg.id) && UI_MAIN.canSim) {
					this.refreshDirty();
					let tab = this.tabs.find(t => t.id == this.activeId);
					if (tab && (tab.dirty || this.saving || !tab.baseline)) {
						tab.remoteChanged = true;
						this.showToast(this.tr('fm_conflict',[this.nodeName(tab.id)]),'warning');
					} else if (tab) {
						const stored=await FILE_DB.readFile(tab.id);
						if (tab.id!==this.activeId) return;
						this.refreshDirty();
						if (tab.dirty || this.saving || !UI_MAIN.canSim) {
							tab.remoteChanged=true;
							this.showToast(this.tr('fm_conflict',[this.nodeName(tab.id)]),'warning');
							return;
						}
						if (stored.node && this.validFileData(stored.data) && UI_MAIN.loadFileData(stored.data)) {
							tab.baseline=UI_MAIN.fileStateStr(this.saveResults);
							tab.dirty=false;
							tab.revision=stored.node.revision ?? null;
							tab.revisionKnown=true;
							tab.remoteChanged=false;
							this.showToast(this.tr('fm_reloaded'),'success');
						}
					}
				}
			} catch(e) { console.error(e); }
		},
		
		// ---- startup ----
		init: async function() {
			compactFiles.addEventListener('change',this.applyLayout);
			this.persistent = await FILE_DB.open();
			try { this.nodes = await FILE_DB.getAllNodes(); } catch(e) { console.error(e); this.nodes = []; }
			let ui = {};
			try { ui = JSON.parse(SORTIE_RELEASE.storage[FM_UI_KEY] || '{}'); } catch(e) { console.warn('fm: bad stored UI state',e); }
			this.expanded = ui.expanded || {};
			this.pinned = !!ui.pinned;
			this.saveResults = ui.saveResults !== false;
			this.drawerOpen = !!ui.drawerOpen;
			this.tabs = (ui.tabs || []).filter(id => this.nodeById(id)).map(id => ({
				id,working:null,baseline:'',dirty:false,revision:this.nodeById(id)?.revision ?? null,revisionKnown:false,
			}));
			if (ui.activeId && this.tabs.find(t => t.id == ui.activeId)) {
				this.activeId = ui.activeId;
				// the screen already holds the last working state (restored from localStorage); judge changes against the file
				let tab = this.tabs.find(t => t.id == this.activeId);
				let wait = setInterval(async () => {
					if (!UI_MAIN.canSave || !UI_MAIN.canSim) return;
					clearInterval(wait);
					let d = await FILE_DB.getData(tab.id);
					tab.baseline=this.validFileData(d)?UI_MAIN.fileStateStrFromData(d,this.saveResults):UI_MAIN.fileStateStr(this.saveResults);
					this.refreshDirty();
					tab.revisionKnown=!tab.dirty;
				},FM_RESTORE_POLL_MS);
			}
			try {
				this._bc = new BroadcastChannel(SORTIE_RELEASE.storageName('kcsim_files'));
				this._bc.onmessage = (ev) => this.onRemoteChange(ev.data);
				FILE_DB.onWrite = (msg) => this.broadcast(msg);
			} catch(e) { console.warn('fm: BroadcastChannel unavailable',e); }
			this.applyLayout();
			this.ready = true;
			setInterval(() => { if (!document.hidden) this.refreshDirty(); },FM_DIRTY_POLL_MS);
			document.addEventListener('keydown',(e) => {
				if (e.defaultPrevented || COMMON.isComposingKey(e)) return;
				if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() == 's') {
					e.preventDefault();
					this.onclickSave();
				}
			});
			document.addEventListener('click', this.onDocumentClick, true);
			window.addEventListener('beforeunload',(e) => {
				this.refreshDirty();
				if (this.tabs.some(t => t.dirty || t.working)) { e.preventDefault(); e.returnValue = ''; }
			});
		},
	},
	mounted: function() {
		this.init();
		// follow the language switch of the main UI
		this.$watch(() => (COMMON.UI_MAIN && COMMON.UI_MAIN.$i18n) ? COMMON.UI_MAIN.$i18n.locale : null,(loc) => { if (loc) this.$i18n.locale = loc; });
	},
	beforeUnmount: function() {
		document.removeEventListener('click', this.onDocumentClick, true);
	},
}).component('vmodal',COMMON.CMP_MODAL).use(COMMON.i18n).mount('#divFiles');

COMMON.UI_FILES = FILE_UI;

});
