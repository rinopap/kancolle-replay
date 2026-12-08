COMMON.promiseI18n.then(() => {
	'use strict';
	const inventory = COMMON.INVENTORY;
	const errorKeys={
		'Unsupported JSON structure':'json_structure', 'Unsupported inventory backup':'backup',
		'Inventory category':'category', 'Unsupported inventory database record':'record',
		'Inventory database version changed':'version', 'Inventory database upgrade blocked':'blocked',
		'Inventory transaction aborted':'aborted', 'Inventory storage unavailable':'storage',
		ship:'ship', ships:'ship', equipment:'equipment', items:'equipment',
		'master ID':'master_id', 'instance ID':'instance_id', 'duplicate instance ID':'duplicate_id',
		'special effects':'effects', 'special effect':'effects', 'expansion slot':'expansion',
		'maximum aircraft slots':'slots', 'slot count':'slot_count', level:'level',
		experience:'experience', modernization:'modernization', 'sortie tag':'tag', remodel:'remodel', counts:'counts',
	};
	const board = Vue.createApp({
		data:()=>({
			active:false, tab:'overview', query:'', sort:'name', page:0,
			kind:'ships', text:'', pending:null, notice:'', error:'', busy:false,
			mode:'new', expected:null, confirmComplete:false, diffPage:0,
		}),
		computed:{
			data() { return inventory.state.data; },
			storageError() { return inventory.state.error ? this.errorText(inventory.state.error) : ''; },
			overview() {
				return ['ships','items'].map(kind=>{
					const dataset=this.data[kind];
					return {kind,dataset,summary:dataset ? inventory.inspect(kind,dataset) : null};
				});
			},
			rows() {
				if (this.tab!=='ships' && this.tab!=='items') return [];
				const ships=this.tab==='ships';
				const dataset=this.data[this.tab];
				if (!dataset) return [];
				const terms=this.query.trim().normalize('NFKC').toLocaleLowerCase();
				return dataset.rows.flatMap(row=>{
					const master=ships?SHIPDATA[row.masterId]:EQDATA[row.masterId];
					const name=this.$i18n.locale==='ja' ? master?.nameJP || master?.name : master?.name;
					const display=name || this.$t('p21_unknown_master')+' '+row.masterId;
					if (terms && ![display,master?.name,master?.nameJP,row.masterId,row.instanceId]
						.some(value=>value!=null&&String(value).normalize('NFKC').toLocaleLowerCase().includes(terms))) return [];
					if (ships) {
						const info=master ? inventory.shipStats(row) : null;
						return [{...row,name:display,id:row.identity,luck:info?.stats.luk ?? null}];
					}
					return row.counts.flatMap((count,remodel)=>count?[{...row,name:display,count,remodel,id:row.masterId+':'+remodel}]:[]);
				}).sort((a,b)=>{
					if (this.sort==='name') return a.name.localeCompare(b.name)||a.masterId-b.masterId||a.id.localeCompare(b.id);
					return (b[this.sort] ?? -1)-(a[this.sort] ?? -1)||a.masterId-b.masterId||a.id.localeCompare(b.id);
				});
			},
			pages() { return Math.max(1,Math.ceil(this.rows.length/60)); },
			visibleRows() { return this.rows.slice(this.page*60,(this.page+1)*60); },
			preview() {
				if (!this.pending) return [];
				return Object.entries(this.pending).map(([kind,dataset])=>({
					kind, next:dataset?inventory.inspect(kind,dataset):{count:0,unknown:[],incomplete:0},
					before:inventory.count(kind,this.data[kind]) ?? 0,
					diff:this.mode==='same'&&this.kind!=='backup' ? inventory.difference(kind,this.data[kind],dataset) : null,
				}));
			},
			previewConflict() {
				return !!this.pending && Object.keys(this.pending).some(kind => this.expected?.[kind]!==inventory.versionOf(this.data[kind]));
			},
			canApply() {
				if (!this.pending || this.busy || this.previewConflict) return false;
				return this.mode!=='same' || this.kind==='backup' ||
					(this.confirmComplete && !!this.data[this.kind] && !this.preview.some(row=>row.diff?.uncertain));
			},
		},
		watch:{
			rows() { if (this.page>=this.pages) this.page=this.pages-1; },
		},
		methods:{
			errorText(error) {
				const message=error?.message || String(error);
				if (message==='Inventory changed since preview') return this.$t('p23_inventory_conflict');
				if (message==='Inventory identity uncertain') return this.$t('p23_inventory_uncertain');
				const [,line,reason]=message.match(/^(?:(\d+): )?(.+)$/) || [];
				const key=errorKeys[reason] || ({SyntaxError:'syntax',QuotaExceededError:'quota',SecurityError:'security'})[error?.name] || 'storage';
				const text=this.$t('p21_inventory_error_'+key);
				return line ? this.$t('p21_inventory_error_line',[line,text]) : text;
			},

			tabName(tab) {
				return {
					overview:this.$t('p21_overview'),ships:this.$t('p21_roster'),
					items:this.$t('p21_equipment_stock'),transfer:this.$t('p21_import_export'),
				}[tab];
			},
			shipPreview(row,other) {
				if (!row) return '—';
				const values=[row.masterId+' / Lv'+row.level];
				for (const [field,key] of [['modernization','p23_modernization'],['slots','p23_field_slots'],
					['expansion','p23_field_inventoryExpansion'],['area','p21_sortie_tag'],['effects','p23_effects'],
					['experience','p23_experience'],['source','p23_source']]) {
					const value=row[field];
					if (JSON.stringify(value)===JSON.stringify(other?.[field]) || (!other&&value==null)) continue;
					const display=Array.isArray(value)?value.join('/')||'—':typeof value==='boolean'?
						this.$t(value?'p21_unlocked_2':'p21_locked'):value??'—';
					values.push(this.$t(key)+' '+display);
				}
				return values.join(' · ');
			},
			open() {
				this.$i18n.locale=COMMON.UI_MAIN.$i18n.locale;
				this.active=true;
			},
			close() { if (!this.busy) this.active=false; },
			changeTab(tab) {
				this.tab=tab;
				this.query='';this.sort='name';this.page=0;
			},
			setKind() { this.mode='new';this.resetPreview(); },
			resetPreview() { this.pending=null;this.confirmComplete=false;this.diffPage=0;this.error='';this.notice=''; },
			async readFile(event) {
				const file=event.target.files[0];
				if (!file) return;
				this.setKind();
				try { this.text=await SORTIE_RELEASE.checkFile(file).text(); this.prepare(); }
				catch { this.error=this.$t('p21_unable_to_read_the_file'); }
				event.target.value='';
			},
			prepare() {
				this.resetPreview();
				try {
					this.expected=inventory.versions();
					this.pending=this.kind==='backup'?inventory.parseBackup(this.text):{[this.kind]:inventory.parse(this.text,this.kind)};
				} catch(err) {
					this.error=this.$t('p21_invalid_inventory_data')+' — '+this.errorText(err);
				}
			},
			async applyPending() {
				if (!this.canApply) return;
				await this.update(this.pending,{expected:this.expected,same:this.kind!=='backup'&&this.mode==='same'});
			},
			async update(changes,options) {
				this.busy=true;this.error='';this.notice='';
				try {
					await inventory.replace(changes,options);
					this.text='';this.setKind();
					this.notice=this.$t('p21_inventory_updated');
				} catch(err) {
					if (err.message==='Inventory changed since preview') {
						this.pending=null;
						await inventory.refresh().catch(()=>{});
					}
					this.error=this.$t('p21_could_not_save_inventory')+' — '+this.errorText(err);
				} finally { this.busy=false; }
			},
			remove(kind) {
				if (this.busy || !window.confirm(this.$t('p21_delete_the_selected_inventory_records_from_this_browser'))) return;
				this.update(kind==='all'?{ships:null,items:null}:{[kind]:null},{expected:inventory.versions()});
			},
			exportBackup() {
				const file = new Blob([JSON.stringify(inventory.backup(),null,2)],{type:'application/json'});
				const url=URL.createObjectURL(file);
				const anchor=document.createElement('a');
				anchor.href=url;
				anchor.download='sortie-inventory.json';
				anchor.click();
				setTimeout(()=>URL.revokeObjectURL(url),1000);
			},
		},
	}).component('vmodal',COMMON.CMP_MODAL).use(COMMON.i18n).mount('#divInventoryManager');
	COMMON.INVENTORY_MANAGER=board;
});
