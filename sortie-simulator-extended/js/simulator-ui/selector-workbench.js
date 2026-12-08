COMMON.promiseI18n.then(() => {
	'use strict';
	const stock = COMMON.INVENTORY;
	const taxonomy = COMMON.PICKER_CATEGORIES;
	const pickerPreferenceKey='sim21_pickerPreferences';
	const pickerPreferences={categories:{},orders:{}};
	try {
		const stored=JSON.parse(SORTIE_RELEASE.storage.getItem(pickerPreferenceKey) || 'null');
		if (stored?.categories && stored?.orders) Object.assign(pickerPreferences,stored);
	} catch { /* Preferences remain optional when storage is unavailable. */ }
	const statLabels = {
		level:'p21_stat_level', luckMod:'p21_stat_luckmod', luk:'p21_stat_luk', hp:'p21_stat_hp',
		fp:'p21_stat_fp', tp:'p21_stat_tp', aa:'p21_stat_aa', ar:'p21_stat_ar',
		ev:'p21_stat_ev', asw:'p21_stat_asw', los:'p21_stat_los', night:'p21_stat_night',
		range:'p21_stat_range', speed:'p21_stat_speed', aircraft:'p21_stat_aircraft', slots:'p21_stat_slots',
		fuel:'p21_stat_fuel', ammo:'p21_stat_ammo', cost:'p21_stat_cost', dex:'p21_stat_dex',
		bomb:'p21_stat_bomb', acc:'p21_stat_acc', remodel:'p21_stat_remodel', remaining:'p21_stat_remaining',
		itemId:'p21_stat_itemid', distance:'p21_stat_distance', baseCost:'p21_stat_basecost',
		resistShip:'p21_stat_resistship', resistFleet:'p21_stat_resistfleet',
		transport:'p21_stat_transport', sortieAP:'p21_stat_sortieap',
		defenseAP:'p21_stat_defenseap',
	};
	const shipSorts = ['level','fp','tp','night','aa','ar','ev','luk','asw','los','range','aircraft','fuel','ammo','cost','luckMod','hp','dex'];
	const normalize = value => String(value ?? '').normalize('NFKC').toLocaleLowerCase();
	const identityOrder = new Intl.Collator(undefined,{numeric:true});
	const shipMaster = new Map();
	const itemMaster = new Map();
	const equipmentKeys = {
		fp:'FP',tp:'TP',bomb:'DIVEBOMB',aa:'AA',ar:'AR',asw:'ASW',ev:'EV',los:'LOS',acc:'ACC',range:'RNG',
		resistShip:'aaResistShip',resistFleet:'aaResistFleet',
	};
	const recentKeys = { ships:'sim2_recentShips',items:'sim2_recentEquip' };
	const recentLimit=20;
	function recentKey(kind,row) {
		if (kind==='items') return 'e:'+row.id+':'+(row.owned?.remodel ?? 0);
		return row.owned ? 's:'+JSON.stringify([row.owned.dataset,row.owned.row.identity,row.id]) : 'm:'+row.id;
	}
	function readRecent(kind) {
		try {
			const saved=JSON.parse(SORTIE_RELEASE.storage.getItem(recentKeys[kind]) || '[]');
			if (!Array.isArray(saved)) return [];
			return [...new Set(saved.flatMap(value=>{
				if (Number.isSafeInteger(value) && value>0) return [recentKey(kind,{id:value})];
				if (typeof value!=='string') return [];
				if (kind==='items' ? /^e:[1-9]\d*:(?:[0-9]|10)$/.test(value) : /^m:[1-9]\d*$|^s:\[/.test(value)) return [value];
				return [];
			}))].slice(0,recentLimit);
		} catch { return []; }
	}
	const aptitudeTypes=[LANDINGCRAFT,LANDINGTANK,MIDGETSUB,FIGHTER,SEAPLANEBOMBER].map(String);
	let submitCallback;
	let closeCallback;
	let resize;
	let hoverTimer;
	let detailAnchor;
	const touchRows=matchMedia('(pointer: coarse), (max-width: 660px)');

	function nakedOasw(id,level,asw) {
		const master=SHIPDATA[id], ShipType=window[master?.type];
		if (!Number.isFinite(asw) || !Number.isFinite(master?.ASWbase) || master.unknownstats?.ASW || !ShipType?.prototype?.canOASW) return null;
		// With empty equipment, the engine's positive branches require Ship.alwaysOASW.
		if (master.ASWbase<50) return false;
		const ship=new ShipType(id,master.name,0,level,master.HP,master.FP,master.TP,master.AA,master.AR,master.EV,asw,master.LOS,master.LUK,master.RNG,master.SLOTS.slice());
		return !!ship.canOASW();
	}

	function shipIndex(locale) {
		if (!shipMaster.has(locale)) {
			shipMaster.set(locale,Object.entries(SHIPDATA).filter(([id,m])=>+id>0 && m.name && m.SLOTS).map(([id,m])=>{
				const name = locale === 'ja' ? m.nameJP || m.name : m.name;
				const slots = m.SLOTS;
				const number = (...values) => values.find(value=>Number.isFinite(value)) ?? null;
				const stats = {
					level:null, luckMod:null, luk:number(m.LUK), hp:number(m.HP), fp:number(m.FP), tp:number(m.TP),
					aa:number(m.AA), ar:number(m.AR), ev:number(m.EV), asw:number(m.ASW), los:number(m.LOS),
					night:Number.isFinite(m.FP)&&Number.isFinite(m.TP)?m.FP+m.TP:null,
					range:number(m.RNG), speed:number(m.SPD), aircraft:slots.reduce((a,b)=>a+b,0), slots:slots.length,
					fuel:number(m.fuel), ammo:number(m.ammo), cost:Number.isFinite(m.fuel)&&Number.isFinite(m.ammo)?m.fuel+m.ammo:null,
					dex:number(m.nid),
				};
				return {
					id:+id,key:'ship-'+id,category:taxonomy.ships[m.type] ? m.type : 'unknown',name,
					side:taxonomy.shipSide(id),terms:normalize([m.name,m.nameJP,m.yomi,m.nid,id].filter(Boolean).join(' ')),
					nakedOasw:taxonomy.shipSide(id)==='ally' ? nakedOasw(+id,99,m.ASW) : null,
					image:'assets/icons/'+m.image,
					stage:m.next ? (m.prev?'intermediate':'initial') : 'final',
					stats,readable:m.yomi || m.name,
				};
			}));
		}
		return shipMaster.get(locale);
	}

	function ownedShips(base,inventory,usage) {
		const index = new Map(base.map(row=>[row.id,row]));
		return inventory.rows.flatMap(row=>{
			const template = index.get(row.masterId);
			if (!template) return [];
			const {stats,hp} = stock.shipStats(row);
			const merged = {
				...template.stats,...stats,hp:hp ?? template.stats.hp, level:row.level, luckMod:row.modernization?.[4] ?? null,
			};
			if (row.slots) merged.aircraft = row.slots.reduce((a,b)=>a+b,0);
			if (Number.isFinite(merged.fp) && Number.isFinite(merged.tp)) merged.night=merged.fp+merged.tp;
			const used = usage.ships.get(row.identity) || [];
			return [{
				...template,stats:merged,key:row.identity,owned:{row,dataset:inventory.id},used,
				nakedOasw:template.nakedOasw===true ? nakedOasw(row.masterId,row.level,merged.asw) : template.nakedOasw,
				unavailable:used.length>0 || usage.occurrences>1,
			}];
		});
	}

	function equipIndex(locale) {
		if (!itemMaster.has(locale)) {
			itemMaster.set(locale,Object.entries(EQDATA).flatMap(([id,m])=>{
				const type=EQTDATA[m.type];
				if (+id<=0 || !m.name || !type) return [];
				const name=locale==='ja'?m.nameJP || m.name:m.name;
				const category=taxonomy.equipmentType(m);
				const stats=Object.fromEntries(Object.entries(equipmentKeys).map(([key,field])=>
					[key,Number.isFinite(m[field]) ? m[field] : null]));
				const base=LBASDATA[id];
				Object.assign(stats,{
					itemId:+id,distance:base?.distance ?? null,baseCost:base?.cost ?? null,
					transport:Fleet.prototype.getTransport.call({ships:[{HP:1,equips:[m]}]}),
				});
				return [{
					id:+id,key:'item-'+id,category,group:taxonomy.types[category][0],name,stats,isPlane:!!type.isPlane,
					terms:normalize([m.name,m.nameJP,id].filter(Boolean).join(' ')),
					image:'assets/items/'+(m.image || type.image)+'.png',
					side:COMMON.isEquipIdAbyssal(id)?'enemy':'ally',
					nightAircraft:[B_NIGHTFIGHTER,B_NIGHTBOMBER,B_NIGHTBOMBER2,B_NIGHTBOMBER_DB].includes(m.btype),
				}];
			}));
		}
		return itemMaster.get(locale);
	}

	function ownedItems(base,inventory,usage) {
		const index=new Map(base.map(row=>[row.id,row]));
		return inventory.rows.flatMap(stockRow=>{
			const template=index.get(stockRow.masterId);
			if (!template) return [];
			return stockRow.counts.flatMap((total,remodel)=>{
				if (!total) return [];
				const used=usage.equips.get(stock.itemKey(template.id,remodel)) || [];
				const rem=stock.remaining(usage,template.id,remodel,stockRow);
				const projected=rem-Math.max(1,usage.occurrences);
				return [{
					...template,key:template.key+'-'+remodel,owned:{remodel,total},used,
					stats:{...template.stats,remodel,remaining:rem},unavailable:rem<=0 || (usage.occurrences>0 && projected<0),projected,
				}];
			});
		});
	}

	function compare(a,b,sort,direction) {
		let rank = 0;
		if (sort === 'name') rank = direction*a.name.localeCompare(b.name);
		else if (sort === 'reading') rank = direction*a.readable.localeCompare(b.readable);
		else if (sort) {
			const lhs = a.stats[sort],rhs = b.stats[sort];
			if (lhs == null || rhs == null) rank = (lhs == null) - (rhs == null);
			else rank = (lhs-rhs)*direction;
		}
		return rank || a.id-b.id || identityOrder.compare(a.key,b.key);
	}

	function searchMatch(row,query) {
		if (!query) return true;
		if (query.startsWith('=')) return row.id === +query.slice(1);
		if (query.startsWith('#')) return row.owned?.row?.instanceId === +query.slice(1);
		return row.terms.includes(query);
	}

	const app = Vue.createApp({
		data:()=>({
			active:false,kind:'ships',context:null, side:'ally',group:'all',query:'',category:'',sort:'',direction:-1,
			details:false,filter:{},grid:false,scrollTop:0,viewportHeight:400,columns:1,
			selected:0,hovered:null,recent:[],ignoreImprovement:false,historyError:'',
			expandedDetailKey:null, roomyRows:false,
		}),
		computed:{
			settings() { return stock.state.data.settings; },
			dataset() { return stock.state.data[this.kind]; },
			unknownStock() { return this.dataset ? stock.inspect(this.kind,this.dataset).unknown.length : 0; },
			stockAllowed() { return this.side==='ally' && this.context?.stockAllowed!==false; },
			owned() { return this.stockAllowed && !!this.dataset && this.settings[this.kind+'Enabled']; },
			isShips() { return this.kind === 'ships'; },
			groupKeys() { return ['all',...Object.keys(taxonomy.groups)]; },
			aptitudeTypes() { return aptitudeTypes; },
			usage() { return stock.countUsage(COMMON.UI_MAIN,this.context); },
			sideMaster() {
				const master=this.isShips ? shipIndex(this.$i18n.locale) : equipIndex(this.$i18n.locale);
				return master.filter(row=>row.side===this.side);
			},
			allRows() {
				if (!this.owned) return this.sideMaster;
				return this.isShips ? ownedShips(this.sideMaster,this.dataset,this.usage) : ownedItems(this.sideMaster,this.dataset,this.usage);
			},
			categories() {
				if (!this.isShips && this.group==='all') return [];
				const available=new Set(this.sideMaster.filter(row=>this.isShips || row.group===this.group).map(row=>row.category));
				return (this.isShips ? [...Object.keys(taxonomy.ships),'unknown'] : Object.keys(taxonomy.types)).filter(key=>available.has(key));
			},
			categoryRows() {
				return this.allRows.filter(row=>(this.isShips || this.group==='all' || row.group===this.group) &&
					(!this.category || row.category===this.category));
			},
			sortKeys() {
				if (this.isShips) return shipSorts;
				const rows=this.sideMaster.filter(row=>(this.group==='all' || row.group===this.group) && (!this.category || row.category===this.category));
				return [...Object.keys(equipmentKeys),'itemId','distance','baseCost','transport'].filter(key=>rows.some(row=>row.stats[key]!=null))
					.concat(this.owned?['remodel','remaining']:[]);
			},
			filterKeys() {
				return this.isShips ? ['level','luk','hp','fp','tp','asw','night','speed','range','slots'] :
					[...Object.keys(equipmentKeys),'itemId','distance','baseCost','transport',...(this.owned?['remodel','remaining']:[])];
			},
			equipmentColumns() {
				return ['aa','fp','tp','bomb','asw','acc','los','distance'].filter(key=>this.categoryRows.some(row=>row.stats[key]!=null)).slice(0,5);
			},
			filterCount() {
				const active=value=>value!=='' && value!=null && value!==false;
				const toggles=Object.entries(this.filter).filter(([key,value])=>
					!['direction','stat','threshold'].includes(key) && active(value)).length;
				return toggles+Number(!!this.filter.stat && active(this.filter.threshold));
			},
			rows() {
				const query = normalize(this.query.trim());
				const { filter,sort,direction } = this;
				return this.categoryRows.filter(row=>{
					if (!searchMatch(row,query)) return false;
					if (this.owned && (this.isShips ? this.settings.hideUsedShips && row.unavailable :
						this.settings.hideUsedItems && row.stats.remaining<=0)) return false;
					if (!this.isShips) {
						if (filter.plane && !row.isPlane) return false;
						if (filter.nightAircraft && !row.nightAircraft) return false;
						if (filter.resistance && row.stats.resistShip == null && row.stats.resistFleet == null) return false;
						if (this.owned && filter.remodel != null && filter.remodel!=='' && row.owned.remodel!==+filter.remodel) return false;
						if (filter.stat && filter.threshold != null && filter.threshold !== '') {
							const n=row.stats[filter.stat];
							if (n==null || (filter.direction==='max'?n>+filter.threshold:n<+filter.threshold)) return false;
						}
						return true;
					}
					if (filter.stage && filter.stage !== row.stage) return false;
					if (filter.hpMultiple && !(Number.isInteger(row.stats.hp) && row.stats.hp>0 && row.stats.hp%4===0)) return false;
					if (this.side==='ally' && filter.nakedOasw && row.nakedOasw!==true) return false;
					if (filter.aptitude) {
						const type=EQTDATA[filter.aptitude];
						if (!(type?.canequip?.includes(SHIPDATA[row.id].type) || type?.canequipS?.includes(row.id))) return false;
					}
					const owned = row.owned?.row;
					if (this.owned && ((filter.expansion && owned.expansion !== (filter.expansion==='yes')) ||
						(filter.area !== '' && filter.area != null && owned.area !== +filter.area) ||
						(filter.married && !(owned.level>99)))) return false;
					return this.filterKeys.every(key=>['min','max'].every(dir=>{
						const value=filter[key+dir];
						if (value == null || value === '') return true;
						const stat=row.stats[key];
						return stat != null && (dir==='min' ? stat>=+value : stat<=+value);
					}));
				}).sort((a,b)=>compare(a,b,sort,direction));
			},
			rowHeight() { return this.grid ? (this.roomyRows?84:80) : (this.roomyRows?48:38); },
			effectiveColumns() { return this.grid ? this.columns : 1; },
			sliceStart() { return Math.max(0,Math.floor(this.scrollTop/this.rowHeight)-3)*this.effectiveColumns; },
			sliceEnd() { return Math.min(this.rows.length,this.sliceStart+(Math.ceil(this.viewportHeight/this.rowHeight)+7)*this.effectiveColumns); },
			topGap() { return this.sliceStart/this.effectiveColumns*this.rowHeight; },
			bottomGap() { return Math.ceil((this.rows.length-this.sliceEnd)/this.effectiveColumns)*this.rowHeight; },
			visibleRows() { return this.rows.slice(this.sliceStart,this.sliceEnd); },
			focused() { return this.rows[this.selected]; },
			detail() { return this.expandedDetailKey ? this.rows.find(row=>row.key===this.expandedDetailKey) : this.hovered || this.focused; },
			equipmentComparison() {
				if (this.isShips || !this.detail || !COMMON.APP_PREFS.values.compareEquipment) return null;
				const current=this.context?.currentEquipment;
				const master=EQDATA[current?.mstId];
				const next=this.detail;
				const candidateRank=next.isPlane && next.side==='ally' && this.context?.side!=='enemy' ?
					COMMON.APP_PREFS.rank(EQDATA[next.id].type) : null;
				return {
					name:master?.name ? (this.$i18n.locale==='ja' ? master.nameJP||master.name : master.name) : null,
					before:master?.name?[current.level ?? 0,current.rank ?? '—']:null,
					after:[next.owned?.remodel ?? 0,candidateRank ?? '—'],
					rows:Object.entries(equipmentKeys).flatMap(([key,field])=>{
						const old=master?.[field], value=next.stats[key];
						return old==null&&value==null?[]:[{key,old,value,delta:Number.isFinite(old)&&Number.isFinite(value)?value-old:null}];
					}),
				};
			},
			detailAir() {
				if (this.isShips || !this.detail?.isPlane) return null;
				const row=this.detail;
				if (!EQTDATA[EQDATA[row.id].type].canequip?.includes('LandBase')) return null;
				const slots=COMMON.getLBASSlotDefault(EQDATA[row.id].type);
				if (!slots) return null;
				const rank=COMMON.APP_PREFS.rank(EQDATA[row.id].type);
				const equip=new Equip(row.id,this.ignoreImprovement ? 0 : row.owned?.remodel || 0,rank,true);
				const base={equips:[equip],planecount:[slots]};
				return {slots,sortieAP:LandBase.prototype.airPower.call(base),defenseAP:LandBase.prototype.airPowerDefend.call(base)};
			},
			recentRows() {
				if (!this.active || this.query || !this.recent.length) return [];
				const wanted=new Set(this.recent);
				const matches=new Map();
				for (const row of this.rows) {
					const key=recentKey(this.kind,row);
					if (wanted.delete(key)) matches.set(key,row);
					if (!wanted.size) break;
				}
				return this.recent.map(key=>matches.get(key)).filter(Boolean);
			},
		},
		watch:{
			rows() {
				this.cancelHover();
				if (this.expandedDetailKey && !this.rows.some(row=>row.key===this.expandedDetailKey)) this.hideDetail();
				this.selected=0;
				if (this.$refs.list) this.$refs.list.scrollTop=0;
				this.scrollTop=0;
			},
		},
		methods:{
			cancelHover(clear=true) {
				clearTimeout(hoverTimer);
				if (clear) this.hovered=null;
			},
			hoverCandidate(row,event) {
				this.cancelHover(false);
				const prefs=COMMON.APP_PREFS.values;
				if ((this.isShips?!prefs.shipHover:!prefs.itemHover)||event.pointerType==='touch') return;
				const show=()=>{ if(this.active && this.rows.includes(row)) this.hovered=row; };
				if (prefs.hoverDelay) hoverTimer=setTimeout(show,prefs.hoverDelay);
				else show();
			},

			statName(key) { return statLabels[key] ? this.$t(statLabels[key]) : key; },
			categoryName(key) {
				const label=this.isShips ? taxonomy.ships[key] : taxonomy.types[key]?.[1];
				return this.$t(label || (this.isShips?'p22_other_ship_type':taxonomy.types.unknown[1]));
			},
			groupName(key) { return key==='all' ? this.$t('p21_all') : this.$t(taxonomy.groups[key]); },
			roleName(role) { return COMMON.UI_MAIN.deploymentRoleName(role); },
			onCategoryKey(event) {
				if (COMMON.isComposingKey(event) || !['ArrowLeft','ArrowRight','Home','End','Enter',' '].includes(event.key)) return;
				const buttons=[...event.currentTarget.querySelectorAll('button')];
				const index=buttons.indexOf(event.target);
				if (index<0) return;
				event.preventDefault();
				if (event.key==='Enter' || event.key===' ') {
					if (!event.repeat) buttons[index].click();
					return;
				}
				const next=event.key==='Home' ? 0 : event.key==='End' ? buttons.length-1 :
					(index + (event.key==='ArrowLeft' ? -1 : 1) + buttons.length)%buttons.length;
				buttons[next].focus();
			},
			choiceKey() { return this.kind+':'+this.side; },
			orderKey() { return this.choiceKey()+':'+this.group+':'+this.category; },
			prefs(changes) { return stock.preferences(changes).catch(()=>{}); },
			open(kind,submit,close,keyInit,context) {
				submitCallback=submit; closeCallback=close;
				this.kind=kind; this.context=context || {};
				this.side=context?.side==='enemy' ? 'enemy' : 'ally';
				this.$i18n.locale=COMMON.UI_MAIN.$i18n.locale;
				this.query=keyInit || '';
				this.restoreCategory();
				this.grid=pickerPreferences.modes?.[kind] ?? (kind==='ships');
				this.filter={}; this.details=false; this.selected=0; this.hovered=null; this.ignoreImprovement=false; this.expandedDetailKey=null;
				this.roomyRows=touchRows.matches;
				this.recent=readRecent(kind);
				this.historyError='';
				this.active=true;
				touchRows.addEventListener('change',this.resizeList);
				this.$nextTick(()=>{
					if (!this.active || !this.$refs.list) return;
					if (!matchMedia('(pointer: coarse)').matches) requestAnimationFrame(()=>{ if (this.active) this.$refs.query.focus({preventScroll:true}); });
					this.resizeList();
					resize?.disconnect();
					resize=new ResizeObserver(this.resizeList);
					resize.observe(this.$refs.list);
				});
			},
			close(onSubmit) {
				if (!this.active) return;
				const onClose=closeCallback;
				this.active=false;
				this.cancelHover();
				this.expandedDetailKey=null;
				detailAnchor=null;
				submitCallback=null; closeCallback=null;
				resize?.disconnect();
				touchRows.removeEventListener('change',this.resizeList);
				try { if (typeof onSubmit==='function') onSubmit(); }
				finally { onClose?.(); }
			},
			showDetail(row,event) {
				const index=this.rows.indexOf(row);
				if (index<0) return;
				detailAnchor=event?.currentTarget;
				this.selected=index;
				this.cancelHover();
				this.expandedDetailKey=row.key;
				this.$nextTick(()=>this.$refs.detailHeading?.focus({preventScroll:true}));
			},
			hideDetail() {
				this.expandedDetailKey=null;
				const target=detailAnchor;
				detailAnchor=null;
				this.$nextTick(()=>{
					if (!this.active) return;
					(target?.isConnected && target.getClientRects().length ? target : this.$refs.query)?.focus({preventScroll:true});
				});
			},
			escapeDetail(event) {
				if (!this.expandedDetailKey || COMMON.isComposingKey(event)) return;
				event.preventDefault();
				event.stopPropagation();
				this.hideDetail();
			},
			choose(row) {
				if (!this.active || !row) return;
				if (row.id && !this.rows.includes(row)) return;
				const submit=submitCallback;
				const customRank=row.isPlane && row.side==='ally' && this.context?.side!=='enemy';
				const selection=this.isShips ? row.owned : row.owned||customRank ?
					{...row.owned,rank:customRank?COMMON.APP_PREFS.rank(EQDATA[row.id].type):undefined} : undefined;
				const kind=this.kind;
				this.close(()=>{
					if (!submit || submit(row.id,selection)===false || !row.id) return;
					const key=recentKey(kind,row);
					const next=[key,...readRecent(kind).filter(value=>value!==key)].slice(0,recentLimit);
					try { SORTIE_RELEASE.storage.setItem(recentKeys[kind],JSON.stringify(next)); } catch { /* Optional history. */ }
				});
			},
			clearHistory(kind) {
				if (!window.confirm(this.$t(kind==='ships'?'p22_clear_ships_confirm':'p22_clear_items_confirm'))) return false;
				try { SORTIE_RELEASE.storage.removeItem(recentKeys[kind]); }
				catch {
					this.historyError=this.$t('p22_history_failed');
					COMMON.UI_FILES?.showToast(this.historyError,'error');
					return false;
				}
				if (kind===this.kind) this.recent=[];
				this.historyError='';
				COMMON.UI_FILES?.showToast(this.$t('p22_history_cleared'),'success');
				return true;
			},
			resizeList() {
				const list=this.$refs.list;
				if (!list?.clientWidth) return;
				this.viewportHeight=list.clientHeight;
				const roomy=touchRows.matches;
				const next=Math.max(1,Math.floor(list.clientWidth/(roomy?186:180)));
				const prevHeight=this.rowHeight, prevColumns=this.effectiveColumns, scroll=list.scrollTop;
				this.columns=next; this.roomyRows=roomy;
				if (prevHeight!==this.rowHeight || prevColumns!==this.effectiveColumns) {
					const row=Math.floor(scroll/prevHeight)*prevColumns;
					const top=Math.floor(row/this.effectiveColumns)*this.rowHeight;
					this.$nextTick(()=>{
						if (this.active && this.$refs.list===list) { list.scrollTop=top;this.scrollTop=list.scrollTop; }
					});
				}
			},
			onSearchKey(e) {
				if (COMMON.isComposingKey(e)) return;
				if (e.key==='F2') { e.preventDefault();this.showDetail(this.focused,e);return; }
				if (e.key==='Enter') { e.preventDefault(); this.choose(this.focused); return; }
				if (e.key==='Delete' && !this.query) { e.preventDefault(); this.choose({id:0}); return; }
				if (!['ArrowDown','ArrowUp','ArrowLeft','ArrowRight'].includes(e.key) || !this.rows.length) return;
				if (!this.grid && ['ArrowLeft','ArrowRight'].includes(e.key)) return;
				e.preventDefault();
				const delta={ArrowDown:this.effectiveColumns,ArrowUp:-this.effectiveColumns,ArrowRight:1,ArrowLeft:-1}[e.key];
				this.selected=Math.max(0,Math.min(this.rows.length-1,this.selected+delta));
				this.cancelHover();
				const top=Math.floor(this.selected/this.effectiveColumns)*this.rowHeight;
				const list=this.$refs.list;
				if (top<list.scrollTop) list.scrollTop=top;
				else if (top+this.rowHeight>list.scrollTop+list.clientHeight) list.scrollTop=top+this.rowHeight-list.clientHeight;
			},
			restoreCategory() {
				const remembered=pickerPreferences.categories[this.choiceKey()] || {};
				const legacy=this.side==='ally' ? (this.isShips ? this.settings.shipType : this.settings.itemType) : '';
				this.group=this.isShips ? 'all' : this.groupKeys.includes(remembered.group) ? remembered.group :
					taxonomy.types[legacy]?.[0] || 'all';
				const candidate=remembered[this.group] ?? legacy;
				this.category=this.categories.includes(candidate) ? candidate : '';
				this.loadOrder();
			},
			loadOrder() {
				const legacy=this.side==='ally' ? this.isShips ?
					{sort:this.settings.shipSort,direction:this.settings.shipDirection} : this.settings.itemSorts[this.category] : null;
				const order=pickerPreferences.orders[this.orderKey()] || legacy || {};
				this.sort=['name',...(this.isShips ? ['reading'] : []),...this.sortKeys].includes(order.sort) ? order.sort : '';
				this.direction=order.direction || -1;
			},
			setSide(side) {
				if (this.side===side || (!['ally','enemy'].includes(side) && !(side==='other'&&this.isShips))) return;
				this.side=side;
				if (!this.owned) this.clearStockFilters();
				this.restoreCategory();
			},
			clearStockFilters() {
				for (const key of ['remodel','expansion','area','married','levelmin','levelmax','luckModmin','luckModmax']) delete this.filter[key];
				if (['remodel','remaining'].includes(this.filter.stat)) {
					delete this.filter.stat;
					delete this.filter.threshold;
				}
			},
			setGroup(group) {
				this.group=group;
				const category=pickerPreferences.categories[this.choiceKey()]?.[group];
				this.setCategory(this.categories.includes(category) ? category : '');
			},
			setCategory(category) {
				this.category=category;
				const key=this.choiceKey();
				pickerPreferences.categories[key]={...pickerPreferences.categories[key],group:this.group,[this.group]:category};
				this.savePickerPreferences();
				this.loadOrder();
				this.$nextTick(()=>{
					if (this.active) for (const button of this.$el.querySelectorAll('.picker-tabs button[aria-pressed=true]')) {
						button.scrollIntoView({block:'nearest',inline:'nearest'});
					}
				});
			},
			setSort() {
				pickerPreferences.orders[this.orderKey()]={sort:this.sort,direction:this.direction};
				this.savePickerPreferences();
			},
			savePickerPreferences() {
				try { SORTIE_RELEASE.storage.setItem(pickerPreferenceKey,JSON.stringify(pickerPreferences)); } catch { /* Optional preference. */ }
			},
			clearPickerPreferences() {
				pickerPreferences.categories={}; pickerPreferences.orders={};
				this.savePickerPreferences();
			},
			sortColumn(key) {
				if (this.sort!==key) { this.sort=key; this.direction=-1; }
				else if (this.direction<0) this.direction=1;
				else { this.sort=''; this.direction=-1; }
				this.setSort();
			},
			changeDirection() { this.direction=-this.direction; this.setSort(); },
			setGrid() {
				this.grid=!this.grid;
				pickerPreferences.modes={...pickerPreferences.modes,[this.kind]:this.grid};
				this.savePickerPreferences();
			},
			reset() {
				this.query=''; this.filter={};
				this.setGroup('all');
				this.setCategory('');
				this.sort=''; this.direction=-1;
				this.setSort();
			},
			toggleOwned(e) {
				if (!e.target.checked) this.clearStockFilters();
				this.prefs({[this.kind+'Enabled']:e.target.checked});
			},
			usedText(row) {
				if (this.isShips) {
					if (row.unavailable && !row.used?.length) return this.$t('p21_used_by_multiple_roles');
					return row.used?.length ? this.$t('p21_used')+' '+row.used.length : '';
				}
				const left=row.stats.remaining;
				return left<0 ? this.$t('p21_over_by')+' '+(-left) : this.$t('p21_remaining_2')+' '+left;
			},
		},
	}).component('vmodal',COMMON.CMP_MODAL).use(COMMON.i18n).mount('#divPhase2Selector');
	COMMON.WORKBENCH=app;
});
