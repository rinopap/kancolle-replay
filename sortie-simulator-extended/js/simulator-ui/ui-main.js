COMMON.promiseI18n.then(() => {

var html2canvasPromise = null;
COMMON.loadSimulatorImageRenderer = function() {
	if (typeof window.html2canvas === 'function') return Promise.resolve(window.html2canvas);
	if (!html2canvasPromise) {
		html2canvasPromise = new Promise((resolve, reject) => {
			let script = document.createElement('script');
			script.src = 'js/lib/html2canvas-1.4.1.min.js';
			script.onload = () => {
				if (typeof window.html2canvas === 'function') resolve(window.html2canvas);
				else reject(new Error('html2canvas did not load'));
			};
			script.onerror = () => reject(new Error('Failed to load html2canvas'));
			document.head.appendChild(script);
		}).catch(error => {
			html2canvasPromise = null;
			throw error;
		});
	}
	return html2canvasPromise;
};

var CONST = window.COMMON.getConst({
	numBattlesMax: 9,
	numCompMax: 12,
	
	numSimDefault: 10000,
	numSimMax: 10000000,
	watchCountMax: 500,
	
	urlDeckbuilder: 'http://www.kancolle-calc.net/deckbuilder.html?predeck=',
	urlLBASSim: 'https://noro6.github.io/kc-web?predeck=',
	// urlJervis: 'https://jervis.vercel.app/?predeck=',
	urlJervis: 'https://fleethub.madonoharu.workers.dev/?predeck=',
	urlCompassSim: 'https://x-20a.github.io/compass/?predeck=',
	urlKCNavEnemyComps: 'https://tsunkit.net/api/routing/maps/{maps}/edges/{edges}/enemycomps',
	urlKCNavFriendFleets: 'https://tsunkit.net/api/routing/maps/{maps}/edges/{edges}/friendfleets',
	urlKCNavAbnormalDamage: 'https://tsunkit.net/api/routing/abnormaldamage',
	urlDewyAbnormalDamage: 'https://raw.githubusercontent.com/sorewachigauyo/kc-event-bonus/master',
	kcnavEventFirst: 42,
	// kcnavDaysMax: 30,
	kcnavDateStart: '2019-03-22',
});

var MECHANICS_LIST = [
	{ key: 'artillerySpotting', name: 'Artillery Spotting' },
	{ key: 'AACI', name: 'Anti-Air Cut-In' },
	{ key: 'fitGun', name: 'Fit Gun' },
	{ key: 'OASW', name: 'Opening ASW' },
	{ key: 'CVCI', name: 'Carrier Cut-In' },
	{ key: 'destroyerNBCI', name: 'Destroyer NB Cut-In' },
	{ key: 'LBASBuff', name: 'LBAS/Support Revamp (Fall 17)' },
	{ key: 'eqBonus', name: 'Equipment Bonus' },
	{ key: 'installRevamp', name: 'New Soft-Skin Installation Mods' },
	{ key: 'newSupply', name: 'New Fuel/Ammo Node Costs' },
	{ key: 'enable_echelon', name: 'New Echelon Mods' },
	{ key: 'aaResist', name: 'Anti-Air Resist' },
	{ key: 'divebomberInstall', name: 'Divebomber Installation Targeting' },
	{ key: 'enable_DDCI', name: 'Destroyer NB Cut-In Buff (Double Hit)' },
	{ key: 'subFleetAttack', name: 'Submarine Fleet Attack' },
	{ key: 'kongouSpecialBuff', name: 'Kongou Special Buff' },
	{ key: 'coloradoSpecialFix', name: 'Colorado Special Fix' },
	{ key: 'eqBonusTorp', name: 'Torpedo Airstrike Use Equipment Bonus' },
	{ key: 'eqBonusASW', name: 'ASW Use Equipment Bonus' },
	{ key: 'ffReroll', name: 'Friend Fleet Flagship Reroll' },
	{ key: 'eqBonusAA', name: 'Anti-Air Use Equipment Bonus' },
	{ key: 'antiSubRaid', name: 'Anti-Sub Air Raid', hide: true },
	{ key: 'enable_ASWPlaneAir', name: 'Autogyro/Liaison Air Battle' },
	{ key: 'enable_AACIRework', name: 'AACI Rework (Sequential Roll + New Priority)' },
];




// "sim slots" (tabs A/B/C): each slot holds only the player side (fleets/support/friend/LBAS);
// enemy battles and settings are shared across slots so slots can be compared on equal terms
var SIM_SLOT_COUNT = 7;
var WORKSPACE = COMMON.FLEET_WORKSPACE;
const isDeckRecord=value=>value && typeof value==='object' && !Array.isArray(value);
function validDeckEquipment(items,slotPattern) {
	return isDeckRecord(items) && Object.entries(items).every(([slot,equip])=>slotPattern.test(slot) &&
		(equip==null || (isDeckRecord(equip) && Object.hasOwn(EQDATA,+equip.id))));
}
function validDeckShip(ship) {
	return isDeckRecord(ship) && Object.hasOwn(SHIPDATA,+ship.id) &&
		(ship.items==null || validDeckEquipment(ship.items,/^i[1-6x]$/));
}
var SIM_SLOT_PLAYER_KEYS = ['fleetWorkspace','fleetFMain','fleetFSupportN','fleetFSupportB','fleetsFFriend','useSupportN','useSupportB','useFF','landBases'];
// each slot can also hold its OWN enemy fleet (battles); by default slots B/C stay "synced"
// to slot A's enemy fleet (enemySync: true) for comparing friendly setups against the same
// enemy, but can be switched to an independent enemy fleet of their own (enemySync: false)
var SIM_SLOT_SAVE_KEYS = SIM_SLOT_PLAYER_KEYS.concat(['battles','startBranches','startRoute']);
var SIM_SLOT_STORAGE_KEY = 'sim2_slots';

var UNDO_MAX = 50;
var UNDO_DEBOUNCE_MS = 700;
// undo/redo is scoped to the player's own ships/equipment/fleets (same fields as the sim
// slots above) because CONVERT.loadSave only ever grows arrays, never shrinks them back
// down -- restoring a snapshot has to fully rebuild these fields first (see _resetPlayerSide),
// which isn't safe to do for battles/enemy comps without risking data loss, so those are
// intentionally left out of undo/redo for now
var UNDO_WATCH_KEYS = ['fleetWorkspace','fleetsFFriend','useFF','landBases'];

// percentile results per (frozen) samples array, so switching slots does not re-sort 100k+ values
var TIME_TAIL_CACHE = new WeakMap();
const outcomeCache=new WeakMap();
function outcomeStats(clock,n,won) {
	if(!Number.isSafeInteger(n) || n<=0 || !Number.isSafeInteger(won) || won<0 || won>n || clock?.count!==n || !clock.times) return null;
	if(outcomeCache.has(clock)) return outcomeCache.get(clock);
	const times=Object.keys(clock.times).map(Number).sort((a,b)=>a-b);
	if(times.some(t=>!Number.isSafeInteger(clock.times[t]) || clock.times[t]<=0))return null;
	let total=0;
	const counts=times.map(t=>total+=clock.times[t]);
	if(total!==won || times.some(t=>!Number.isFinite(t)||t<0)) return null;
	function lower(array,match) {
		let lo=0,hi=array.length;
		while(lo<hi){
			const mid=(lo+hi)>>>1;
			if(match(array[mid]))hi=mid;
			else lo=mid+1;
		}
		return lo;
	}
	const quantile=(p,size=n)=>times[lower(counts,c=>c>=Math.ceil(p*size/100))]??Infinity;
	const rate=t=>(counts[lower(times,x=>x>t)-1]||0)/n;
	const tail=Math.ceil(won/20);
	let sum=0,left=tail;
	for(let i=times.length-1;left>0;i--){
		const take=Math.min(left,clock.times[times[i]]);
		sum+=take*times[i];
		left-=take;
	}
	const mean=won?clock.sum/won:null;
	const pts=[[0,0]],stride=Math.max(1,Math.ceil(times.length/800));
	for(let i=0;i<times.length;i+=stride)pts.push([times[i],100*counts[i]/n]);
	if(won)pts.push([times.at(-1),100*won/n]);
	const stats={mean,std:won?Math.sqrt(Math.max(0,clock.squares/won-mean*mean)):null,
		min:clock.minTime,max:clock.maxTime,worst5:tail?sum/tail:null,
		spent:(clock.sum+clock.failed)/n,failed:n>won?clock.failed/(n-won):null,
		pts,quantile,rate};
	outcomeCache.set(clock,stats);
	return stats;
}
function commonRtaInput(key) {
	if(!key)return null;
	let input;
	try { input=JSON.parse(key); } catch { return null; }
	if(!Array.isArray(input?.nodes) || input.nodes.some(node=>!node))return null;
	const {fleetF,fleetSupportN,fleetSupportB,lbas,nodes,...common}=input;
	if(!common.rta || !nodes)return null;
	return JSON.stringify([common,nodes.map(({formationOverride,lbas,useNormalSupport,useSmoke,useBalloon,useAtoll,doNB,doNBCond,formationUseLAIfNoSpAttack,...node})=>node)]);
}
function dominates(a,b){
	return a.every((v,i)=>v>=b[i]) && a.some((v,i)=>v>b[i]);
}

var TIME_STAT_CACHE = new WeakMap();
var KM_COLORS = ['blue','red','green','amber','violet','teal','pink'].map(color=>'var(--ui-series-'+color+')');

var UI_MAIN = Vue.createApp({
	data: () => ({
		fleetWorkspace: WORKSPACE.create(),
		editingFleetId: '',
		showCombinedEditor: false,
		fleetMenu: false,
		removeFleet: null,
		inventoryUpdate: null,
		fleetDragId: '',
		deckText: '',
		deckPlan: null,
		deckOutput: null,
		deckError: '', deckBusy:false, deckDirect:false, deckGeneration:0, deckHistory:null,
		formationNames: {
			1:['Line ahead','単縦陣'],2:['Double line','複縦陣'],3:['Diamond','輪形陣'],
			4:['Echelon','梯形陣'],5:['Line abreast','単横陣'],6:['Vanguard','警戒陣'],
			11:['First battle formation','第一警戒航行序列'],12:['Second battle formation','第二警戒航行序列'],
			13:['Third battle formation','第三警戒航行序列'],14:['Fourth battle formation','第四警戒航行序列'],
		},
		showInventoryWarnings: false,
		deploymentErrors: [],
		resultInput: null,
		pendingResultInput: null,
		pendingEnemyInput: null,
		protectSavedState: false,
		fleetsFFriend: [],
		simSlots: Array.from({length:SIM_SLOT_COUNT},(_,ind) => ({ save: null, results: null, summary: null, undoStack: null, redoStack: null, enemySync: ind != 0 })),
		simSlotActive: 0,
		showChangeLog: false,
		undoStack: [],
		redoStack: [],
		memo: '',
	startBranches: [],
	startRoute: { nextOff: false, x: null, y: null },
	routeSelected: 0,
	routeEdgeSel: null,
	routeAdding: false,
	routeCursor: null,
	routeDragging: null,
	sectionsOpen: { memo: true, player: true, battles: true, route: true, settings: true, simulate: true, compare: true, results: true },
		_undoTimer: null,
		_undoApplying: false,
		landBases: FLEET_MODEL.getBlankLandBases(),
		lbExpanded: false,
		useFF: true,
		ffLuckSet: 50,
		
		battles: [],
		
		settings: {
			retreatOnTaiha: true,
			dameconNumTaiha: null,
			retreatOnChuuhaIfAll: 0,
			replaceImpossibleFormations: true,
			tpFormula: 'def',
			mechanics: [],
			shellDmgCap: SIMCONSTS.shellDmgCap,
			aswDmgCap: SIMCONSTS.aswDmgCap,
			torpedoDmgCap: SIMCONSTS.torpedoDmgCap,
			nightDmgCap: SIMCONSTS.nightDmgCap,
			airDmgCap: SIMCONSTS.airDmgCap,
			supportDmgCap: SIMCONSTS.supportDmgCap,
			airRaidCostW6: SIMCONSTS.airRaidCostW6,
			showAdvanced: false,
			vanguardEvShellDD: SIMCONSTS.vanguardEvShellDD.slice(),
			vanguardEvTorpDD: SIMCONSTS.vanguardEvTorpDD.slice(),
			vanguardEvShellOther: SIMCONSTS.vanguardEvShellOther.slice(),
			vanguardEvTorpOther: SIMCONSTS.vanguardEvTorpOther.slice(),
			vanguardEvShellDDMod: SIMCONSTS.vanguardEvShellDDMod.slice(),
			vanguardEvTorpDDMod: SIMCONSTS.vanguardEvTorpDDMod.slice(),
			vanguardEvShellOtherMod: SIMCONSTS.vanguardEvShellOtherMod.slice(),
			vanguardEvTorpOtherMod: SIMCONSTS.vanguardEvTorpOtherMod.slice(),
			vanguardUseType: SIMCONSTS.vanguardUseType,
			nelsonTouchRate: SIMCONSTS.nelsonTouchRate,
			nagatoSpecialRate: SIMCONSTS.nagatoSpecialRate,
			mutsuSpecialRate: SIMCONSTS.mutsuSpecialRate,
			coloradoSpecialRate: SIMCONSTS.coloradoSpecialRate,
			kongouSpecialRate: SIMCONSTS.kongouSpecialRate,
			yamatoSpecial3Rate: SIMCONSTS.yamatoSpecial3Rate,
			yamatoSpecial2Rate: SIMCONSTS.yamatoSpecial2Rate,
			subFleetAttackRate: SIMCONSTS.subFleetAttackRate,
			richelieuSpecialRate: SIMCONSTS.richelieuSpecialRate,
			qeSpecialRate: SIMCONSTS.qeSpecialRate,
			nelsonTouchUseFormula: true,
			nagatoSpecialUseFormula: true,
			mutsuSpecialUseFormula: true,
			kongouSpecialUseFormula: true,
			yamatoSpecial2UseFormula: true,
			nightZuiunCIRate: SIMCONSTS.nightZuiunCIRate,
			arcticCamoAr: SIMCONSTS.arcticCamoAr,
			arcticCamoEva: SIMCONSTS.arcticCamoEva,
			bucketPercent: BUCKETPERCENT*100,
			bucketTime: BUCKETTIME/3600,
			bucketTimeIgnore: 0,
			carryOverHP: CARRYOVERHP,
			carryOverMorale: CARRYOVERMORALE,
			enableSkipTorpBonus: SIMCONSTS.enableSkipTorpBonus,
			airstrikeDmgMF: SIMCONSTS.airstrikeDmgMF,
			airstrikeDmgMFRaid: SIMCONSTS.airstrikeDmgMFRaid,
			airstrikeDmgME: SIMCONSTS.airstrikeDmgME,
			airstrikeDmgEF: SIMCONSTS.airstrikeDmgEF,
			airstrikeDmgEFRaid: SIMCONSTS.airstrikeDmgEFRaid,
			airstrikeDmgEE: SIMCONSTS.airstrikeDmgEE,
			airstrikeAccMF: SIMCONSTS.airstrikeAccMF,
			airstrikeAccMFRaid: SIMCONSTS.airstrikeAccMFRaid,
			airstrikeAccME: SIMCONSTS.airstrikeAccME,
			airstrikeAccEF: SIMCONSTS.airstrikeAccEF,
			airstrikeAccEFRaid: SIMCONSTS.airstrikeAccEFRaid,
			airstrikeAccEE: SIMCONSTS.airstrikeAccEE,
			smokeChance: SIMCONSTS.smokeChance.slice(),
			smokeChanceUseFormula: SIMCONSTS.smokeChanceUseFormula,
			smokeModShellAccF: SIMCONSTS.smokeModShellAccF.slice(),
			smokeModShellAccFRadar: SIMCONSTS.smokeModShellAccFRadar.slice(),
			smokeModShellAccE: SIMCONSTS.smokeModShellAccE.slice(),
			smokeModShellAccERadar: SIMCONSTS.smokeModShellAccERadar.slice(),
			smokeModASWAccF: SIMCONSTS.smokeModASWAccF.slice(),
			smokeModASWAccE: SIMCONSTS.smokeModASWAccE.slice(),
			smokeModTorpAccF: SIMCONSTS.smokeModTorpAccF.slice(),
			smokeModTorpAccE: SIMCONSTS.smokeModTorpAccE.slice(),
			smokeModAirAccF: SIMCONSTS.smokeModAirAccF.slice(),
			smokeModAirAccE: SIMCONSTS.smokeModAirAccE.slice(),
			overrideSupportChanceDayN: SIMCONSTS.overrideSupportChanceDayN,
			overrideSupportChanceDayB: SIMCONSTS.overrideSupportChanceDayB,
			overrideSupportChanceNightN: SIMCONSTS.overrideSupportChanceNightN,
			overrideSupportChanceNightB: SIMCONSTS.overrideSupportChanceNightB,
			balloonSelfAirMod: SIMCONSTS.balloonSelfAirMod.slice(),
			balloonSelfAirFlat: SIMCONSTS.balloonSelfAirFlat.slice(),
			balloonSelfLBASMod: SIMCONSTS.balloonSelfLBASMod.slice(),
			balloonSelfLBASFlat: SIMCONSTS.balloonSelfLBASFlat.slice(),
			balloonOppoAirMod: SIMCONSTS.balloonOppoAirMod.slice(),
			balloonOppoAirFlat: SIMCONSTS.balloonOppoAirFlat.slice(),
			balloonOppoLBASMod: SIMCONSTS.balloonOppoLBASMod.slice(),
			balloonOppoLBASFlat: SIMCONSTS.balloonOppoLBASFlat.slice(),
		},
		settingsFCF: {
			los: null,
			losC: 4,
			losNode: 0,
			radarCount: 0,
			radarNode: 0,
			rules: [],
			dameconNode: 0,
		},
		autoBonus: null,
		
		canSim: true,
        calibration:null, calibrationBusy:false, calibrationError:'',
        researchText:'', profileText:'', useResearch:false, useProfile:false,
		watchCondition: 'none',
		watchCount: 0,
		watchFound: false,
		isRunningWatch: false,
		numSim: COMMON.APP_PREFS.values.defaultTrials,
		numSimThread: 2,
		useSimThread: false,
		includeTimeStats: false,
		timeExpCut: false,
		rtaMode: false,
		rtaGoal:"",
		kmView: { size: 1, x0: null, x1: null, y0: null, y1: null },
		rtaResortieTime: 0,
		rtaMaxAttempts: 100,
		showProgress: false,
		simProgressNum: 0,
		simProgressTotal: 0,
		results: {
			active: false,
			showCFWarning: false,
			isFromImport: false,
			errors: [],
			warnings: [],
			numNodes: 0,
			hasCF: false,
			hasSF: false,
			totalNum: 0,
			rankS: 0, rankA: 0, rankB: 0, rankC: 0, rankD: 0, rankE: 0, retreat: 0,
			flagSunk: 0, flagSunkHP: 0, flagSunkHPBoss: 0, transport: 0,
			rankSNode: [], rankANode: [], rankBNode: [], rankCNode: [], rankDNode: [], rankENode: [], flagSunkNode: [],
			mvp1: [], mvp2: [], mvp3: [], mvp4: [], mvp5: [], mvp6: [], mvp7: [],
			mvpE1: [], mvpE2: [], mvpE3: [], mvpE4: [], mvpE5: [], mvpE6: [],
			airASP: [], airAS: [], airAP: [], airAD: [], airAI: [],
			taiha: [], noChuuha: [], dameconAny: [], sunkFAny: [],
			taiha1: [], taiha2: [], taiha3: [], taiha4: [], taiha5: [], taiha6: [], taiha7: [],
			damecon1: [], damecon2: [], damecon3: [], damecon4: [], damecon5: [], damecon6: [], damecon7: [],
			sunkF1: [], sunkF2: [], sunkF3: [], sunkF4: [], sunkF5: [], sunkF6: [], sunkF7: [],
			taihaE1: [], taihaE2: [], taihaE3: [], taihaE4: [], taihaE5: [], taihaE6: [],
			dameconE1: [], dameconE2: [], dameconE3: [], dameconE4: [], dameconE5: [], dameconE6: [],
			sunkFE1: [], sunkFE2: [], sunkFE3: [], sunkFE4: [], sunkFE5: [], sunkFE6: [],
			fuelSupply: 0, ammoSupply: 0, bauxSupply: 0,
			fuelRepair: 0, steelRepair: 0, bucket: 0, damecon: 0, underway: 0,
			fuelS: 0, ammoS: 0, steelS: 0, bauxS: 0, bucketS: 0, dameconS: 0, underwayS: 0,
			fuelSunk: 0, ammoSunk: 0, steelSunk: 0, bauxSunk: 0, bucketSunk: 0, dameconSunk: 0, underwaySunk: 0,
			emptiedPlane: 0, emptiedLBAS: 0,
			fcfUsed: 0, nodeReached: [], canAdvanceAfter: 0,
			showMore: false,
			fuelA: 0, ammoA: 0, steelA: 0, bauxA: 0, bucketA: 0, dameconA: 0, underwayA: 0,
			fuelB: 0, ammoB: 0, steelB: 0, bauxB: 0, bucketB: 0, dameconB: 0, underwayB: 0,
			fuelHP: 0, ammoHP: 0, steelHP: 0, bauxHP: 0, bucketHP: 0, dameconHP: 0, underwayHP: 0,
			fuelTP: 0, ammoTP: 0, steelTP: 0, bauxTP: 0, bucketTP: 0, dameconTP: 0, underwayTP: 0,
			perHPRes: 1, perTPRes: 1,
			rta: { active: false, testMode: false, runs: 0, attempts: 0, avg: 0, stddev: 0, capped: 0, firstDayS: 0, dist: [] },
			showTime: false,
			time: { _timeAllBasic: 0, _timeCompletedBasic: 0, timeNodes: [], animations: [], animationsOther: [], _timeAllBucket: 0, _timeCompletedBucket: 0, _stddevAllBasic: 0, _stddevCompletedBasic: 0, _stddevAllBucket: 0, _stddevCompletedBucket: 0, _histogramAll: {}, _histogramAllBucket: {}, _histogramNumAll: 0, _minAllBasic: null, _maxAllBasic: null, _minAllBucket: null, _maxAllBucket: null, _samplesAll: [], _samplesAllBucket: [], _samplesStat: [], _samplesStatBucket: [], _kmT: [], _kmTB: [], _kmE: [], _numRetreatRuns: 0, _samplesDropped: 0 },
			timeIncludeBucket: false,
		},
		
		lang: 'en',
		canSave: false,
		
		showNoticeCount: 0,
		noticeTxt: '',
		showMechanics: false,
		showOutdated: false,
		
		isDragging: false,
	}),
	mounted: function() {
		
		this.addNewComp(this.fleetsFFriend,{ isFriend: 1 });
		
		this.$watch('memo',() => this.$nextTick(() => this.autoGrowMemo()));
		
		document.addEventListener('keydown',function(e) {
			if (e.defaultPrevented || COMMON.isComposingKey(e)) return;
			let tag = e.target && e.target.tagName;
			if (!COMMON.modalCount && !COMMON.UI_FILES?.share.show && tag != 'INPUT' && tag != 'SELECT' && tag != 'TEXTAREA') {
				if ((e.key == 'Delete' || e.key == 'Backspace') && this.routeEdgeSel) { e.preventDefault(); this.deleteRouteEdge(this.routeEdgeSel); return; }
			}
			if (e.key == 'Escape' && !e.repeat && !this.isDragging && !COMMON.isDraggingEquipment && this.routeDragging == null &&
				!COMMON.UI_FILES?.dragId && !COMMON.UI_FILES?.renameId && (this.routeAdding || this.routeEdgeSel)) {
				this.routeAdding = false; this.routeCursor = null; this.routeEdgeSel = null; return;
			}
			if (!(e.ctrlKey || e.metaKey)) return;
			let key = e.key.toLowerCase();
			if (key == 'z' && !e.shiftKey) { e.preventDefault(); this.onclickUndo(); }
			else if (key == 'y' || (key == 'z' && e.shiftKey)) { e.preventDefault(); this.onclickRedo(); }
		}.bind(this));
		
		SIMCONSTS.defaults = {};
		for (let key in this.settings) {
			if (['mechanics','showAdvanced'].includes(key)) continue;
			if (Array.isArray(this.settings[key])) {
				SIMCONSTS.defaults[key] = this.settings[key].slice();
			} else {
				SIMCONSTS.defaults[key] = this.settings[key];
			}
		}
		for (let obj of MECHANICS_LIST) {
			this.settings.mechanics.push({ key: obj.key, name: obj.name, enabled: true, hide: !!obj.hide });
		}
		this.addNewBattle();
		if(/^\?s=[A-Za-z0-9_-]{1,128}$/.test(location.search)){this.deckText=location.href;this.deckDirect=true;}
		
		COMMON.BONUS_MANAGER.init(this);
		
		try {
			if (SORTIE_RELEASE.storage.sim2_g) CONVERT.loadSaveGlobal(JSON.parse(SORTIE_RELEASE.storage.sim2_g),this);
		} catch(e) {
			console.error(e);
		}
		
		initEQDATA(() => {
			document.body.style = '';
			let dataSave = null, dataReplay = null;
			let finishInit = function() {
				try {
					if (dataSave && !WORKSPACE.validSave(dataSave)) throw new Error('Unsupported saved fleet workspace');
					CONVERT.loadSave(dataSave,this);
					if (dataSave && dataSave.simSlotsShare) this._applySharedSlots(dataSave.simSlotsShare);
					else if (!dataReplay) this._loadSlotsFromStorage();
				} catch(err) {
					console.error(err);
					this.protectSavedState = true;
				}
				this.canSave = true;
				if (this.autoBonus) {
					UI_AUTOBONUS.doOpenPreloader(this.autoBonus);
				}
				if (dataReplay) {
					let autoBonus = COMMON.BONUS_MANAGER.getAutoBonusFromReplay(dataReplay) ;
					if (autoBonus) {
						UI_AUTOBONUS.doOpen(autoBonus);
					}
				}
				setTimeout(function() {
					if (document.querySelector('#divSettingsAdvanced input.changed')) this.settings.showAdvanced = true;
					if (document.querySelector('#divSettingsMechanics input.changed') || this.settings.mechanics.find(m => !m.enabled)) this.showMechanics = true;
				}.bind(this),1);
				
				let ships = this.fleetFMain.ships.slice();
				if (this.fleetFMain.shipsEscort) ships = ships.concat(this.fleetFMain.shipsEscort);
				for (let compId in this.fleetsFFriend) {
					if (this.fleetsFFriend[compId].fleet) ships = ships.concat(this.fleetsFFriend[compId].fleet.ships);
				}
				for (let ship of ships) {
					if (ship.bonusDmgDebuff != null && ![1,''].includes(ship.bonusDmgDebuff)) this.showOutdated = true;
					for (let nodeId in ship.bonusByNode) {
						if (ship.bonusByNode[nodeId].bonusDmgDebuff != null && ![1,''].includes(ship.bonusByNode[nodeId].bonusDmgDebuff)) this.showOutdated = true;
					}
				}
				if (this.autoBonus && this.autoBonus.type == 'dewy') this.showOutdated = true;
				COMMON.global.fleetEditorToggleOutdated(this.showOutdated);
				
				this._initUndoStack();
			}.bind(this);
			if (window.location.hash.length >= 3) {
				if (window.location.hash.substr(0,8) == '#backup=') {
					let ab;
					try {
						if (window.location.hash.length <= 1_400_000) {
							ab = COMMON.base64ToArrayBuffer(window.location.hash.substr(8));
						}
					} catch(e) {
						console.log('bad backup url (buffer)');
						console.error(e);
					}
					if (ab && SORTIE_RELEASE.allowsCompressedLink(ab)) {
						document.body.style = 'display:none';
						window.location.hash = '';
						SORTIE_RELEASE.decodeBackup('link',ab).catch(() => null).then(dataStr => {
							document.body.style = '';
							let dataJSON;
							if (dataStr === null) {
								console.log('bad backup url (null)')
							} else {
								try {
									dataJSON = SORTIE_RELEASE.parseImport(dataStr);
									if (!WORKSPACE.validSave(dataJSON)) dataJSON = null;
								} catch(e) {
									console.log('bad JSON backup url:');
									console.error(e);
								}
							}
							if (dataJSON) {
								console.log('backup url import');
								dataSave = dataJSON;
								if (SORTIE_RELEASE.storage.sim2 && !CONVERT.saveIsEmpty(JSON.parse(SORTIE_RELEASE.storage.sim2))) {
									let style = document.createElement('style');
									style.innerText = '#divMain > *, #divOther { display: none; }';
									document.head.appendChild(style);
									UI_BACKUP.doOpen(() => { document.head.removeChild(style); finishInit(); });
									return;
								} else {
									finishInit();
								}
							} else {
								if (!dataSave && SORTIE_RELEASE.storage.sim2) {
									dataSave = JSON.parse(SORTIE_RELEASE.storage.sim2);
								}
								finishInit();
							}
						});
						return;
					}
				} else {
					let dataHash;
					try {
						if (window.location.hash.length <= 1_400_000) {
							dataHash = SORTIE_RELEASE.parseImport(decodeURIComponent(window.location.hash.substr(1)));
						}
					} catch(e) {
						console.log('bad JSON hash:');
						console.error(e);
					}
					window.location.hash = '';
					if (dataHash) {
						if (dataHash.fleet1 && dataHash.battles && !dataHash.source) { //replay import
							console.log('replay import');
							dataReplay = dataHash;
							dataSave = CONVERT.replayToSave(dataReplay);
							this.settings.airRaidCostW6 = dataReplay.world == 6;
							this.enableAntiSubRaid = !(dataReplay.world < 20);
							let keyWorldMap = dataReplay.world + '-' + dataReplay.mapnum;
							if (Array.from(this.$refs.selTPFormula.options).find(opt => opt.value == keyWorldMap)) this.settings.tpFormula = keyWorldMap;
							if (SORTIE_RELEASE.storage.sim2 && !CONVERT.saveIsEmpty(JSON.parse(SORTIE_RELEASE.storage.sim2))) {
								let style = document.createElement('style');
								style.innerText = '#divMain > *, #divOther { display: none; }';
								document.head.appendChild(style);
								UI_BACKUP.doOpen(() => { document.head.removeChild(style); finishInit(); });
								return;
							}
						} else if (dataHash.fleetF && dataHash.nodes) { //sim data
							console.log('sim data');
							this.initSimImport(dataHash);
							return;
						}
					}
				}
			}
			window.location.hash = '';
			if (!dataSave && SORTIE_RELEASE.storage.sim2) {
				dataSave = JSON.parse(SORTIE_RELEASE.storage.sim2);
			}
			finishInit();
		});
	},
	computed: {
		inventoryWarnings() {
			const I=COMMON.INVENTORY, data=I.state.data;
			const usage=I.countUsage(this);
			const duplicateShips=[...usage.ships.values()].filter(locations=>locations.length>1);
			const stock=new Map((data.items?.rows || []).map(row=>[row.masterId,row.counts]));
			const shortages=data.items ? [...usage.equips].flatMap(([key,locations])=>{
				const [id,remodel]=key.split(':').map(Number);
				const remaining=(stock.get(id)?.[remodel] || 0)-locations.length;
				return remaining<0 ? [{id,remodel,remaining,locations}] : [];
			}) : [];
			return {
				duplicateShips,shortages,unlinked:usage.unlinked,unconfirmed:usage.unconfirmed,missing:usage.missing,remodeled:usage.remodeled,
				duplicates:new Set(usage.duplicates).size,
				registered:[!!data.ships,!!data.items],
			};
		},
		fleetEntries() { return this.fleetWorkspace.fleets; },
		deployment() { return this.fleetWorkspace.deployment; },
		editingFleet() { return WORKSPACE.lookup(this.fleetWorkspace,this.editingFleetId) || this.fleetEntries[0]; },
		fleetMinimum() { return WORKSPACE.minimum; },
		canRemoveFleet() {
			const plan=this.removeFleet;
			return !!(plan?.id&&WORKSPACE.removalDeployment(this.fleetWorkspace,plan.id,plan.replacements));
		},
		combinedEditorAvailable() { return WORKSPACE.combined(this.deployment.type) && !!this.deployment.escort; },
		workspaceEditorFleet() {
			return this.showCombinedEditor && this.combinedEditorAvailable ? this.fleetFMain : this.editingFleet.data;
		},
		fleetFMain: {
			get() { return WORKSPACE.roleView(this.fleetWorkspace,'main'); },
			set(fleet) { WORKSPACE.replaceRole(this.fleetWorkspace,'main',fleet); },
		},
		fleetFSupportN: {
			get() { return WORKSPACE.roleView(this.fleetWorkspace,'normalSupport'); },
			set(fleet) { WORKSPACE.replaceRole(this.fleetWorkspace,'normalSupport',fleet); },
		},
		fleetFSupportB: {
			get() { return WORKSPACE.roleView(this.fleetWorkspace,'bossSupport'); },
			set(fleet) { WORKSPACE.replaceRole(this.fleetWorkspace,'bossSupport',fleet); },
		},
		useSupportN: {
			get() { const d = this.fleetWorkspace.deployment; return !!d.normalSupport && d.normalSupportEnabled; },
			set(value) { this.fleetWorkspace.deployment.normalSupportEnabled = !!value; },
		},
		useSupportB: {
			get() { const d = this.fleetWorkspace.deployment; return !!d.bossSupport && d.bossSupportEnabled; },
			set(value) { this.fleetWorkspace.deployment.bossSupportEnabled = !!value; },
		},
		resultIsStale() {
			return this.results.active && (!this.resultInput || this.resultInput !== this.deploymentInputKey());
		},
		canUndo: function() {
			return (this.deckHistory && !this.deckHistory.redo) || this.undoStack.length > 1 || (this.undoStack.length == 1 && this.undoStack[0] != this._undoSnapshotNow());
		},
		canRedo: function() {
			return !!this.deckHistory?.redo || this.redoStack.length > 0;
		},
		simSlotCompareCols: function() {
			return this.simSlots.map((slot,ind) => ({
				ind, name:this.simSlotName(ind), summary:slot.summary,
				unverified: !slot.summary?.phase2Input || (ind===this.simSlotActive && this.resultIsStale) ||
					(ind!==this.simSlotActive && ind!==0 && slot.enemySync && !this.sameSyncedEnemy(slot)),
			})).filter(c => c.summary);
		},
		syncedEnemySignature() {
			const source=this.simSlotActive===0 ? CONVERT.uiToSave(this) : this.simSlots[0].save;
			return source ? this.enemyConfiguration(source) : null;
		},
		simSlotCompareRows: function() {
			let cols = this.simSlotCompareCols;
			if (cols.length < 2) return [];
			// dir: 1 = higher is better, -1 = lower is better, 0 = no highlight
			// RTA-mode columns drop the resource rows and get fastest/slowest-time rows instead
			let allRta = cols.every(c => c.summary.rta);
			let defs = [
				{ key: 'totalNum', label: 'number_of_runs', dir: 0 },
				{ key: 'rankS', label: 'cond_rankS', dir: 1 },
				{ key: 'rankA', label: 'cond_rankA', dir: 1 },
				{ key: 'rankB', label: 'cond_rankB', dir: 1 },
				{ key: 'flagSunk', label: 'cond_flagsunk', dir: 1 },
				{ key: 'retreat', label: 'retreat', dir: -1 },
			];
			if (!allRta) {
				defs.push(
					{ key: 'fuel', label: 'fuel', dir: -1 },
					{ key: 'ammo', label: 'ammo', dir: -1 },
					{ key: 'steel', label: 'steel', dir: -1 },
					{ key: 'baux', label: 'baux', dir: -1 },
					{ key: 'bucket', label: 'bucket', dir: -1 },
					{ key: 'damecon', label: 'repair_team', dir: -1 }
				);
			}
			defs.push(
				{ key: 'rtaFirstDayS', label: 'rta_first_day_s', dir: 1, suffix: '%' },
				{ key: 'time', label: 'average_time', dir: -1 },
				{ key: 'timeStddev', label: 'stddev_time', dir: 0 },
				{ key: 'timeMin', label: 'rta_fastest_time', dir: -1 },
				{ key: 'timeP05', label: 'rta_p05_time', dir: -1 },
				{ key: 'timeP95', label: 'rta_p95_time', dir: -1 },
				{ key: 'timeMax', label: 'rta_slowest_time', dir: -1 },
				{ key: 'timeWorst5', label: 'rta_worst5_time', dir: -1 }
			);
			let withBucket = this.results.timeIncludeBucket;
			let colVals = cols.map(c => {
				let sm = Object.assign({},c.summary);
				if (sm.rta && sm.rtaStat) {
					// RTA: statistics of the runs without a retreat
					let st = withBucket ? sm.rtaStat.bucket : sm.rtaStat.basic;
					sm.time = st.n ? Math.round(1000*st.mean)/1000 : null;
					sm.timeStddev = st.n ? Math.round(1000*st.std)/1000 : null;
					sm.timeMin = st.min; sm.timeP05 = st.p05; sm.timeP95 = st.p95; sm.timeMax = st.max; sm.timeWorst5 = st.worst5;
				}
				return sm;
			});
			let rows = [];
			for (let def of defs) {
				if(cols.some(c=>c.summary.rta) && def.key.startsWith('time'))continue;
				let vals = colVals.map(c => c[def.key]);
				if (vals.every(v => v == null)) continue;
				let nums = vals.filter(v => v != null);
				let best = def.dir == 1 ? Math.max(...nums) : def.dir == -1 ? Math.min(...nums) : null;
				let allSame = nums.every(v => v == nums[0]);
				rows.push({
					key: def.key,
					label: def.label,
					cells: vals.map(v => ({ text: v == null ? '-' : v + (def.suffix || ''), best: (!cols.some(c=>c.summary.rta) || this.rtaColumns.filter(c=>c.objectives).length===cols.length) && def.dir != 0 && !allSame && v === best })),
				});
			}
			return rows;
		},
		canDeleteBattles: function() {
			return this.battles.length > 1;
		},
		// ---- route diagram (flowchart) ----
		routeNodes: function() {
			let st = this.startRoute;
			let nodes = [{ id: 'start', ind: -1, x: st.x != null ? st.x : 70, y: st.y != null ? st.y : 130 }];
			this.battles.forEach((bt,i) => nodes.push({
				id: bt.id, ind: i, vi: i+1,
				x: bt.routeX != null ? bt.routeX : 70+(i+1)*110,
				y: bt.routeY != null ? bt.routeY : 130,
				strayBattle: !!bt.isStray && i < this.battles.length-1,
			}));
			// blank "stray" cells (no battle): reaching one ends the sortie
			(st.strays || []).forEach((s,k) => nodes.push({
				id: s.id, ind: -2, vi: this.battles.length+1+k, stray: true,
				x: s.x != null ? s.x : 200+k*110,
				y: s.y != null ? s.y : 250,
			}));
			nodes[0].vi = 0;
			return nodes;
		},
		routeSize: function() {
			let maxX = 0, maxY = 0;
			for (let n of this.routeNodes) { maxX = Math.max(maxX,n.x); maxY = Math.max(maxY,n.y); }
			return { w: Math.max(maxX+90,300), h: Math.max(maxY+80,260) };
		},
		routeSources: function() {
			let src = [{ id: 'start', branches: this.startBranches, nextOff: !!this.startRoute.nextOff }];
			this.battles.forEach((bt,i) => {
				let isStray = !!bt.isStray && i < this.battles.length-1; // a stray battle node ends the sortie: no outgoing arrows
				src.push({ id: bt.id, branches: isStray ? [] : (bt.branches || []), nextOff: isStray ? true : !!bt.nextOff });
			});
			for (let s of (this.startRoute.strays || [])) src.push({ id: s.id, branches: [], nextOff: true });
			return src;
		},
		// effective percent for each outgoing edge of a source: [{kind,bi,to(layout idx),pct}]
		routeFlows: function() {
			let src = this.routeSources, n = src.length;
			let idx = id => src.findIndex((x,i) => i > 0 && x.id == id);
			return src.map((sr,i) => {
				let out = [], used = 0;
				sr.branches.forEach((br,bi) => {
					let t = idx(br.targetId);
					if (t < 0) return;
					let r = Math.max(0,+br.rate||0);
					used += r;
					out.push({ kind: 'b', bi: bi, to: t, raw: r, pct: r });
				});
				if (sr.nextOff) {
					for (let o of out) o.pct = used > 0 ? o.raw/used*100 : 0;
				} else if (i < this.battles.length) {
					out.push({ kind: 'n', bi: -1, to: i+1, raw: Math.max(0,100-used), pct: Math.max(0,100-used) });
				}
				return out;
			});
		},
		routeVisits: function() {
			let flows = this.routeFlows, n = flows.length, visits = new Array(n).fill(0);
			for (let pass=0; pass<60; pass++) {
				let next = new Array(n).fill(0); next[0] = 1;
				for (let i=0; i<n; i++) {
					let tot = flows[i].reduce((a,f) => a+f.pct,0);
					let scale = tot > 100 ? 100/tot : 1;
					for (let f of flows[i]) next[f.to] += visits[i]*f.pct*scale/100;
				}
				visits = next;
			}
			return visits;
		},
		routeEdges: function() {
			let flows = this.routeFlows, nodes = this.routeNodes, srcs = this.routeSources;
			let has = (a,b) => flows[b].some(f => f.to == a);
			let clip = (cx,cy,tx,ty) => {
				let dx = tx-cx, dy = ty-cy;
				let sc = Math.min(34/(Math.abs(dx)||1e-9),24/(Math.abs(dy)||1e-9));
				return [cx+dx*sc, cy+dy*sc];
			};
			let edges = [];
			flows.forEach((list,i) => list.forEach(f => {
				let A = nodes[i], B = nodes[f.to];
				let dx = B.x-A.x, dy = B.y-A.y, len = Math.hypot(dx,dy) || 1;
				let off = f.kind == 'n' ? (has(i,f.to) ? 18 : 0) : Math.min(24+len*.15,90);
				let nx = -dy/len, ny = dx/len;
				let mx = (A.x+B.x)/2, my = (A.y+B.y)/2;
				let cx = mx+nx*off*2, cy = my+ny*off*2; // control point (curve peaks at half of this offset)
				let p1 = clip(A.x,A.y,cx,cy), p2 = clip(B.x,B.y,cx,cy);
				let key = srcs[i].id + (f.kind == 'n' ? '|n' : '|b|'+f.bi);
				edges.push({
					key: key, from: i, fromId: srcs[i].id, to: f.to, branch: f.kind == 'b', bi: f.bi,
					rate: Math.round(f.pct*10)/10,
					path: `M${p1[0]},${p1[1]} Q${cx},${cy} ${p2[0]},${p2[1]}`,
					lx: mx+nx*off + nx*(off ? 8 : 0), ly: my+ny*off + (off ? ny*8 : -8),
					sel: this.routeEdgeSel == key,
					srcsel: this.routeSelected == srcs[i].id,
				});
			}));
			return edges;
		},
		hasFCFSettings: function() {
			return !!(this.settingsFCF.los || this.settingsFCF.radarCount || this.settingsFCF.rules.length
				|| (this.fleetFMain.ships && this.fleetFMain.ships.find(s => s.neverFCF))
				|| (this.fleetFMain.shipsEscort && this.fleetFMain.shipsEscort.find(s => s.neverFCF))
			);
		},
		hasChuuhaSettings: function() {
			return !!((this.fleetFMain.ships && this.fleetFMain.ships.find(s => s.retreatOnChuuha)) || (this.fleetFMain.shipsEscort && this.fleetFMain.shipsEscort.find(s => s.retreatOnChuuha)));
		},
		hasNoTaihaSettings: function() {
			return !!((this.fleetFMain.ships && this.fleetFMain.ships.find(s => s.noRetreatOnTaiha)) || (this.fleetFMain.shipsEscort && this.fleetFMain.shipsEscort.find(s => s.noRetreatOnTaiha)));
		},
		hasBucketIndivSettings: function() {
			return !!(
				(this.fleetFMain.ships && this.fleetFMain.ships.find(s => (s.bucketPercent != null && s.bucketPercent !== '') || (s.bucketTime != null && s.bucketTime !== '') || s.bucketNoCount)) || 
				(this.fleetFMain.shipsEscort && this.fleetFMain.shipsEscort.find(s => (s.bucketPercent != null && s.bucketPercent !== '') || (s.bucketTime != null && s.bucketTime !== '') || s.bucketNoCount))
			);
		},
		
		autoBonusStatus: function() {
			return !this.autoBonus ? this.$i18n.t('autobonus_off') : this.$i18n.t('autobonus_active');
		},
		classAutoBonusStatus: function() {
			return this.autoBonus ? 'good' : '';
		},
		autoBonusName: function() {
			if (!this.autoBonus) return '';
			if (this.autoBonus.type == 'preset') return this.$i18n.t('autobonus_preset') + ': ' + this.$i18n.t('bonus.' + COMMON.BONUS_MANAGER.PRESET_INDEX[this.autoBonus.key].name);
			if (this.autoBonus.type == 'dewy') return 'kc-event-bonus: ' + COMMON.BONUS_MANAGER.getDewyName(this.autoBonus.key);
			return '';
		},
		autoBonusNodes: function() {
			return this.autoBonus ? this.battles.map(battle => this.autoBonus.nodeToLetter[battle.id] || this.$i18n.t('autobonus_node_default')).join('\u2192') + (this.autoBonus.useDebuff ? this.$i18n.t('autobonus_debuffed') : '') : '';
		},
		
		numSimMax: function() {
			return CONST.numSimMax;
		},
		numSimThreadMax: function() {
			return navigator.hardwareConcurrency;
		},
		simProgressPercent: function() {
			return Math.round(100*this.simProgressNum/this.simProgressTotal);
		},
		
		styleWatchCount: function() {
			return this.isRunningWatch ? {} : this.watchFound ? { 'color': 'green' } : { 'color': 'red' };
		},
		
		resultsFuelHPPer: function() {
			return Math.round(1000*this.results.perHPRes*this.results.fuelHP)/1000;
		},
		resultsAmmoHPPer: function() {
			return Math.round(1000*this.results.perHPRes*this.results.ammoHP)/1000;
		},
		resultsSteelHPPer: function() {
			return Math.round(1000*this.results.perHPRes*this.results.steelHP)/1000;
		},
		resultsBauxHPPer: function() {
			return Math.round(1000*this.results.perHPRes*this.results.bauxHP)/1000;
		},
		resultsBucketHPPer: function() {
			return Math.round(1000*this.results.perHPRes*this.results.bucketHP)/1000;
		},
		resultsDameconHPPer: function() {
			return Math.round(1000*this.results.perHPRes*this.results.dameconHP)/1000;
		},
		resultsUnderwayHPPer: function() {
			return Math.round(1000*this.results.perHPRes*this.results.underwayHP)/1000;
		},
		resultsFuelTPPer: function() {
			return Math.round(1000*this.results.perTPRes*this.results.fuelTP)/1000;
		},
		resultsAmmoTPPer: function() {
			return Math.round(1000*this.results.perTPRes*this.results.ammoTP)/1000;
		},
		resultsSteelTPPer: function() {
			return Math.round(1000*this.results.perTPRes*this.results.steelTP)/1000;
		},
		resultsBauxTPPer: function() {
			return Math.round(1000*this.results.perTPRes*this.results.bauxTP)/1000;
		},
		resultsBucketTPPer: function() {
			return Math.round(1000*this.results.perTPRes*this.results.bucketTP)/1000;
		},
		resultsDameconTPPer: function() {
			return Math.round(1000*this.results.perTPRes*this.results.dameconTP)/1000;
		},
		resultsUnderwayTPPer: function() {
			return Math.round(1000*this.results.perTPRes*this.results.underwayTP)/1000;
		},
		// RTA: stats of the runs that did not include a retreat (null outside RTA mode)
		rtaStat: function() {
			if (!this.results.rta.active || this.results.rta.outcome) return null;
			let t = this.results.time;
			// test mode: only runs without a retreat; otherwise every run
			if (this.results.rta.testMode) return this._timeStatsOf(this.results.timeIncludeBucket ? t._samplesStatBucket : t._samplesStat);
			return this._timeStatsOf(this.results.timeIncludeBucket ? t._samplesAllBucket : t._samplesAll);
		},
		resultsTimeAll: function() {
			if (this.rtaStat) return this.rtaStat.n ? Math.round(1000*this.rtaStat.mean)/1000 : 0;
			return Math.round(1000*(this.results.time._timeAllBasic + (this.results.timeIncludeBucket ? this.results.time._timeAllBucket : 0)))/1000;
		},
		resultsTimeCompleted: function() {
			return Math.round(1000*(this.results.time._timeCompletedBasic + (this.results.timeIncludeBucket ? this.results.time._timeCompletedBucket : 0)))/1000;
		},
		resultsTimeStddevAll: function() {
			if (this.rtaStat) return this.rtaStat.n ? Math.round(1000*this.rtaStat.std)/1000 : 0;
			return Math.round(1000*(this.results.timeIncludeBucket ? this.results.time._stddevAllBucket : this.results.time._stddevAllBasic))/1000;
		},
		resultsTimeStddevCompleted: function() {
			return Math.round(1000*(this.results.timeIncludeBucket ? this.results.time._stddevCompletedBucket : this.results.time._stddevCompletedBasic))/1000;
		},
		// fastest / slowest run and the share of runs in the histogram interval each one falls in
		resultsTimeExtremes: function() {
			if (this.rtaStat) {
				let st = this.rtaStat;
				return st.n ? { min: st.min, p05: st.p05, p95: st.p95, max: st.max, worst5: st.worst5 } : null;
			}
			let t = this.results.time, withBucket = this.results.timeIncludeBucket;
			let mn = withBucket ? t._minAllBucket : t._minAllBasic, mx = withBucket ? t._maxAllBucket : t._maxAllBasic;
			if (mn == null || mx == null) return null;
			let tail = t.savedTails?.[withBucket ? 1 : 0] ?? this._timeTail(withBucket ? t._samplesAllBucket : t._samplesAll);
			let round3 = v => Math.round(1000*v)/1000;
			return { min: round3(mn), p05: tail.p05, p95: tail.p95, max: round3(mx), worst5: tail.worst5 };
		},

		// one chart with a Kaplan-Meier curve per slot that has RTA results: x = time (s), y = runs not yet finished
		goalSeconds(){
			const t=this.rtaGoal;
			return t!=='' && Number.isFinite(+t) && +t>=0 ? +t : null;
		},
		rtaColumns(){return this.buildRtaColumns(false);},
		rtaCleanColumns(){return this.buildRtaColumns(true);},
		rtaGroups(){
			return [this.rtaColumns,this.rtaCleanColumns].map((columns,i)=>({
				name:i?this.p2('No retreat','無撤退'):this.p2('Normal','通常'),
				columns,rows:this.buildRtaRows(columns,i===1)
			}));
		},
		kmChart: function() {
			const curves=this.rtaGroups.flatMap((group,i)=>group.columns.filter(c=>c.objectives).map(c=>({
				ind:c.ind,id:i+'-'+c.ind,dash:i?'6 4':null,name:c.name+' · '+group.name,
				n:c.n,pts:c.st.pts,color:KM_COLORS[c.ind%KM_COLORS.length]
			})));
			if (!curves.length) return null;
			let sz = this.kmView.size || 1;
			let W = Math.round(640*sz), H = Math.round(340*sz), L = 64, R = 20, T = 16, B = 52;
			let xMax = Math.max(1,this.goalSeconds||0,...curves.map(c => c.pts[c.pts.length-1][0])), yMax = 100;
			let nice = (min,max,count) => {
				let raw = (max-min)/count, pow = Math.pow(10,Math.floor(Math.log10(raw))), f = raw/pow;
				let step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10)*pow, ticks = [];
				for (let v=Math.ceil(min/step-1e-9)*step; v<=max+step*1e-6; v+=step) ticks.push(Math.round(v*1e6)/1e6);
				return ticks;
			};
			let fx = nice(0,xMax,8), fy = nice(0,yMax,5);
			let xEnd = fx[fx.length-1], yEnd = fy[fy.length-1];
			let vw = this.kmView;
			let vx0 = vw.x0 == null ? 0 : vw.x0, vx1 = vw.x1 == null ? xEnd : vw.x1;
			let vy0 = vw.y0 == null ? 0 : vw.y0, vy1 = vw.y1 == null ? yEnd : vw.y1;
			let xt = nice(vx0,vx1,8), yt = nice(vy0,vy1,5);
			let px = v => L+(W-L-R)*(v-vx0)/(vx1-vx0), py = v => T+(H-T-B)*(1-(v-vy0)/(vy1-vy0));
			let f = v => Math.round(v*10)/10;
			for (let c of curves) {
				let d = 'M'+f(px(c.pts[0][0]))+','+f(py(c.pts[0][1]));
				for (let i=1; i<c.pts.length; i++) d += ' H'+f(px(c.pts[i][0]))+' V'+f(py(c.pts[i][1])); // step function
				c.path = d+' H'+f(px(xEnd));
			}
			return {
				goalX:this.goalSeconds===null?null:px(this.goalSeconds), w: W, h: H, left: L, right: W-R, top: T, bottom: H-B, curves: curves,
				xEnd: xEnd, yEnd: yEnd, vx0: vx0, vx1: vx1, vy0: vy0, vy1: vy1,
				zoomed: vw.x0 != null || vw.x1 != null || vw.y0 != null || vw.y1 != null || sz != 1,
				xTicks: xt.map(v => ({ v: v, x: f(px(v)) })), yTicks: yt.map(v => ({ v: v, y: f(py(v)) })),
			};
		},
		// histogram interval layout shared by the current results and every slot in the compare table
		timeBinning: function() {
			let withBucket = this.results.timeIncludeBucket;
			let hists = [];
			let cur = withBucket ? this.results.time._histogramAllBucket : this.results.time._histogramAll;
			if (this.results.time._histogramNumAll) hists.push(cur);
			this.simSlots.forEach((slot,ind) => {
				if (ind == this.simSlotActive || !slot.summary || !slot.summary.timeHist) return;
				let h = slot.summary.timeHist;
				if (h.num) hists.push(withBucket ? h.bucket : h.basic);
			});
			let keys = [].concat(...hists.map(h => Object.keys(h).map(Number)));
			if (!keys.length) return null;
			let min = Math.min(...keys), max = Math.max(...keys);
			// fixed 5-second intervals aligned to 1-5, 6-10, ... (e.g. fastest 112 / slowest 489 -> 111-115 ... 486-490)
			return { min: Math.floor((min-1)/5)*5+1, max: max, binWidth: 5 };
		},
		resultsTimeHistogramBars: function() {
			let hist = this.results.timeIncludeBucket ? this.results.time._histogramAllBucket : this.results.time._histogramAll;
			let bars = this._binHistogram(hist,this.results.time._histogramNumAll,this.timeBinning);
			let maxCount = Math.max(1,...bars.map(b => b.count));
			for (let b of bars) b.barPct = Math.round(100*b.count/maxCount);
			return bars;
		},
		
		enableAntiSubRaid: {
			get() { return !!this.settings.mechanics.length && this.settings.mechanics.find(m => m.key == 'antiSubRaid').enabled },
			set(v) { this.settings.mechanics.find(m => m.key == 'antiSubRaid').enabled = v },
		},
	},
	methods: {
		p2(en, ja) { return this.$i18n.locale === 'ja' ? ja : en; },
		inventoryPlace(location) {
			const position=location.base!=null ? this.$t('lbas')+' '+(location.base+1) :
				this.deploymentRoleName(location.role)+' / '+(location.slot+1);
			return location.equipSlot==null?position:position+' · '+(location.equipSlot+1);
		},
		inventoryEquipmentName(id) {
			const entry=EQDATA[id];
			return entry ? this.p2(entry.name,entry.nameJP||entry.name) : '#'+id;
		},
		fleetName(fleet) {
			if (!fleet) return '';
			const index = this.fleetEntries.findIndex(row => row.id === fleet.id);
			const name = WORKSPACE.defaultName(index);
			return fleet.name || this.p2(name.en,name.ja);
		},
		fleetLabel(id) { return this.fleetName(WORKSPACE.lookup(this.fleetWorkspace,id)); },
		fleetRoles(id) {
			return WORKSPACE.roles.filter(role => this.deployment[role] === id &&
				(role !== 'escort' || WORKSPACE.combined(this.deployment.type)) &&
				(!role.endsWith('Support') || this.deployment[role+'Enabled']));
		},
		inventoryShipName(master) {
			const row=SHIPDATA[master];
			return row ? this.p2(row.name,row.nameJP||row.name) : '#'+master;
		},
		inventoryChangeValue(field,value) {
			if (field==='mstId') return this.inventoryShipName(value);
			if (field==='inventoryExpansion' && value!=null) return this.$t(value?'p21_unlocked_2':'p21_locked');
			return Array.isArray(value)?value.join(' / '):value ?? '—';
		},
		openInventoryUpdate() {
			if (!this.canSim) return;
			const ids=this.showCombinedEditor && this.combinedEditorAvailable ? [this.deployment.main] : [this.editingFleet.id];
			this.inventoryUpdate={ ids, preview:null, error:'', busy:false };
			this.fleetMenu=false;
			this.previewInventoryUpdate();
		},
		inventorySortieTargets() {
			const d=this.deployment;
			return [...new Set([d.main,this.combinedEditorAvailable?d.escort:null,d.normalSupportEnabled?d.normalSupport:null,d.bossSupportEnabled?d.bossSupport:null].filter(Boolean))];
		},
		previewInventoryUpdate() {
			const modal=this.inventoryUpdate;
			if (!modal || modal.busy || !this.canSim) return;
			const I=COMMON.INVENTORY, dataset=I.state.data.ships;
			modal.error='';
			modal.preview={
				version:I.versionOf(dataset), snapshot:this._undoSnapshotNow(), file:COMMON.UI_FILES?.activeId,
				slot:this.simSlotActive, ids:modal.ids.slice(),
				entries:COMMON.INVENTORY_FLEET_UPDATE.inspect(this.fleetWorkspace,dataset,modal.ids),
			};
		},
		async confirmInventoryUpdate() {
			const modal=this.inventoryUpdate, preview=modal?.preview;
			if (!this.canSim || !preview || modal.busy) return;
			modal.busy=true;
			const I=COMMON.INVENTORY;
			try {
				const result=await I.refresh();
				if (this.inventoryUpdate!==modal) return;
				if (!this.canSim || this.simSlotActive!==preview.slot || COMMON.UI_FILES?.activeId!==preview.file ||
					I.versionOf(result.ships)!==preview.version || this._undoSnapshotNow()!==preview.snapshot ||
					JSON.stringify(modal.ids)!==JSON.stringify(preview.ids)) {
					modal.preview=null;
					modal.error=this.$t('p23_fleet_conflict');
					return;
				}
				clearTimeout(this._undoTimer);
				this._captureUndoSnapshot();
				const changed=COMMON.INVENTORY_FLEET_UPDATE.apply(this.fleetWorkspace,result.ships,preview.entries);
				if (changed===false) {
					modal.error=this.$t('p23_hp_conflict');
					return;
				}
				if (changed) this._captureUndoSnapshot();
				this.inventoryUpdate=null;
				if (changed) COMMON.UI_FILES?.showToast(this.$t('p23_fleet_applied',[changed]),'success');
			} catch {
				modal.error=this.$t('p23_inventory_conflict');
			} finally { modal.busy=false; }
		},
		editPoolFleet(id,focusTab=false) {
			COMMON.global.fleetEditorMoveTemp();
			this.editingFleetId = id;
			this.showCombinedEditor = false;
			this.fleetMenu = false;
			this.$nextTick(() => {
				COMMON.global.fleetEditorReopen(this.workspaceEditorFleet,true);
				const tab=this.$refs.poolTabs?.find(button=>button.dataset.fleet===id);
				if (!tab) return;
				const list=tab.parentElement;
				const bounds=list.getBoundingClientRect(), position=tab.getBoundingClientRect();
				if (position.right>bounds.right) list.scrollLeft+=position.right-bounds.right;
				else if (position.left<bounds.left) list.scrollLeft+=position.left-bounds.left;
				if (focusTab) tab.focus({preventScroll:true});
			});
		},
		fleetTabKey(event) {
			if (COMMON.isComposingKey(event) || !['ArrowLeft','ArrowRight','Home','End','Enter',' '].includes(event.key)) return;
			const buttons=[...event.currentTarget.querySelectorAll('[role=tab]')];
			const index=buttons.indexOf(event.target);
			if (index<0) return;
			event.preventDefault();
			if (event.key==='Enter'||event.key===' ') {
				if (!event.repeat) this.editPoolFleet(buttons[index].dataset.fleet,true);
				return;
			}
			const next=event.key==='Home'?0:event.key==='End'?buttons.length-1:
				(index+(event.key==='ArrowLeft'?-1:1)+buttons.length)%buttons.length;
			const button=buttons[next], list=event.currentTarget;
			button.focus({preventScroll:true});
			const bounds=list.getBoundingClientRect(), x=button.getBoundingClientRect();
			if (x.right>bounds.right) list.scrollLeft+=x.right-bounds.right;
			else if (x.left<bounds.left) list.scrollLeft+=x.left-bounds.left;
		},
		moveSelectedFleet(direction) {
			const index=this.fleetEntries.findIndex(fleet=>fleet.id===this.editingFleet.id);
			const target=this.fleetEntries[index+direction];
			if (target) WORKSPACE.move(this.fleetWorkspace,this.editingFleet.id,target.id,direction<0?'before':'after');
		},
		editCombined(value) {
			COMMON.global.fleetEditorMoveTemp();
			this.showCombinedEditor = value;
			this.$nextTick(() => COMMON.global.fleetEditorReopen(this.workspaceEditorFleet,true));
		},
		changeDeploymentType(event) {
			const wasCombined = this.showCombinedEditor;
			WORKSPACE.setType(this.fleetWorkspace,event.target.value);
			if (this.deployment.type === 7) WORKSPACE.assigned(this.fleetWorkspace,'main').data.type = 7;
			if (wasCombined && !this.combinedEditorAvailable) this.editCombined(false);
			this.deploymentErrors = [];
		},
		changeDeploymentRole(role,value) {
			this.deployment[role] = value || null;
			if (role.endsWith('Support')) this.deployment[role+'Enabled'] = !!value;
			if (role === 'main' && this.deployment.type === 7) WORKSPACE.assigned(this.fleetWorkspace,role).data.type = 7;
			if (role === 'escort' && this.showCombinedEditor && !this.combinedEditorAvailable) this.editCombined(false);
			this.deploymentErrors = [];
		},
		addPoolFleet(copyId) {
			const id = WORKSPACE.add(this.fleetWorkspace,copyId);
			if (id) this.editPoolFleet(id,true);
		},
		renamePoolFleet() {
			const fleet = this.editingFleet;
			const name = window.prompt(this.$t('p21_fleet_name'),this.fleetName(fleet));
			if (name != null) fleet.name = name.trim().slice(0,80);
			this.fleetMenu = false;
		},
		resetPoolFleet() {
			const fleet = this.editingFleet;
			if (!window.confirm(this.$t('p21_clear_the_ships_and_equipment_in_this_fleet'))) return;
			const type = fleet.data.type;
			this.editPoolFleet(fleet.id);
			fleet.data = WORKSPACE.blank();
			fleet.data.type = type;
		},
		confirmRemovePoolFleet() {
			if (!this.canSim || this.fleetEntries.length<=WORKSPACE.minimum) return;
			const targets=this.showCombinedEditor && this.combinedEditorAvailable ?
				[...new Set([this.deployment.main,this.deployment.escort])] : [this.editingFleet.id];
			this.removeFleet={targets,id:'',roles:[],replacements:{}};
			if (targets.length===1) this.selectFleetRemoval(targets[0]);
			this.fleetMenu = false;
		},
		selectFleetRemoval(id) {
			const plan=this.removeFleet;
			plan.id=id;
			plan.roles=WORKSPACE.roles.filter(role=>this.deployment[role]===id);
			plan.replacements=Object.fromEntries(plan.roles.map(role=>[role,'']));
		},
		removalRequired(role) { return WORKSPACE.removalRequired(this.deployment,role); },
		removalShipCount(id) { return WORKSPACE.lookup(this.fleetWorkspace,id)?.data.ships.filter(ship=>ship?.mstId).length ?? 0; },
		deletePoolFleet() {
			if (!this.canSim || !this.canRemoveFleet) return;
			const {id,replacements} = this.removeFleet;
			const index=this.fleetEntries.findIndex(fleet=>fleet.id===id);
			this._captureUndoSnapshot();
			if (!WORKSPACE.remove(this.fleetWorkspace,id,replacements)) return;
			this._captureUndoSnapshot();
			this.removeFleet = null;
			this.editPoolFleet(this.fleetEntries[Math.min(index,this.fleetEntries.length-1)].id,true);
			COMMON.UI_FILES?.showToast(this.$t('p22_fleet_removed'),'success');
		},
		dropPoolFleet(target,e) {
			const bounds = e.currentTarget.getBoundingClientRect();
			WORKSPACE.move(this.fleetWorkspace,this.fleetDragId,target,e.clientX > bounds.left+bounds.width/2 ? 'after' : 'before');
			this.fleetDragId = '';
		},
		deckFleetName(index) { return this.$t('p22_fleet_'+index); },
		deckDestination(fleet,index) {
			const label=index<4 ? this.deckFleetName(index+1) : this.$t('p22_fleet_number',[index+1]);
			return fleet.name && index<4 ? label+' · '+fleet.name : fleet.name || label;
		},
		resetDeckAssignments(plan=this.deckPlan) {
			for (const row of plan.rows) {
				row.target=this.fleetEntries[row.index-1]?.id || 'new';
				row.role=WORKSPACE.roles[row.index-1];
			}
			this.deckError='';
		},
		prepareDeckBuilder(event) {
			if (!this.canSim || (event && (event.shiftKey || COMMON.isComposingKey(event)))) return;
			event?.preventDefault();
			this.deckError = '';
			if (!this.deckText.trim() || this.deckBusy || this.deckPlan) return;
			if (/^[a-z][a-z0-9+.-]*:/i.test(this.deckText.trim())) {this.prepareSharedRoute();return;}
			try {
				const warnings=new Set();
				const source=SORTIE_RELEASE.parseImport(this.deckText.trim());
				if(!isDeckRecord(source))throw Error('JSON object / オブジェクトが必要');
				const metadata=Object.fromEntries(Object.entries(source).filter(([k])=>!/^[fa][1-4]$/.test(k)));
				const raw=SORTIE_IMPORT.deck(metadata,warnings);
				for(const k of ['f1','f2','f3','f4','a1','a2','a3']){
					if(source[k]==null)continue;
					try{raw[k]=SORTIE_IMPORT.deck({[k]:source[k],t:source.t},warnings)[k];}
					catch(e){warnings.add(e.message);}
				}
				raw.t??=raw.f1?.t;
				if (!isDeckRecord(raw)) throw new Error();
				const rows = [];
				for (let i=1; i<=4; i++) {
					const key='f'+i;
					if (!Object.hasOwn(raw,key) || raw[key]==null) continue;
					if (!isDeckRecord(raw[key])) throw new Error();
					const name=raw[key].name;
					const ships=Object.entries(raw[key]).filter(([name])=>/^s[1-7]$/.test(name));
					if (ships.some(([slot,ship])=>!/^s[1-7]$/.test(slot) || (ship!=null && !validDeckShip(ship)))) throw new Error();
					raw[key]=Object.fromEntries(ships.filter(([,ship])=>ship!=null));
					if (!Object.keys(raw[key]).length) continue;
					const parsed = CONVERT.deckbuilderToSaveFleet(raw,i);
					if (parsed.ships.some(ship => ship?.equips.length>6)) throw new Error();
					rows.push({key,name,index:i,fleet:parsed,target:'',role:'',enabled:COMMON.APP_PREFS.values.deckAll||!rows.length});
				}
				if (Object.keys(raw).some(key=>/^[fa]\d+$/.test(key) && !/^(f[1-4]|a[1-3])$/.test(key))) throw new Error();
				for (const key of ['a1','a2','a3']) {
					const base=raw[key];
					if (base!=null && (!isDeckRecord(base) || !validDeckEquipment(base.items,/^i[1-4]$/))) throw new Error();
				}
				const bases = ['a1','a2','a3'].some(key => !!raw[key]) ? CONVERT.deckbuilderToSaveLBAS(raw) : null;
				if (!rows.length && !bases && !raw.s) throw Error([...warnings].join(' / '));
				const main = rows.find(row=>row.key==='f1');
				const explicit=raw.t==null ? undefined : +raw.t;
				const type=main?.fleet.type===7 ? 7 : [0,7,1,2,3].includes(explicit) ? explicit : this.deployment.type;
				const plan={rows,bases,importBases:!!bases,importRoles:true,type};
				if(raw.s){try{plan.route={battles:SORTIE_IMPORT.cells(raw.s),startBranches:[],startRoute:{nextOff:false,x:null,y:null}};plan.map=raw.s.a+'-'+raw.s.i;plan.importRoute=false;}catch(error){warnings.add(error.message);}}
				plan.fileName=COMMON.UI_FILES?.nodeById(COMMON.UI_FILES.activeId)?.name;if(!rows.length&&!bases&&!plan.route)throw Error([...warnings].join(' / '));plan.warnings=[...warnings];plan.hqlv=raw.hqlv;plan.rename=true;plan.stamp=this.importStamp();plan.detach=false;
				this.resetDeckAssignments(plan);
				this.deckPlan=plan;
			} catch (error) {
				this.deckPlan=null;this.deckError = 'DeckBuilder JSON · '+(error.message || this.$t('p21_unsupported_or_invalid_deckbuilder_data'));
			}
		},
		importStamp() {
			const fm=COMMON.UI_FILES;
			return JSON.stringify([this.simSlotActive,fm?.activeId,fm?.nodeById(fm.activeId)?.revision,COMMON.INVENTORY.versions(),this.simSlots.map(s=>s.enemySync),this._snapshotSlotSave(),this.settingsFCF]);
		},
		invalidateImportInput(){this.deckGeneration++;this._routeAbort?.abort();this.deckBusy=false;this.deckPlan=null;this.deckError='';},
		cancelImport() {this.invalidateImportInput();this.deckDirect=false;this.deckPlan=null;},
        reviewRouteInA(){
			const plan=this.deckPlan;if(!this.canSim||!plan?.importRoute||this.importStamp()!==plan.stamp)return;
			this.onclickSimSlot(0);this.$nextTick(()=>{this.deckPlan={...plan,rows:[],bases:null,importBases:false,importRoles:false,detach:false,type:this.deployment.type,stamp:this.importStamp()};});
		},
		async importDeckFile(event) {
			if (!this.canSim || this.deckBusy || this.deckPlan) return;
            const files=Array.from(event.dataTransfer?.files ?? event.target.files ?? []);
            if(event.target.files)event.target.value='';
            if(!files.length)return;
            this.invalidateImportInput();
            const generation=this.deckGeneration,stamp=this.importStamp();
            try {
                const file=files[0];
                if(files.length!==1 || !/\.(json|txt)$/i.test(file.name))throw Error('Select one JSON or TXT file / JSON・TXTファイルを1件指定してください');
                SORTIE_RELEASE.checkFile(file);
                this.deckBusy=true;
                const text=await file.text();
                if(generation!==this.deckGeneration)return;
                if(stamp!==this.importStamp())throw Error('State changed / 状態が変更されています');
                if(!text.trim())throw Error('Empty file / ファイルが空です');
                this.deckText=text;this.deckBusy=false;this.prepareDeckBuilder();
            } catch(e){if(generation===this.deckGeneration){this.deckError=e.message;this.deckBusy=false;}}
        },
        async prepareSharedRoute() {
            const generation=++this.deckGeneration,stamp=this.importStamp(),source=this.deckText;
			const controller=new AbortController();this._routeAbort=controller;this.deckBusy=true;
			let stage='URL';
			const timer=setTimeout(()=>controller.abort(),12000);
			try{
				const input=SORTIE_IMPORT.sharedURL(source.trim());
				stage=input.backup?'Decode / 展開':'Network / 通信';
				const payload=input.backup??await SORTIE_IMPORT.fetchBackup(input.token,controller.signal);
				stage='Decode / 展開';
				const bytes=COMMON.base64ToArrayBuffer(payload.trim());
				const decoded=await SORTIE_RELEASE.decodeBackup('link',bytes);
				stage='JSON';
				const save=SORTIE_RELEASE.parseImport(decoded);
				stage='Route / ルート変換';
				const route=readSharedRoute(save);
				if(generation!==this.deckGeneration)return;
				if(source!==this.deckText||stamp!==this.importStamp())throw Error('Input changed / 再確認してください');
				this.deckPlan={fileName:COMMON.UI_FILES?.nodeById(COMMON.UI_FILES.activeId)?.name,rows:[],type:this.deployment.type,route,importRoute:true,importRoles:false,detach:false,stamp,warnings:[]};
			}catch(e){if(generation===this.deckGeneration)this.deckError=stage+' · '+(e.name==='AbortError'?'Timeout / タイムアウト':e.message==='Failed to fetch'?'Network or CORS / 通信またはCORSエラー':e.message);}
			finally{clearTimeout(timer);if(generation===this.deckGeneration)this.deckBusy=false;}
		},
		restoreDeckImport() {
			const h=this.deckHistory;if(!h||!this.canSim||this.importStamp()!==h.stamp){this.deckError='State changed / 状態が変更されています';return;}
			const next=this.deckState();
			Object.assign(this,h.state.values);COMMON.ID_GEN.setInit('battle',Math.max(...this.battles.map(b=>b.id)));this.simSlots[this.simSlotActive].enemySync=h.state.sync;
			this.invalidateDeckResults(h.route);this.deckHistory={state:next,route:h.route,redo:!h.redo,stamp:this.importStamp()};
		},
		deckState() {
			return {values:JSON.parse(JSON.stringify({fleetWorkspace:this.fleetWorkspace,landBases:this.landBases,battles:this.battles,startBranches:this.startBranches,startRoute:this.startRoute})),sync:this.simSlots[this.simSlotActive].enemySync};
		},
		invalidateDeckResults(route) {
			this.onclickClear();
			if(route && !this.simSlotActive)for(const slot of this.simSlots.slice(1))if(slot.enemySync){slot.results=null;slot.summary=null;}
		},
		applyDeckBuilder() {
			const plan = this.deckPlan;
			if (!plan || !this.canSim) return;
			const rows = plan.rows.filter(row => row.enabled);
			if (!rows.length && !(plan.importBases&&plan.bases) && !plan.importRoute) return;
			if(plan.stamp!==this.importStamp()){this.deckError='State changed / プレビューを開き直してください';return;}
			if(plan.importRoute && this.simSlotActive && this.simSlots[this.simSlotActive].enemySync && !plan.detach){this.deckError='Enemy sync / 敵同期の解除を選択してください';return;}
			const targets = rows.map(row => row.target).filter(target => target !== 'new');
			const roles = plan.importRoles ? rows.map(row => row.role).filter(Boolean) : [];
			this.deckError = '';
			if (this.fleetEntries.length + rows.filter(row => row.target === 'new').length > WORKSPACE.limit ||
				targets.some(id=>!WORKSPACE.lookup(this.fleetWorkspace,id)) || roles.some(role=>!WORKSPACE.roles.includes(role)) ||
				new Set(targets).size !== targets.length || new Set(roles).size !== roles.length) {
				this.deckError = this.$t('p21_check_capacity_duplicate_destinations_and_roles');
				return;
			}
			let draft,bases,selected,routeBattles;
			try {
				draft={fleets:this.fleetEntries.map(fleet=>({...fleet})),deployment:{...this.deployment}};
				if(rows.length && plan.importRoles && rows.some(r=>r.role==='main')) WORKSPACE.setType(draft,plan.type);
				for (const row of rows) {
					const id = row.target === 'new' ? WORKSPACE.add(draft) : row.target;
					const entity = WORKSPACE.lookup(draft,id);
					if(plan.rename && row.name)entity.name=row.name;
					entity.data = WORKSPACE.blank();
					CONVERT.loadSaveFleet(JSON.parse(JSON.stringify(row.fleet)),entity.data);
					if (plan.importRoles && row.role) {
						draft.deployment[row.role] = id;
						if (row.role.endsWith('Support')) draft.deployment[row.role+'Enabled'] = true;
					}
					selected ||= id;
				}
				const previous=WORKSPACE.violations(this.fleetWorkspace);
				if (WORKSPACE.violations(draft).some(problem=>draft.deployment.type!==this.deployment.type ||
					roles.includes(problem.role) || targets.includes(draft.deployment[problem.role]) ||
					!previous.some(old=>old.role===problem.role && old.error===problem.error))) {
					this.deckError=this.$t('p22_invalid_deployment');
					return;
				}
				const editedMain=draft.fleets.find(fleet=>fleet.id===draft.deployment.main)?.data;
				const editedEscort=WORKSPACE.combined(draft.deployment.type) &&
					draft.fleets.find(fleet=>fleet.id===draft.deployment.escort)?.data;
				if (editedMain && editedMain!==WORKSPACE.lookup(this.fleetWorkspace,draft.deployment.main)?.data)
					COMMON.BONUS_MANAGER.applyAutoBonusFleet(editedMain);
				if (editedEscort && editedEscort!==WORKSPACE.lookup(this.fleetWorkspace,draft.deployment.escort)?.data)
					COMMON.BONUS_MANAGER.applyAutoBonusFleet(editedEscort);
				if (plan.importBases && plan.bases) {
					bases=JSON.parse(JSON.stringify(this.landBases));
					CONVERT.loadSaveLBAS(plan.bases,bases);
				}
				if(plan.importRoute){
					if(this.settingsFCF.dameconNode || this._undoSnapshotNow().includes('"bonusByNode":{') || this.battles.some(b=>b.lbasWaves.some(Boolean)||b.useNormalSupport)){
						throw Error('Clear existing node assignments first / 現在の基地派遣・支援・ノード別補正・FCF指定を確認して解除してください');
					}
					routeBattles=[];
					for(const source of plan.route.battles){
						if(!source.nodeType)throw Error('Select battle type / 各セルの戦闘種別を指定してください');
						if((source.formation>=10)!==WORKSPACE.combined(draft.deployment.type))throw Error('Formation mismatch / 味方陣形と出撃艦隊種別を確認してください');
						UI_MAIN.$options.methods.addNewBattle.call({battles:routeBattles,fleetFMain:{combined:false},addNewComp:this.addNewComp},null,source.id);
						const target=routeBattles.at(-1),{enemyComps,...props}=source;
						Object.assign(target,JSON.parse(JSON.stringify(props)));
						CONVERT.loadSaveComps(enemyComps,target.enemyComps,false);
					}
				}
			} catch (e) {
				this.deckError = e.message || this.$t('p21_unable_to_load_this_deckbuilder_data');
				return;
			}
			this._captureUndoSnapshot();
			const oldState=this.deckState(),oldInput=this.deploymentInputKey();
			if(rows.length)this.fleetWorkspace = draft;
			if(routeBattles){
				this.battles=routeBattles;this.startRoute=plan.route.startRoute;this.startBranches=plan.route.startBranches;this.routeSelected=0;this.routeEdgeSel=null;
				COMMON.ID_GEN.setInit('battle',Math.max(...routeBattles.map(b=>b.id)));
				if(plan.detach)this.simSlots[this.simSlotActive].enemySync=false;
			}
			if (bases) this.landBases = bases;
			this._captureUndoSnapshot();
			this.deckPlan = null;this.deckDirect=false;
			if (!plan.legacy) this.deckText = '';
			if(routeBattles||this.deploymentInputKey()!==oldInput)this.invalidateDeckResults(!!routeBattles);
			this.deckHistory={state:oldState,stamp:this.importStamp(),route:!!routeBattles,redo:false};
			if(selected)this.editPoolFleet(selected);
			if (bases) COMMON.BONUS_MANAGER.applyAutoLBAS().catch(console.error);
			COMMON.UI_FILES?.showToast(this.$t('p22_deck_loaded'),'success');
		},
		openDeckOutput() { this.deckOutput = { id:'', text:JSON.stringify(UI_DECKBUILDERIMPORTER.getDataDb()) }; },
		updateDeckOutput() {
			const fleet = WORKSPACE.lookup(this.fleetWorkspace,this.deckOutput.id);
			this.deckOutput.text = JSON.stringify(fleet ? CONVERT.saveToDeckbuilderFleet(CONVERT.uiToSaveFleet(fleet.data)) : UI_DECKBUILDERIMPORTER.getDataDb());
		},
		deploymentRoleName(role) {
			return ({
				main: this.$t('p21_main_fleet'), escort: this.$t('p21_escort_fleet'),
				normalSupport: this.$t('support_fleet_normal'), bossSupport: this.$t('support_fleet_boss'),
			})[role];
		},
		sameSyncedEnemy(slot) {
			const snapshot=slot.summary?.phase2Enemy;
			return !!snapshot && snapshot===this.syncedEnemySignature;
		},
		enemyConfiguration(save) {
			const battles=(save.battles || []).map(({routeX,routeY,...battle})=>battle);
			const {x,y,strays,...route}=save.startRoute || {};
			return JSON.stringify([battles,save.startBranches || [],route,(strays || []).map(({id})=>id)]);
		},
		// exact p05 (5th percentile, nearest-rank) and the mean of the slowest 5% of runs, from the per-run times
		_timeTail: function(samples) {
			if (!samples || !samples.length) return { p05: null, p95: null, worst5: null };
			let cached = TIME_TAIL_CACHE.get(samples);
			if (cached) return cached;
			let sorted = samples.slice().sort((x,y) => x-y);
			let n5 = Math.max(1,Math.ceil(sorted.length*0.05));
			let worst = sorted.slice(-n5);
			let round3 = v => Math.round(1000*v)/1000;
			let res = { p05: round3(sorted[n5-1]), p95: round3(sorted[Math.max(0,Math.ceil(sorted.length*0.95)-1)]), worst5: round3(worst.reduce((x,y) => x+y,0)/worst.length) };
			if (Object.isFrozen(samples)) TIME_TAIL_CACHE.set(samples,res);
			return res;
		},
		// n / mean / std / min / max / p05 / p95 / slowest-5% mean of a list of times (cached for frozen arrays)
		_timeStatsOf: function(arr) {
			if (!arr || !arr.length) return { n: 0, mean: null, std: null, min: null, max: null, p05: null, p95: null, worst5: null };
			let cached = TIME_STAT_CACHE.get(arr);
			if (cached) return cached;
			let n = arr.length, sum = 0, sumSq = 0, min = Infinity, max = -Infinity;
			for (let i=0; i<n; i++) { let v = arr[i]; sum += v; sumSq += v*v; if (v < min) min = v; if (v > max) max = v; }
			let mean = sum/n;
			let res = Object.assign({ n: n, mean: mean, std: Math.sqrt(Math.max(0,sumSq/n-mean*mean)), min: Math.round(1000*min)/1000, max: Math.round(1000*max)/1000 },this._timeTail(arr));
			if (Object.isFrozen(arr)) TIME_STAT_CACHE.set(arr,res);
			return res;
		},
		_binHistogram: function(hist,totalNum,binning) {
			let bars = [];
			if (!binning || !totalNum) return bars;
			for (let start = binning.min; start <= binning.max; start += binning.binWidth) {
				let end = start + binning.binWidth - 1;
				let count = 0;
				for (let k = start; k <= end; k++) count += hist[k] || 0;
				bars.push({ label: (binning.binWidth > 1 ? start + '-' + end : '' + start), start: start, end: end, count: count, pct: Math.round(1000*count/totalNum)/10 });
			}
			return bars;
		},
		addNewBattle: function(indAt,importId) {
			if (this.battles.length >= CONST.numBattlesMax) return;
			indAt = indAt != null ? indAt : this.battles.length;
			let battle = {
				id: importId ?? COMMON.ID_GEN.nextId('battle'),
				ind: indAt,
				
				formation: this.fleetFMain.combined ? CONST.formationCombinedDefault : CONST.formationSingleDefault,
				nodeType: CONST.NODE_NORMAL,
				doNB: false,
				doNBCond: '',
				lbasWaves: [false,false,false,false,false,false],
				addCostFuel: null,
				addCostAmmo: null,
				addCostMax: null,
				subOnly: false,
				useNormalSupport: 0,
				useBalloon: false,
				useAtoll: false,
				useSmoke: false,
				useAnchorageRepair: false,
				offrouteRate: 0,
				forceEngagement: 0,
				branches: [],
				nextOff: false,
				isStray: false,
				routeX: null,
				routeY: null,
					
				enemyComps: [],
			};
			for (let i=indAt; i<this.battles.length; i++) {
				this.battles[i].ind++;
			}
			this.battles.splice(indAt,0,battle);
			this.addNewComp(battle.enemyComps,{ isEnemy: 1 });
		},
		deleteBattle: function(indAt,elFrom) {
			if (this.battles.length <= 1) return;
			COMMON.global.fleetEditorMoveTemp(elFrom);
			for (let i=indAt; i<this.battles.length; i++) {
				this.battles[i].ind--;
			}
			if (this.settingsFCF.dameconNode == this.battles[indAt].id) this.settingsFCF.dameconNode = 0;
			let deletedId = this.battles[indAt].id;
			this.battles.splice(indAt,1);
			if (this.routeSelected == deletedId) this.routeSelected = 0;
			this.routeEdgeSel = null;
			this.startBranches = this.startBranches.filter(br => br.targetId != deletedId);
			for (let b of this.battles) {
				if (b.branches && b.branches.length) b.branches = b.branches.filter(br => br.targetId != deletedId);
			}
		},

		addNewComp: function(comps,args) {
			if (comps.length >= CONST.numCompMax) return;
			let comp = {
				num: comps.length+1,
				rate: 0,
				fleet: FLEET_MODEL.getBlankFleet(args || (comps[0] && comps[0].fleet)),
			};
			comps.push(comp);
		},
		deleteComp: function(comps,elFrom) {
			if (comps.length <= 1) return;
			COMMON.global.fleetEditorMoveTemp(elFrom);
			comps.pop();
		},
		
		simSlotName: function(ind) {
			return String.fromCharCode(65+ind);
		},
		autoGrowMemo: function() {
			let el = this.$refs.memoText;
			if (!el) return;
			el.style.height = 'auto';
			el.style.height = Math.max(el.scrollHeight+2,60)+'px';
		},
		toggleSection: function(key) {
			this.sectionsOpen[key] = !this.sectionsOpen[key];
		},
		routeSelBattle: function() {
			if (this.routeSelected == 'start') return { id: 'start', branches: this.startBranches, nextOff: !!this.startRoute.nextOff };
			return this.battles.find(bt => bt.id == this.routeSelected) || null;
		},
		_routeStray: function(id) {
			return (this.startRoute.strays || []).find(s => s.id == id) || null;
		},
		routeIsStrayBlank: function(id) {
			return !!this._routeStray(id);
		},
		routeIsStrayBattle: function(id) {
			let i = this.battles.findIndex(bt => bt.id == id);
			return i >= 0 && !!this.battles[i].isStray && i < this.battles.length-1;
		},
		routeSelStray: function() {
			return this._routeStray(this.routeSelected);
		},
		addStrayNode: function() {
			if (!this.startRoute.strays) this.startRoute.strays = [];
			let n = 1;
			while (this.startRoute.strays.find(s => s.id == 'stray'+n)) n++;
			let s = { id: 'stray'+n, x: null, y: null };
			this.startRoute.strays.push(s);
			this.routeSelected = s.id;
			this.routeEdgeSel = null;
		},
		deleteStrayNode: function(id) {
			let list = this.startRoute.strays || [];
			let k = list.findIndex(s => s.id == id);
			if (k < 0) return;
			list.splice(k,1);
			this.startBranches = this.startBranches.filter(br => br.targetId != id);
			for (let b of this.battles) {
				if (b.branches && b.branches.length) b.branches = b.branches.filter(br => br.targetId != id);
			}
			if (this.routeSelected == id) this.routeSelected = 0;
			this.routeEdgeSel = null;
		},
		// all nodes a branch can point to (battle nodes + blank stray cells), excluding fromId
		routeTargetOptions: function(fromId) {
			let opts = this.battles.filter(b => b.id != fromId).map(b => ({ id: b.id, label: this.routeNodeLabel(b.id) }));
			for (let s of (this.startRoute.strays || [])) opts.push({ id: s.id, label: this.routeNodeLabel(s.id) });
			return opts;
		},
		_routeSrc: function(id) {
			return id == 'start' ? this.startRoute : this.battles.find(bt => bt.id == id);
		},
		_routeBranches: function(id) {
			return id == 'start' ? this.startBranches : (this.battles.find(bt => bt.id == id) || {}).branches;
		},
		_routeSvgPoint: function(ev) {
			let svg = this.$refs.routeSvg;
			if (!svg) return { x: 0, y: 0 };
			const transform=svg.getScreenCTM();
			if (transform) return new DOMPoint(ev.clientX,ev.clientY).matrixTransform(transform.inverse());
			let r = svg.getBoundingClientRect();
			return { x: ev.clientX-r.left, y: ev.clientY-r.top };
		},
		onRouteNodeDown: function(node,ev) {
			if (ev.button != null && ev.button > 0) return;
			let pt = this._routeSvgPoint(ev);
			this._routeDrag = { id: node.id, ox: pt.x-node.x, oy: pt.y-node.y, sx: pt.x, sy: pt.y, active: false, moved: false };
			clearTimeout(this._routeDragTimer);
			if (ev.pointerType==='touch') return;
			// long-press to pick a node up
			this._routeDragTimer = setTimeout(() => {
				if (this._routeDrag) { this._routeDrag.active = true; this.routeDragging = node.id; }
			},250);
			if (ev.target && ev.target.setPointerCapture && ev.pointerId != null) {
				try { this.$refs.routeSvg.setPointerCapture(ev.pointerId); } catch (e) { console.warn('setPointerCapture failed',e); }
			}
		},
		onRouteMove: function(ev) {
			let pt = this._routeSvgPoint(ev);
			if (this.routeAdding) this.routeCursor = { x: pt.x, y: pt.y };
			let d = this._routeDrag;
			if (!d) return;
			if (!d.active) {
				if (Math.hypot(pt.x-d.sx,pt.y-d.sy) > 6) { clearTimeout(this._routeDragTimer); d.moved = true; }
				return;
			}
			this.setRoutePos(d.id,Math.round(pt.x-d.ox),Math.round(pt.y-d.oy));
		},
		setRoutePos: function(id,x,y) {
			x = Math.max(36,x); y = Math.max(30,y);
			if (id == 'start') { this.startRoute.x = x; this.startRoute.y = y; return; }
			let stray = this._routeStray(id);
			if (stray) { stray.x = x; stray.y = y; return; }
			let tgt = this._routeSrc(id);
			if (tgt) { tgt.routeX = x; tgt.routeY = y; }
		},
		onRouteUp: function(ev) {
			let d = this._routeDrag;
			this.cancelRoutePointer();
			if (!d || d.active || d.moved) return;
			let node = this.routeNodes.find(n => n.id == d.id), now = Date.now();
			if (!node) return;
			if (ev?.pointerType==='touch') {
				this._routeLast=null;
				this.onclickRouteNode(node);
				return;
			}
			// double-click detected by hand: pointer capture makes native dblclick unreliable on the node
			if (!this.routeAdding && this._routeLast && this._routeLast.id == d.id && now-this._routeLast.t < 400) {
				this._routeLast = null;
				this.onRouteNodeDbl(node);
				return;
			}
			this._routeLast = this.routeAdding ? null : { id: d.id, t: now };
			this.onclickRouteNode(node);
		},
		cancelRoutePointer() {
			clearTimeout(this._routeDragTimer);
			this._routeDrag = null;
			this.routeDragging = null;
		},
		nudgeRouteNode(id,dx,dy) {
			const node=this.routeNodes.find(row=>row.id===id);
			if (node) this.setRoutePos(id,node.x+dx,node.y+dy);
		},
		routeKey(node,event) {
			if (COMMON.isComposingKey(event)) return;
			if (event.key==='Enter'||event.key===' ') {
				event.preventDefault();
				this.onclickRouteNode(node);
			}
			const delta={ArrowLeft:[-16,0],ArrowRight:[16,0],ArrowUp:[0,-16],ArrowDown:[0,16]}[event.key];
			if (event.altKey&&delta) {
				event.preventDefault();
				this.nudgeRouteNode(node.id,...delta);
			}
		},
		onRouteBgClick: function() {
			this.routeAdding = false;
			this.routeCursor = null;
			this.routeEdgeSel = null;
		},
		onRouteNodeDbl: function(node) {
			// double-click: start drawing an arrow out of this node
			if (this.routeAdding) return;
			this.routeSelected = node.id;
			this.routeEdgeSel = null;
			this.routeAdding = true;
			this.routeCursor = { x: node.x, y: node.y };
		},
		onclickRouteNode: function(node) {
			if (!node) return;
			if (this.routeAdding) {
				if (node.id == this.routeSelected) return;
				if (node.id != 'start') this.addRouteEdge(this.routeSelected,node.id);
				this.routeAdding = false;
				this.routeCursor = null;
				return;
			}
			this.routeSelected = node.id;
			this.routeEdgeSel = null;
		},
		addRouteEdge: function(fromId,toId) {
			let sr = this._routeSrc(fromId), list = this._routeBranches(fromId);
			if (!sr || !list || toId == fromId || list.length >= 4) return false;
			if (list.find(br => br.targetId == toId)) return false;
			let isOff = fromId == 'start' ? !!this.startRoute.nextOff : !!sr.nextOff;
			let used = list.reduce((a,br) => a+(+br.rate||0),0);
			let rate = isOff ? (list.length ? 50 : 100) : Math.max(0,Math.min(10,100-used));
			list.push({ targetId: toId, rate: rate });
			this.routeEdgeSel = fromId+'|b|'+(list.length-1);
			return true;
		},
		onclickRouteEdge: function(e) {
			this.routeSelected = e.fromId;
			this.routeEdgeSel = e.key;
			this.routeAdding = false;
		},
		deleteRouteEdge: function(key) {
			let parts = String(key).split('|');
			let fromId = parts[0] == 'start' ? 'start' : +parts[0];
			if (parts[1] == 'n') {
				if (fromId == 'start') this.startRoute.nextOff = true;
				else { let b = this._routeSrc(fromId); if (b) b.nextOff = true; }
			} else {
				let list = this._routeBranches(fromId);
				if (list) list.splice(+parts[2],1);
			}
			this.routeEdgeSel = null;
		},
		restoreRouteNext: function(fromId) {
			if (fromId == 'start') this.startRoute.nextOff = false;
			else { let b = this._routeSrc(fromId); if (b) b.nextOff = false; }
		},
		routeNextOff: function(id) {
			return id == 'start' ? !!this.startRoute.nextOff : !!(this._routeSrc(id) || {}).nextOff;
		},
		routeHasNext: function(id) {
			return id == 'start' ? this.battles.length > 0 : this.battles.findIndex(bt => bt.id == id) < this.battles.length-1;
		},
		routeNextLabel: function(id) {
			if (id == 'start') return this.routeNodeLabel(this.battles[0].id);
			let i = this.battles.findIndex(bt => bt.id == id);
			return this.routeNodeLabel(this.battles[i+1].id);
		},
		routeNextRemainder: function(id) {
			let list = this._routeBranches(id) || [];
			return Math.max(0,100-list.reduce((a,br) => a+(+br.rate||0),0));
		},
		// Designate the boss: the sim engine always treats the LAST node as the boss, so the chosen node
		// is moved to the end of the list. Existing arrows (including the implicit "next node" ones that
		// would otherwise silently re-point after the move) and positions are preserved.
		setBossNode: function(id) {
			let n = this.battles.length, from = this.battles.findIndex(bt => bt.id == id);
			if (from < 0 || from == n-1) return;
			let pos = this.routeNodes; // freeze auto-layout positions so nodes don't jump around
			for (let p of pos) if (p.ind >= 0) { let bt = this.battles[p.ind]; if (bt.routeX == null) bt.routeX = p.x; if (bt.routeY == null) bt.routeY = p.y; }
			let order = this.battles.map(bt => bt.id);
			let newOrder = order.filter(x => x != id).concat([id]);
			let nextOf = (ord,sid) => sid == 'start' ? ord[0] : ord[ord.indexOf(sid)+1];
			let sources = [{ id: 'start', route: this.startRoute, list: this.startBranches }];
			for (let bt of this.battles) sources.push({ id: bt.id, route: bt, list: bt.branches });
			for (let sr of sources) {
				if (sr.route.nextOff) continue;
				let o = nextOf(order,sr.id), nn = nextOf(newOrder,sr.id);
				if (o == nn) continue;
				let rem = Math.max(0,100-sr.list.reduce((a,br) => a+(+br.rate||0),0));
				if (o != null && rem > 0) sr.list.push({ targetId: o, rate: rem });
				sr.route.nextOff = true;
			}
			let moved = this.battles.splice(from,1)[0];
			moved.isStray = false;
			this.battles.push(moved);
			this.battles.forEach((bt,i) => { bt.ind = i; });
		},
		routeResetLayout: function() {
			this.startRoute.x = null; this.startRoute.y = null;
			for (let s of (this.startRoute.strays || [])) { s.x = null; s.y = null; }
			for (let bt of this.battles) { bt.routeX = null; bt.routeY = null; }
		},
		onclickRouteClear: function() {
			this.startBranches = [];
			this.startRoute.nextOff = false;
			for (let bt of this.battles) { bt.branches = []; bt.nextOff = false; bt.isStray = false; }
			this.startRoute.strays = [];
			if (this._routeStray(this.routeSelected)) this.routeSelected = 0;
			this.routeAdding = false;
			this.routeEdgeSel = null;
		},
		routeNodeLabel: function(id) {
			if (id == 'start') return this.$t('start_node');
			let k = (this.startRoute.strays || []).findIndex(s => s.id == id);
			if (k >= 0) return this.$t('route_stray_blank_n',[k+1]);
			return this.$t('node_n',[this.battles.findIndex(b => b.id == id)+1]);
		},
		routePct: function(v) {
			return Math.round(v*1000)/10;
		},
		onchangeEnemySync: function(ind) {
			if (ind != this.simSlotActive || ind == 0) return;
			let slot = this.simSlots[ind];
			if (!slot.enemySync) return; // turning off: whatever's currently shown just becomes this slot's own baseline
			this._saveActiveSlot(); // make sure A's latest edits are captured if we're somehow mid-edit of A... (no-op here since ind!=0)
			if (!this.simSlots[0].save) return; // slot A has no data yet to sync from
			this._undoApplying = true;
			this._resetBattlesToOne();
			this.loadFormation({
				battles: JSON.parse(JSON.stringify(this.simSlots[0].save.battles)),
				startBranches: JSON.parse(JSON.stringify(this.simSlots[0].save.startBranches || [])),
				startRoute: JSON.parse(JSON.stringify(this.simSlots[0].save.startRoute || {})),
			});
			this.$nextTick(() => { this._undoApplying = false; });
		},
		onclickClearSimSlotCompare: function() {
			for (let slot of this.simSlots) slot.summary = null;
			this._saveSlotsToStorage();
		},
		_snapshotSlotSave: function() {
			let save = CONVERT.uiToSave(this);
			let filtered = { version: save.version };
			for (let key of SIM_SLOT_SAVE_KEYS) {
				if (save[key] !== undefined) filtered[key] = save[key];
			}
			return JSON.parse(JSON.stringify(filtered));
		},
		_resetBattlesToOne: function() {
			while (this.battles.length > 1) this.deleteBattle(0,null);
			this.startBranches = [];
			this.startRoute = { nextOff: false, x: null, y: null };
			let b = this.battles[0];
			b.formation = this.fleetFMain.combined ? CONST.formationCombinedDefault : CONST.formationSingleDefault;
			b.nodeType = CONST.NODE_NORMAL;
			b.doNB = false; b.doNBCond = '';
			b.lbasWaves = [false,false,false,false,false,false];
			b.addCostFuel = null; b.addCostAmmo = null; b.addCostMax = null;
			b.subOnly = false; b.useNormalSupport = 0;
			b.useBalloon = false; b.useAtoll = false; b.useSmoke = false; b.useAnchorageRepair = false;
			b.offrouteRate = 0; b.forceEngagement = 0;
			b.branches = []; b.nextOff = false; b.isStray = false; b.routeX = null; b.routeY = null;
			b.enemyComps = [];
			this.addNewComp(b.enemyComps,{ isEnemy: 1 });
		},
		_resetPlayerSide: function() {
			COMMON.global.fleetEditorMoveTemp();
			this.fleetWorkspace = WORKSPACE.create();
			this.showCombinedEditor = false;
			this.fleetsFFriend = [];
			this.addNewComp(this.fleetsFFriend,{ isFriend: 1 });
			this.landBases = FLEET_MODEL.getBlankLandBases();
			this.useSupportN = true;
			this.useSupportB = true;
			this.useFF = true;
		},
		_saveActiveSlot: function() {
			let slot = this.simSlots[this.simSlotActive];
			slot.save = this._snapshotSlotSave();
			if(slot.summary)slot.summary.stale=this.resultIsStale;
			slot.results = this.results.active ? this._cloneResults() : null;
			slot.undoStack = this.undoStack;
			slot.redoStack = this.redoStack;
		},
		// deep copy of the results; the (frozen) per-run sample arrays are shared by reference instead of copied
		_cloneResults: function() {
			let big = ['_samplesAll','_samplesAllBucket','_samplesStat','_samplesStatBucket','_kmT','_kmTB','_kmE'];
			let res = JSON.parse(JSON.stringify(this.results,(k,v) => big.includes(k) || k==='outcome' ? undefined : v));
			if(this.results.rta?.outcome)res.rta.outcome=this.results.rta.outcome;
			res.phase2Input = this.resultInput;
			if (res.time) {
				for (let k of big) res.time[k] = this.results.time[k];
			}
			return res;
		},
		_captureSlotSummary: function() {
			let r = this.results;
			let summary = {
				phase2Input: this.resultInput,
				phase2Enemy: this.pendingEnemyInput,
				totalNum: r.totalNum,
				rankS: r.rankS, rankA: r.rankA, rankB: r.rankB,
				retreat: r.retreat, flagSunk: r.flagSunk,
				fuel: Math.round(1000*(r.fuelSupply + r.fuelRepair))/1000,
				ammo: r.ammoSupply, steel: r.steelRepair, baux: r.bauxSupply,
				bucket: r.bucket, damecon: r.damecon,
				time: null, timeStddev: null,
				rta: !!r.rta.active,
				timeMin: null, timeP05: null, timeP95: null, timeMax: null, timeWorst5: null,
				rtaFirstDayS: r.rta.active ? r.rta.firstDayS : null,
				timeHist: null,
			};
			if (r.showTime) {
				let t = r.time;
				summary.timeHist = {
					num: t._histogramNumAll,
					basic: Object.assign({},t._histogramAll), bucket: Object.assign({},t._histogramAllBucket),
				};
				summary.time = this.resultsTimeAll;
				summary.timeStddev = this.resultsTimeStddevAll;
				let ex = this.resultsTimeExtremes;
				if (ex && r.rta.active) {
					summary.timeMin = ex.min; summary.timeP05 = ex.p05; summary.timeP95 = ex.p95;
					summary.timeMax = ex.max; summary.timeWorst5 = ex.worst5;
				}
			}
			this.simSlots[this.simSlotActive].summary = summary;
		},
		onclickSimSlot: function(ind) {
			if (ind == this.simSlotActive || !this.canSim) return;
			this._undoApplying = true;
			this._saveActiveSlot();
			let prevSave = this.simSlots[this.simSlotActive].save;
			let slot = this.simSlots[ind];
			this.simSlotActive = ind;
			// A new slot inherits the current assignments through the legacy projection.
			// Reserve fleets are private to the slot that owns them.
			if (!slot.save) {
				slot.save = JSON.parse(JSON.stringify(prevSave));
				delete slot.save.fleetWorkspace;
			}
			this._applySlotToUI(ind);
		},
		// load slot `ind` (its save, results and undo history) into the editing UI
		loadFormation(data) {
			// Partial snapshots omit the timing settings shared by all formations.
			const rta=this.rtaMode ? {max:this.rtaMaxAttempts,resortieTime:this.rtaResortieTime} : null;
			CONVERT.loadSave({...data,rta,timeExpCut:this.timeExpCut},this);
		},
		_applySlotToUI: function(ind, restoreFile=false) {
			const bucket=this.results.timeIncludeBucket;
			let slot = this.simSlots[ind];
			this._undoApplying = true;
			this._resetPlayerSide();
			this._resetBattlesToOne();
			let loadData = JSON.parse(JSON.stringify(slot.save));
			if (ind != 0 && slot.enemySync && this.simSlots[0].save) {
				// synced to slot A: always pull A's current enemy fleet rather than this slot's own
				loadData.battles = JSON.parse(JSON.stringify(this.simSlots[0].save.battles));
				loadData.startBranches = JSON.parse(JSON.stringify(this.simSlots[0].save.startBranches || []));
				loadData.startRoute = JSON.parse(JSON.stringify(this.simSlots[0].save.startRoute || { nextOff: false, x: null, y: null }));
			}
			this.loadFormation(loadData);
			// stats accumulated in SIM belong to the previous slot's input; force a fresh run next time
			SIM.resetStats();
			if (slot.results) {
				for (let key in slot.results) if (key !== 'phase2Input') this.results[key] = slot.results[key];
				this.resultInput = slot.results.phase2Input || null;
			} else {
				this.resultInput = null;
				this.results.active = false;
				this.results.errors = [];
				this.results.warnings = [];
			}
			if (!restoreFile) this.results.timeIncludeBucket=bucket;
			this.undoStack = slot.undoStack || [this._undoSnapshotNow()];
			this.redoStack = slot.redoStack || [];
			this.$nextTick(() => { this._undoApplying = false; });
		},
		// ---- file manager support (js/simulator-ui/file-manager.js) ----
		// string describing the editable state, used to tell whether the open file has unsaved changes
		fileStateStr: function(includeResults=true) {
			let slots = this.simSlots.map((s,i) => i == this.simSlotActive ? null : (s.save || null));
			let sig = this.simSlots.map((s,i) => i == this.simSlotActive ? (this.results.active ? 'a'+(this._resultsVer || 0) : 0) : (s.results ? 1 : 0));
			return JSON.stringify([CONVERT.uiToSave(this),slots,this.simSlotActive,includeResults?sig:null,this.simSlots.map(slot=>slot.enemySync)]);
		},
		_fileSlot(slot,includeResults) {
			const plain=value=>value ? JSON.parse(JSON.stringify(value)) : null;
			const entry={save:plain(slot.save),enemySync:slot.enemySync,summary:null,results:null};
			if(!includeResults)return entry;
			const result=slot.results, summary=slot.summary;
			if(result?.rta?.outcome?.versionRTA!==1 || !result.rta.active || !result.showTime){
				entry.summary=plain(summary);
				entry.results=plain(result);
				return entry;
			}
			// The time arrays are used only for the two legacy consumption tails.
			// Keep the exact success distributions for arbitrary targets and quantiles.
			const time=result.time;
			const savedTails=time.savedTails ?? [this._timeTail(time._samplesAll),this._timeTail(time._samplesAllBucket)];
			const outcome=result.rta.outcome;
			entry.results=plain({...result,rta:{...result.rta,outcome:null},
				time:{...time,savedTails,_samplesAll:[],_samplesAllBucket:[]}});
			const copy=entry.results.rta.outcome={...outcome};
			for(const key of ['basic','bucket','testBasic','testBucket']){
				const clock=Vue.toRaw(outcome[key]);
				copy[key]={...clock,times:Object.isFrozen(clock.times)?clock.times:plain(clock.times)};
			}
			// IndexedDB preserves shared references within a single record.
			if(outcome.retreats===0){
				copy.testBasic=copy.basic;
				copy.testBucket=copy.bucket;
			}
			entry.summary=plain(summary);
			if(entry.summary?.timeHist && summary.phase2Input===result.phase2Input){
				entry.summary.timeHist.basic=entry.results.time._histogramAll;
				entry.summary.timeHist.bucket=entry.results.time._histogramAllBucket;
			}
			return entry;
		},
		// everything that goes into one file: the whole simulator state, all slots A-G and their results
		uiToFileData: function(includeResults) {
			if (includeResults === undefined) includeResults = true;
			this._saveActiveSlot();
			let toPlain = o => o ? JSON.parse(JSON.stringify(o)) : null;
			return {
				fileVersion: 1,
				save: toPlain(CONVERT.uiToSave(this)),
				active: this.simSlotActive,
				slots: this.simSlots.map(s => this._fileSlot(s,includeResults)),
			};
		},
		// same string as fileStateStr() but built from stored file data, for a file whose page was reloaded
		fileStateStrFromData: function(d,includeResults=true) {
			let slots = (d.slots || []).map((s,i) => i == d.active ? null : ((s && s.save) || null));
			let sig = (d.slots || []).map((s,i) => i == d.active ? 0 : (s && s.results ? 1 : 0));
			const save=d.save.fleetWorkspace ? d.save : {
				fleetWorkspace:WORKSPACE.encode(WORKSPACE.migrate(d.save)), ...d.save,
			};
			const sync=Array.from({length:SIM_SLOT_COUNT},(_,i)=>d.slots?.[i]?.enemySync ?? (i!==0));
			return JSON.stringify([save,slots,d.active,includeResults?sig:null,sync]);
		},
		_freezeResultsBig: function(res) {
			if (!res || !res.time) return res;
			for (let k of ['_samplesAll','_samplesAllBucket','_samplesStat','_samplesStatBucket','_kmT','_kmTB','_kmE']) {
				if (Array.isArray(res.time[k])) Object.freeze(res.time[k]);
			}
			return res;
		},
		// replace the whole simulator state with the contents of a file (null = a blank simulator)
		loadFileData: function(data) {
			if (!this.canSim) return false;
			if (data && (!WORKSPACE.validSave(data.save) ||
				(data.slots || []).some(slot => slot?.save && !WORKSPACE.validSave(slot.save)))) return false;
			this._undoApplying = true;
			// back to defaults first: settings, memo, flags and results options are not reset by CONVERT.loadSave
			this.memo = '';
			for (let key in SIMCONSTS.defaults) {
				let v = SIMCONSTS.defaults[key];
				this.settings[key] = Array.isArray(v) ? v.slice() : v;
			}
			for (let m of this.settings.mechanics) m.enabled = true;
			this.autoBonus = null;
			this.includeTimeStats = false;
			this.results.perHPRes = 1;
			this.results.perTPRes = 1;
			this.results.timeIncludeBucket = 0;
			for (let i=0; i<SIM_SLOT_COUNT; i++) this.simSlots[i] = { save: null, results: null, summary: null, undoStack: null, redoStack: null, enemySync: i != 0 };
			this.simSlotActive = 0;
			this._resetPlayerSide();
			this._resetBattlesToOne();
			if (data) {
				CONVERT.loadSave(data.save,this);
				(data.slots || []).forEach((d,i) => {
					if (!d || i >= SIM_SLOT_COUNT) return;
					this.simSlots[i] = {
						save: d.save || null, summary: d.summary || null, enemySync: d.enemySync !== undefined ? d.enemySync : (i != 0),
						results: this._freezeResultsBig(d.results || null), undoStack: null, redoStack: null,
					};
				});
				if (data.active >= 0 && data.active < SIM_SLOT_COUNT) this.simSlotActive = data.active;
				if (!this.simSlots[this.simSlotActive].save) this.simSlots[this.simSlotActive].save = this._snapshotSlotSave();
				this._applySlotToUI(this.simSlotActive,true);
			} else {
				this.numSim=COMMON.APP_PREFS.values.defaultTrials;
				this.simSlots[0].save = this._snapshotSlotSave();
				this._applySlotToUI(0);
			}
			SIM.resetStats();
			this._saveSlotsToStorage();
			return true;
		},
		// full save for sharing / backup files: the current state plus every sim slot (A-G), so
		// the receiver gets all friendly-side setups and not just the slot currently on screen
		uiToSaveWithSlots: function(external = false) {
			this._saveActiveSlot();
			let save = CONVERT.uiToSave(this);
			if (external) WORKSPACE.stripPrivate(save);
			if (!external || this.simSlots.some((s,i) => i != this.simSlotActive && s.save)) {
				save.simSlotsShare = {
					active: this.simSlotActive,
					slots: this.simSlots.map((s,i) => {
						if (!s.save) return null;
						let sv = JSON.parse(JSON.stringify(s.save));
						if (external) WORKSPACE.stripPrivate(sv);
						if (i != 0 && s.enemySync) { delete sv.battles; delete sv.startBranches; delete sv.startRoute; } // re-synced from A on load
						const slot = { save: sv, enemySync: s.enemySync };
						if (!external) {
							slot.summary=s.summary;
							slot.results=s.results;
						}
						return slot;
					}),
				};
			}
			return save;
		},
		_applySharedSlots: function(shared) {
			try {
				let slotsData = shared.slots || [];
				let a = slotsData[0] && slotsData[0].save;
				for (let i=0; i<SIM_SLOT_COUNT; i++) {
					let d = slotsData[i];
					let slot = { save: null, results: null, summary: null, undoStack: null, redoStack: null, enemySync: i != 0 };
					if (d && d.save) {
						slot.save = d.save;
						slot.summary = d.summary || null;
						slot.results = this._freezeResultsBig(d.results || null);
						if (d.enemySync !== undefined) slot.enemySync = d.enemySync;
						if (i != 0 && slot.enemySync && a) {
							slot.save.battles = JSON.parse(JSON.stringify(a.battles));
							slot.save.startBranches = JSON.parse(JSON.stringify(a.startBranches || []));
							slot.save.startRoute = JSON.parse(JSON.stringify(a.startRoute || { nextOff: false, x: null, y: null }));
						}
					}
					this.simSlots[i] = slot;
				}
				if (shared.active >= 0 && shared.active < SIM_SLOT_COUNT) this.simSlotActive = shared.active;
				const current = this.simSlots[this.simSlotActive].results;
				if (current) {
					for (const [key,value] of Object.entries(current)) if (key !== 'phase2Input') this.results[key]=value;
					this.resultInput=current.phase2Input || null;
				}
			} catch(e) {
				console.error(e);
			}
		},
		_loadSlotsFromStorage: function() {
			try {
				let data = SORTIE_RELEASE.storage[SIM_SLOT_STORAGE_KEY] ? JSON.parse(SORTIE_RELEASE.storage[SIM_SLOT_STORAGE_KEY]) : null;
				if (!data || !Array.isArray(data.slots)) return;
				if (data.slots.some(slot=>slot?.save && !WORKSPACE.validSave(slot.save))) {
					throw new Error('Unsupported saved comparison slot');
				}
				for (let i=0; i<SIM_SLOT_COUNT; i++) {
					let s = data.slots[i];
					if (!s) continue;
					this.simSlots[i] = { save: s.save || null, results: null, summary: s.summary || null, enemySync: s.enemySync !== undefined ? s.enemySync : (i != 0) };
				}
				if (data.active >= 0 && data.active < SIM_SLOT_COUNT) this.simSlotActive = data.active;
			} catch(e) {
				console.error(e);
				this.protectSavedState = true;
			}
		},
		_saveSlotsToStorage: function() {
			if (this.protectSavedState) return;
			try {
				this._saveActiveSlot();
				let slots = this.simSlots.map(s => ({ save: s.save, summary: s.summary, enemySync: s.enemySync }));
				SORTIE_RELEASE.storage[SIM_SLOT_STORAGE_KEY] = JSON.stringify({ active: this.simSlotActive, slots: slots });
			} catch(e) {
				console.error(e);
			}
		},
		
		// undo/redo: watches ship/equipment/fleet/enemy-comp/settings edits (deep) and, after the
		// user pauses typing/clicking for a moment, snapshots the relevant state onto a stack
		_initUndoStack: function() {
			this.undoStack = [this._undoSnapshotNow()];
			this.redoStack = [];
			this.$watch(
				() => UNDO_WATCH_KEYS.map(key => this[key]),
				() => {
					if (this._undoApplying) return;
					clearTimeout(this._undoTimer);
					this._undoTimer = setTimeout(() => this._captureUndoSnapshot(), UNDO_DEBOUNCE_MS);
				},
				{ deep: true }
			);
		},
		_undoSnapshotNow: function() {
			let save = CONVERT.uiToSave(this);
			let filtered = { version: save.version };
			for (let key of UNDO_WATCH_KEYS) filtered[key] = save[key];
			return JSON.stringify(filtered);
		},
		_captureUndoSnapshot: function() {
			let snap = this._undoSnapshotNow();
			if (snap == this.undoStack[this.undoStack.length-1]) return; // no real change
			this.undoStack.push(snap);
			if (this.undoStack.length > UNDO_MAX) this.undoStack.shift();
			this.redoStack = [];
		},
		_applyUndoSnapshot: function(snap) {
			this._undoApplying = true;
			// _resetPlayerSide() replaces fleetFMain/etc with brand new objects, and (via
			// fleetEditorMoveTemp) closes the fleet-editor modal as a side effect if it's open;
			// remember what it was pointed at so we can reopen it on the restored fleet after
			let reopenKey = null, reopenFriendIndex = -1, reopenFleet = null;
			let openFleet = COMMON.global.fleetEditorGetOpenFleet();
			const reopenWorkspace=!!openFleet?.workspaceFleet;
			const wasCombined=this.showCombinedEditor;
			if (openFleet) {
				let f = openFleet;
				if (f === this.fleetFMain) reopenKey = 'fleetFMain';
				else if (f === this.fleetFSupportN) reopenKey = 'fleetFSupportN';
				else if (f === this.fleetFSupportB) reopenKey = 'fleetFSupportB';
				else {
					let idx = this.fleetsFFriend.findIndex(c => c.fleet === f);
					if (idx >= 0) reopenFriendIndex = idx;
					else reopenFleet = f; // untouched by undo (e.g. an enemy fleet); reference stays valid
				}
			}
			this._resetPlayerSide();
			this.loadFormation(JSON.parse(snap));
			SIM.resetStats();
			this.$nextTick(() => {
				this._undoApplying = false;
				if (reopenWorkspace) {
					if (wasCombined&&this.combinedEditorAvailable) this.editCombined(true);
					else this.editPoolFleet(this.editingFleet.id);
					return;
				}
				let fleet = null;
				if (reopenKey) fleet = this[reopenKey];
				else if (reopenFriendIndex >= 0 && this.fleetsFFriend[reopenFriendIndex]) fleet = this.fleetsFFriend[reopenFriendIndex].fleet;
				else if (reopenFleet) fleet = reopenFleet;
				if (!fleet) return;
				// the fleet panels may still be mounting after the reset; retry once if its panel isn't registered yet
				if (!COMMON.global.fleetEditorReopen(fleet)) setTimeout(() => COMMON.global.fleetEditorReopen(fleet),50);
			});
		},
		onclickUndo: function() {
			if(this.deckHistory && !this.deckHistory.redo && this.importStamp()===this.deckHistory.stamp){this.restoreDeckImport();return;}
			clearTimeout(this._undoTimer);
			this._captureUndoSnapshot(); // capture whatever's in-progress first, so redo can get back to it
			if (this.undoStack.length < 2) return;
			this.redoStack.push(this.undoStack.pop());
			this._applyUndoSnapshot(this.undoStack[this.undoStack.length-1]);
			COMMON.UI_FILES?.showToast(this.$t('p22_undo_done'),'success');
		},
		onclickRedo: function() {
			if(this.deckHistory?.redo && this.importStamp()===this.deckHistory.stamp){this.restoreDeckImport();return;}
			if (!this.redoStack.length) return;
			let snap = this.redoStack.pop();
			this.undoStack.push(snap);
			this._applyUndoSnapshot(snap);
			COMMON.UI_FILES?.showToast(this.$t('p22_redo_done'),'success');
		},
		
		updateResults: function(resultSim,view) {
			this._resultsVer = (this._resultsVer || 0) + 1;
			for (let key in this.results) {
				if (key == 'errors' || key == 'warnings') continue;
				if (Array.isArray(this.results[key])) {
					this.results[key] = [];
				}
			}
					
			let formatNum = (num) => Math.round(1000*num)/1000;
			
			let totalNum = resultSim.totalnum;
			this.results.totalNum = totalNum;
			this.results.numNodes = resultSim.nodes.length;
			this.results.hasCF = view.hasCF;
			this.results.hasSF = view.hasSF;
			
			let nodeLast = resultSim.nodes.at(-1);
			for (let letter in nodeLast.ranks) {
				let key = 'rank'+letter;
				this.results[key] = formatNum(nodeLast.ranks[letter] / totalNum);
			}
			this.results.retreat = formatNum((totalNum-nodeLast.num) / totalNum);
			this.results.flagSunk = formatNum(nodeLast.flagsunk / totalNum);
			this.results.flagSunkHP = formatNum(resultSim.totalGaugeDamage / totalNum);
			this.results.flagSunkHPBoss = formatNum(resultSim.totalGaugeDamage / nodeLast.num);
			this.results.transport = formatNum(resultSim.totalTransport / totalNum);
			this.results.canAdvanceAfter = formatNum(resultSim.totalCanAdvanceAfter / totalNum);
			
			this.results.fuelSupply = formatNum(resultSim.totalFuelS / totalNum);
			this.results.ammoSupply = formatNum(resultSim.totalAmmoS / totalNum);
			this.results.bauxSupply = formatNum(resultSim.totalBauxS / totalNum);
			this.results.fuelRepair = formatNum(resultSim.totalFuelR / totalNum);
			this.results.steelRepair = formatNum(resultSim.totalSteelR / totalNum);
			this.results.bucket = formatNum(resultSim.totalBuckets / totalNum);
			this.results.damecon = formatNum(resultSim.totalDamecon / totalNum);
			this.results.underway = formatNum(resultSim.totalUnderway / totalNum);
			
			let rateS = nodeLast.ranks.S / totalNum;
			this.results.fuelS = formatNum((resultSim.totalFuelS + resultSim.totalFuelR) / totalNum / rateS);
			this.results.ammoS = formatNum((resultSim.totalAmmoS) / totalNum / rateS);
			this.results.steelS = formatNum((resultSim.totalSteelR) / totalNum / rateS);
			this.results.bauxS = formatNum((resultSim.totalBauxS) / totalNum / rateS);
			this.results.bucketS = formatNum((resultSim.totalBuckets) / totalNum / rateS);
			this.results.dameconS = formatNum((resultSim.totalDamecon) / totalNum / rateS);
			this.results.underwayS = formatNum((resultSim.totalUnderway) / totalNum / rateS);
			
			let rateA = (nodeLast.ranks.S + nodeLast.ranks.A) / totalNum;
			this.results.fuelA = formatNum((resultSim.totalFuelS + resultSim.totalFuelR) / totalNum / rateA);
			this.results.ammoA = formatNum((resultSim.totalAmmoS) / totalNum / rateA);
			this.results.steelA = formatNum((resultSim.totalSteelR) / totalNum / rateA);
			this.results.bauxA = formatNum((resultSim.totalBauxS) / totalNum / rateA);
			this.results.bucketA = formatNum((resultSim.totalBuckets) / totalNum / rateA);
			this.results.dameconA = formatNum((resultSim.totalDamecon) / totalNum / rateA);
			this.results.underwayA = formatNum((resultSim.totalUnderway) / totalNum / rateA);
			
			let rateB = (nodeLast.ranks.S + nodeLast.ranks.A + nodeLast.ranks.B) / totalNum;
			this.results.fuelB = formatNum((resultSim.totalFuelS + resultSim.totalFuelR) / totalNum / rateB);
			this.results.ammoB = formatNum((resultSim.totalAmmoS) / totalNum / rateB);
			this.results.steelB = formatNum((resultSim.totalSteelR) / totalNum / rateB);
			this.results.bauxB = formatNum((resultSim.totalBauxS) / totalNum / rateB);
			this.results.bucketB = formatNum((resultSim.totalBuckets) / totalNum / rateB);
			this.results.dameconB = formatNum((resultSim.totalDamecon) / totalNum / rateB);
			this.results.underwayB = formatNum((resultSim.totalUnderway) / totalNum / rateB);
			
			this.results.fuelHP = (resultSim.totalFuelS + resultSim.totalFuelR) / resultSim.totalGaugeDamage;
			this.results.ammoHP = (resultSim.totalAmmoS) / resultSim.totalGaugeDamage;
			this.results.steelHP = (resultSim.totalSteelR) / resultSim.totalGaugeDamage;
			this.results.bauxHP = (resultSim.totalBauxS) / resultSim.totalGaugeDamage;
			this.results.bucketHP = (resultSim.totalBuckets) / resultSim.totalGaugeDamage;
			this.results.dameconHP = (resultSim.totalDamecon) / resultSim.totalGaugeDamage;
			this.results.underwayHP = (resultSim.totalUnderway) / resultSim.totalGaugeDamage;
			
			this.results.fuelTP = (resultSim.totalFuelS + resultSim.totalFuelR) / resultSim.totalTransport;
			this.results.ammoTP = (resultSim.totalAmmoS) / resultSim.totalTransport;
			this.results.steelTP = (resultSim.totalSteelR) / resultSim.totalTransport;
			this.results.bauxTP = (resultSim.totalBauxS) / resultSim.totalTransport;
			this.results.bucketTP = (resultSim.totalBuckets) / resultSim.totalTransport;
			this.results.dameconTP = (resultSim.totalDamecon) / resultSim.totalTransport;
			this.results.underwayTP = (resultSim.totalUnderway) / resultSim.totalTransport;
			
			this.results.fcfUsed = formatNum(resultSim.totalFCFUsed / totalNum);
			this.results.emptiedPlane = formatNum(resultSim.totalEmptiedPlanes / totalNum);
			this.results.emptiedLBAS = formatNum(resultSim.totalEmptiedLBAS / totalNum);
			
			let rateSunk = nodeLast.flagsunk / totalNum;
			this.results.fuelSunk = formatNum((resultSim.totalFuelS + resultSim.totalFuelR) / totalNum / rateSunk);
			this.results.ammoSunk = formatNum((resultSim.totalAmmoS) / totalNum / rateSunk);
			this.results.steelSunk = formatNum((resultSim.totalSteelR) / totalNum / rateSunk);
			this.results.bauxSunk = formatNum((resultSim.totalBauxS) / totalNum / rateSunk);
			this.results.bucketSunk = formatNum((resultSim.totalBuckets) / totalNum / rateSunk);
			this.results.dameconSunk = formatNum((resultSim.totalDamecon) / totalNum / rateSunk);
			this.results.underwaySunk = formatNum((resultSim.totalUnderway) / totalNum / rateSunk);
			
			for (let i=0; i<resultSim.nodes.length; i++) {
				let node = resultSim.nodes[i];
				this.results.nodeReached[i] = formatNum(node.num / totalNum);
				for (let letter in node.ranks) {
					let key = 'rank'+letter;
					this.results[key+'Node'][i] = formatNum(node.ranks[letter] / node.num);
				}
				this.results.flagSunkNode[i] = formatNum(node.flagsunk / node.num);
				this.results.taiha[i] = formatNum(node.taiha / node.num);
				this.results.noChuuha[i] = formatNum(node.undamaged / node.num);
				this.results.dameconAny[i] = formatNum(node.dameconAny / node.num);
				this.results.sunkFAny[i] = formatNum(node.sunkFAny / node.num);
				for (let num=1; num<=7; num++) {
					this.results['mvp'+num][i] = formatNum(node.mvps[num-1] / node.num);
					this.results['taiha'+num][i] = formatNum(node.taihaIndiv[num-1] / node.num);
					this.results['damecon'+num][i] = formatNum(node.dameconIndiv[num-1] / node.num);
					this.results['sunkF'+num][i] = formatNum(node.sunkFIndiv[num-1] / node.num);
				}
				for (let num=1; num<=6; num++) {
					this.results['mvpE'+num][i] = formatNum(node.mvpsC[num-1] / node.num);
					this.results['taihaE'+num][i] = formatNum(node.taihaIndivC[num-1] / node.num);
					this.results['dameconE'+num][i] = formatNum(node.dameconIndivC[num-1] / node.num);
					this.results['sunkFE'+num][i] = formatNum(node.sunkFIndivC[num-1] / node.num);
				}
				this.results.airAI[i] = formatNum(node.airStates[0] / node.num);
				this.results.airAD[i] = formatNum(node.airStates[1] / node.num);
				this.results.airAP[i] = formatNum(node.airStates[2] / node.num);
				this.results.airAS[i] = formatNum(node.airStates[3] / node.num);
				this.results.airASP[i] = formatNum(node.airStates[4] / node.num);
			}
			
			let rtaRes = resultSim.rta;
			if (this.results.rta.active = !!(rtaRes && rtaRes.runs)) {
				this.results.rta.testMode = false;
				for(const clock of [rtaRes.outcome.basic,rtaRes.outcome.bucket,rtaRes.outcome.testBasic,rtaRes.outcome.testBucket]){
					Object.freeze(clock.times);
					Object.freeze(clock);
				}
				this.results.rta.outcome = Object.freeze(rtaRes.outcome);
				this.results.rta.dayCount = rtaRes.firstDayS||0;
				let runs = rtaRes.runs, mean = rtaRes.attempts/runs;
				this.results.rta.runs = runs;
				this.results.rta.attempts = rtaRes.attempts;
				this.results.rta.avg = formatNum(mean);
				this.results.rta.stddev = formatNum(Math.sqrt(Math.max(0,rtaRes.sumSq/runs - mean*mean)));
				this.results.rta.capped = rtaRes.capped || 0;
				this.results.rta.firstDayS = Math.round(1000*(rtaRes.firstDayS || 0)/runs)/10;
				let hist = rtaRes.histogram || {}, keys = Object.keys(hist).map(k => +k).sort((a,b) => a-b);
				let maxRows = 12, dist = [], cum = 0, maxCount = 0;
				for (let k of keys) {
					if (dist.length < maxRows-1 || keys.length <= maxRows) {
						dist.push({ label: '' + k, count: hist[k] });
					} else if (dist.length == maxRows-1) {
						dist.push({ label: k + '+', count: hist[k] }); // everything beyond the shown rows is lumped together
					} else {
						dist[dist.length-1].count += hist[k];
					}
				}
				for (let d of dist) { maxCount = Math.max(maxCount,d.count); }
				for (let d of dist) {
					cum += d.count;
					d.pct = Math.round(1000*d.count/runs)/10;
					d.cumPct = Math.round(1000*cum/runs)/10;
					d.barPct = maxCount ? Math.round(100*d.count/maxCount) : 0;
				}
				this.results.rta.dist = dist;
			}
			
			if (this.results.showTime = !!(resultSim.time && resultSim.time.all.num)) {
				this.results.time._timeAllBasic = resultSim.time.all.time / resultSim.time.completed.num;
				this.results.time._timeCompletedBasic = resultSim.time.completed.time / resultSim.time.completed.num;
				
				let timeBucket = COMMON.TIME_BATTLE.ANIMATIONS.find(a => a.key == 'bucket').time;
				this.results.time._timeAllBucket = resultSim.time.all.animations.bucket * timeBucket / resultSim.time.completed.num;
				this.results.time._timeCompletedBucket = resultSim.time.completed.animations.bucket * timeBucket / resultSim.time.all.num;
				
				// standard deviation of the per-run time distribution, computed from running
				// sum-of-squares (Var = E[X^2] - E[X]^2), using each group's own natural mean
				// (kept independent of the all/completed cross-averaging used for the display
				// average above, so the variance math stays internally consistent)
				let stddevOf = function(sumSq,sum,num) {
					if (!num) return 0;
					let mean = sum/num;
					return Math.sqrt(Math.max(0, sumSq/num - mean*mean));
				};
				this.results.time._stddevAllBasic = stddevOf(resultSim.time.all.sumSq, resultSim.time.all.time, resultSim.time.all.num);
				this.results.time._stddevCompletedBasic = stddevOf(resultSim.time.completed.sumSq, resultSim.time.completed.time, resultSim.time.completed.num);
				this.results.time._stddevAllBucket = stddevOf(resultSim.time.all.sumSqBucket, resultSim.time.all.time + resultSim.time.all.animations.bucket*timeBucket, resultSim.time.all.num);
				this.results.time._stddevCompletedBucket = stddevOf(resultSim.time.completed.sumSqBucket, resultSim.time.completed.time + resultSim.time.completed.animations.bucket*timeBucket, resultSim.time.completed.num);
				
				this.results.time._histogramAll = { ...resultSim.time.all.histogram };
				this.results.time._histogramAllBucket = { ...resultSim.time.all.histogramBucket };
				this.results.time._histogramNumAll = resultSim.time.all.num;
				// frozen so Vue does not wrap 100k+ numbers in reactive proxies (slow slot switching / copying)
				const snapshot = rows => Object.freeze(rows ? rows.slice() : []);
				this.results.time.savedTails = null;
				this.results.time._samplesAll = snapshot(resultSim.time.all.samples);
				this.results.time._samplesAllBucket = snapshot(resultSim.time.all.samplesBucket);
				// RTA: runs without a retreat (time statistics) and Kaplan-Meier data (time / bucket-inclusive time / finished flag)
				this.results.time._samplesStat = snapshot(resultSim.time.all.samplesStat);
				this.results.time._samplesStatBucket = snapshot(resultSim.time.all.samplesStatBucket);
				this.results.time._kmT = snapshot(resultSim.time.all.samplesKmT);
				this.results.time._kmTB = snapshot(resultSim.time.all.samplesKmTB);
				this.results.time._kmE = snapshot(resultSim.time.all.samplesKmE);
				this.results.time._numRetreatRuns = resultSim.time.all.numRetreatRuns || 0;
				this.results.time._samplesDropped = resultSim.time.all.droppedSamples || 0;
				this.results.time._minAllBasic = resultSim.time.all.minTime;
				this.results.time._maxAllBasic = resultSim.time.all.maxTime;
				this.results.time._minAllBucket = resultSim.time.all.minTimeBucket;
				this.results.time._maxAllBucket = resultSim.time.all.maxTimeBucket;
				
				this.results.time.timeNodes = resultSim.time.nodes.map(node => node.num ? formatNum(node.time / node.num) : 0);
				
				this.results.time.animations = [];
				this.results.time.animationsOther = [];
				for (let animation of COMMON.TIME_BATTLE.ANIMATIONS) {
					let numAll = formatNum(resultSim.time.all.animations[animation.key] / resultSim.time.completed.num);
					let numCompleted = formatNum(resultSim.time.completed.animations[animation.key] / resultSim.time.completed.num);
					let numNodes = resultSim.time.nodes.map(node => node.num ? formatNum((node.animations[animation.key] || 0) / node.num) : 0);
					let obj = { key: animation.key, time: (animation.time || '???'), numAll: numAll, numCompleted: numCompleted, numNodes: numNodes };
					if (COMMON.TIME_BATTLE.ANIMATIONS_SIM_ONLY.includes(animation.key)) {
						this.results.time.animationsOther.push(obj);
					} else {
						this.results.time.animations.push(obj);
					}
				}
			}
		},
		
		onclickInsertBattle: function(ind) {
			this.addNewBattle(ind);
		},
		onchangeLang: function() {
			SORTIE_RELEASE.storage.sim2_lang = this.$i18n.locale;
			document.documentElement.lang = this.$i18n.locale;
		},
		resetLanguage() {
			this.$i18n.locale='ja';
			this.onchangeLang();
		},
		
		onchangeMechanic: function(mechanic) {
			if (mechanic.key == 'eqBonus') {
				COMMON.global.fleetEditorToggleEquipBonus(mechanic.enabled);
			}
		},
		onchangeOutdated: function() {
			COMMON.global.fleetEditorToggleOutdated(this.showOutdated);
		},
		onclickRestoreSettings: function() {
			for (let key in SIMCONSTS.defaults) {
				if (Array.isArray(this.settings[key])) {
					this.settings[key] = SIMCONSTS.defaults[key].slice();
				} else {
					this.settings[key] = SIMCONSTS.defaults[key];
				}
			}
			for (let mechanic of this.settings.mechanics) {
				mechanic.enabled = true;
			}
		},
		getClassSetting: function(key,index) {
			return SIMCONSTS.defaults && (index != null ? this.settings[key][index] != SIMCONSTS.defaults[key][index] : this.settings[key] != SIMCONSTS.defaults[key]) ? { 'changed': true } : null;
		},
		onclickVanguardSet: function(type) {
			if (type == 'event') {
				for (let i=0; i<SIMCONSTS.vanguardEvShellDDModEvent.length; i++) {
					this.settings.vanguardEvShellDDMod[i] = SIMCONSTS.vanguardEvShellDDModEvent[i];
				}
				for (let i=0; i<SIMCONSTS.vanguardEvTorpDDModEvent.length; i++) {
					this.settings.vanguardEvTorpDDMod[i] = SIMCONSTS.vanguardEvTorpDDModEvent[i];
				}
			} else if (type == 'normal') {
				for (let i=0; i<SIMCONSTS.vanguardEvShellDDModNormal.length; i++) {
					this.settings.vanguardEvShellDDMod[i] = SIMCONSTS.vanguardEvShellDDModNormal[i];
				}
				for (let i=0; i<SIMCONSTS.vanguardEvTorpDDModNormal.length; i++) {
					this.settings.vanguardEvTorpDDMod[i] = SIMCONSTS.vanguardEvTorpDDModNormal[i];
				}
			}
		},
		onclickSmokeSet: function() {
			this.settings.smokeModShellAccF = SIMCONSTS.smokeEst.smokeModShellAccF.slice();
			this.settings.smokeModShellAccFRadar = SIMCONSTS.smokeEst.smokeModShellAccFRadar.slice();
			this.settings.smokeModShellAccE = SIMCONSTS.smokeEst.smokeModShellAccE.slice();
			this.settings.smokeModShellAccERadar = SIMCONSTS.smokeEst.smokeModShellAccERadar.slice();
			this.settings.smokeModASWAccF = SIMCONSTS.smokeEst.smokeModASWAccF.slice();
			this.settings.smokeModASWAccE = SIMCONSTS.smokeEst.smokeModASWAccE.slice();
			this.settings.smokeModTorpAccF = SIMCONSTS.smokeEst.smokeModTorpAccF.slice();
			this.settings.smokeModTorpAccE = SIMCONSTS.smokeEst.smokeModTorpAccE.slice();
			this.settings.smokeModAirAccF = SIMCONSTS.smokeEst.smokeModAirAccF.slice();
			this.settings.smokeModAirAccE = SIMCONSTS.smokeEst.smokeModAirAccE.slice();
		},
		
		onclickTimeStats: function(e) {
			if (SORTIE_RELEASE.storage.sim2_timeStatsVer != COMMON.TIME_BATTLE.VER) {
				UI_TIMESTATSINFO.doOpen();
				e.preventDefault();
			}
		},
		// Kaplan-Meier chart view: zoom the axes (range) around a point, pan, resize, reset
		kmZoom: function(axis,factor,frac) {
			let k = this.kmChart; if (!k) return;
			let end = axis == 'x' ? k.xEnd : k.yEnd, a = axis == 'x' ? k.vx0 : k.vy0, b = axis == 'x' ? k.vx1 : k.vy1;
			let c = a+(b-a)*(frac == null ? 0.5 : frac);
			let len = Math.min(end,Math.max(end/500,(b-a)/factor));
			let na = c-len*(frac == null ? 0.5 : frac);
			na = Math.max(0,Math.min(end-len,na));
			let reset = len >= end-1e-9;
			this.kmView[axis+'0'] = reset ? null : na;
			this.kmView[axis+'1'] = reset ? null : na+len;
		},
		kmSize: function(d) {
			this.kmView.size = Math.max(0.5,Math.min(2.5,Math.round((this.kmView.size+d)*100)/100));
		},
		kmReset: function() {
			this.kmView = { size: 1, x0: null, x1: null, y0: null, y1: null };
		},
		_kmFrac: function(e) {
			let k = this.kmChart, r = e.currentTarget.getBoundingClientRect();
			let x = (e.clientX-r.left)/r.width*k.w, y = (e.clientY-r.top)/r.height*k.h;
			let T = k.top, B = k.bottom;
			return { x: Math.max(0,Math.min(1,(x-k.left)/(k.right-k.left))), y: Math.max(0,Math.min(1,(B-y)/(B-T))) };
		},
		onwheelKm: function(e) {
			let fr = this._kmFrac(e), f = e.deltaY < 0 ? 1.25 : 0.8;
			if (!e.shiftKey) this.kmZoom('x',f,fr.x);
			if (!e.ctrlKey) this.kmZoom('y',f,fr.y);
		},
		ondownKm: function(e) {
			let k = this.kmChart;
			this._kmDrag = { cx: e.clientX, cy: e.clientY, x0: k.vx0, x1: k.vx1, y0: k.vy0, y1: k.vy1, w: e.currentTarget.getBoundingClientRect() };
			e.currentTarget.setPointerCapture(e.pointerId);
		},
		onmoveKm: function(e) {
			let d = this._kmDrag, k = this.kmChart; if (!d) return;
			let dx = (e.clientX-d.cx)/d.w.width*k.w/(k.right-k.left)*(d.x1-d.x0);
			let dy = (e.clientY-d.cy)/d.w.height*k.h/(k.bottom-k.top)*(d.y1-d.y0);
			let shift = (a,b,end,delta) => { let len = b-a, na = Math.max(0,Math.min(end-len,a+delta)); return na; };
			if (d.x1-d.x0 < k.xEnd-1e-9) { let na = shift(d.x0,d.x1,k.xEnd,-dx); this.kmView.x0 = na; this.kmView.x1 = na+d.x1-d.x0; }
			if (d.y1-d.y0 < k.yEnd-1e-9) { let na = shift(d.y0,d.y1,k.yEnd,dy); this.kmView.y0 = na; this.kmView.y1 = na+d.y1-d.y0; }
		},
		onupKm: function(e) { this._kmDrag = null; },
		buildRtaRows(columns,test){
			const p=(en,ja)=>this.p2(en,ja);
			const seconds=v=>v===Infinity?p('Not reached','未到達'):Number.isFinite(v)?+v.toFixed(3)+' s':'—';
			const pct=v=>(100*v).toFixed(2)+'%';
			const rows=[];
			const add=(label,value,detail=false,higher=false,format=seconds)=>{
				const values=columns.map(c=>c.won==null?null:value(c));
				const eligible=values.filter((v,i)=>columns[i].objectives && (Number.isFinite(v)||v===Infinity));
				const best=higher?Math.max(...eligible):Math.min(...eligible);
				const distinct=eligible.some(v=>v!==best);
				const cells=columns.map((c,i)=>({
					text:c.won==null?'—':format(values[i],c),
					best:distinct && !!c.objectives && Number.isFinite(best) && values[i]===best
				}));
				rows.push({label,detail,cells});
			};
			const rate=(label,key,detail=false,higher=true)=>add(label,c=>c[key]/c.n,detail,higher,
				(v,c)=>c[key]+' / '+c.n+' · '+pct(v));
			rate(p('Completed','攻略完了'),'won');
			rate(p('First sortie S','一出撃目S'),'first');
			if(!test)rate(p('No-retreat success','無撤退攻略'),'clean');
			add(p('Mean on success','成功時平均'),c=>c.st?.mean,false,false,
				(v,c)=>c.won?seconds(v):p('— No success','— 成功なし'));
			for(const q of [50,95,5,75,90,99]){
				add(p('All runs','全試行')+' p'+String(q).padStart(2,'0'),c=>c.st?.quantile(q),![50,95].includes(q));
				add(p('Success','成功時')+' p'+String(q).padStart(2,'0'),c=>c.won?c.st?.quantile(q,c.won):null,true);
			}
			if(this.goalSeconds!==null)add(p('By target','目標時間内攻略率'),c=>c.st?.rate(this.goalSeconds),false,true,v=>v==null?'—':pct(v));
			rate(p('First daytime S','一出撃目昼S'),'day',true);
			if(test)rate(p('Retreat failure','撤退失敗'),'retreat',true,false);
			rate(p('Cap failure','上限未達'),'capped',true,false);
			for(const [key,en,ja] of [['spent','Mean spent · all','全試行平均消費'],['failed','Mean spent · failures','失敗時平均消費'],['min','Fastest success','成功時最速'],['max','Slowest success','成功時最遅'],['std','Success SD','成功時標準偏差'],['worst5','Slowest 5% · success','成功時最遅側5%平均']])
				add(p(en,ja),c=>c.st?.[key],true);
			return rows;
		},
		buildRtaColumns(test){
			const bucket=this.results.timeIncludeBucket, goal=this.goalSeconds;
			const cols=this.simSlotCompareCols.filter(c=>c.summary.rta).map(c=>{
				const res=c.ind===this.simSlotActive?this.results:this.simSlots[c.ind].results;
				const r=res?.rta, o=r?.outcome, n=r?.runs;
				const col={...c,n};
				if(!res?.rta?.active || !n || o?.versionRTA!==1)return {...col,reason:this.p2('Recalculate','再演算が必要')};
				const won=test?o.clean:n-r.capped;
				const clock=test?(bucket?o.testBucket:o.testBasic):(bucket?o.bucket:o.basic);
				const st=outcomeStats(clock,n,won);
				Object.assign(col,{won,st,day:r.dayCount,first:o.first,clean:o.clean,retreat:test?o.retreats:0,
					capped:n-won-(test?o.retreats:0),approx:n>1000000});
				if(c.unverified || (c.ind!==this.simSlotActive && c.summary.stale) || (c.ind!==this.simSlotActive && res.phase2Input!==c.summary.phase2Input))
					col.reason=this.p2('Earlier result','条件変更済み');
				else if(!st) col.reason=this.p2('Timing off / missing','時間OFF・欠損');
				else col.key=commonRtaInput(c.summary.phase2Input);
				return col;
			});
			const reference=cols.find(c=>c.ind===this.simSlotActive && c.key)||cols.find(c=>c.key);
			for(const c of cols){
				if(c.reason)continue;
				if(!c.key || c.key!==reference?.key){c.reason=this.p2('Different conditions','条件相違');continue;}
				c.objectives=[c.won/c.n,-c.st.quantile(50),-c.st.quantile(95)];
				if(goal!==null)c.objectives.push(c.st.rate(goal));
			}
			const eligible=cols.filter(c=>c.objectives);
			for(const c of eligible){
				const better=eligible.filter(d=>dominates(d.objectives,c.objectives));
				c.verdict=eligible.length<2?'—':better.length?this.p2('Dominated by ','優位な枠 ')+better.map(d=>d.name).join(', '):'○';
			}
			return cols;
		},
		loadTimingProfile(){
            this.profileText=SORTIE_RELEASE.storage.kaaProfile || JSON.stringify({schema_version:1,catalog_version:'1',feature_version:'1',unit:'second',fallback:'legacy',model_version:'personal-1',status:'profile',animations:{nodeStart:{mean:COMMON.TIME_BATTLE.ANIMATIONS.find(a=>a.key==='nodeStart').time,status:'profile',sample_count:0}}},null,2);
        },
        async applyCalibration(reset=false) {
            if(!this.canSim || this.calibrationBusy)return;
            this.calibrationBusy=true;
            this.calibrationError='';
            try {
                const seconds={}, signature={feature:1,mode:'fixed'};
                const slots=['nodeStart','nodeEnd','nightPrompt','expResult'];
                const invalid=()=>{throw Error(this.p2('Invalid or incompatible JSON','形式・版・秒数・対象を確認してください'))};
                const check=(text,profile)=>{
                    if(text.length>32768 || /\\u/.test(text))invalid();
                    const x=SORTIE_RELEASE.parseImport(text);
                    // Only plain ASCII keys and values are defined by contract v1.
                    if(text.includes('\\') || (text.match(/"[^"]*"\s*:/g)||[]).length !==
                       (JSON.stringify(x).match(/"[^"]*"\s*:/g)||[]).length)invalid();
                    if(x.schema_version!==1 || x.catalog_version!=='1' || x.feature_version!=='1' ||
                       x.unit!=='second'||x.fallback!=='legacy'||typeof x.model_version!=='string'||
                       !/^[a-zA-Z0-9_.-]{1,64}$/.test(x.model_version) || x.status!==(profile?'profile':'candidate') ||
                       !x.animations || Array.isArray(x.animations)||!Object.keys(x.animations).length ||
                       Object.keys(x).some(k=>!['schema_version','catalog_version','feature_version','unit','fallback','model_version','status','animations'].includes(k)))invalid();
                    for(const [k,v] of Object.entries(x.animations)){
                        if(!COMMON.TIME_BATTLE.ANIMATIONS.some(a=>a.key===k)||k==='bucket'||slots.includes(k)!==profile||
                            !v || !Number.isFinite(v.mean)||v.mean<=0||v.mean>120||!Number.isSafeInteger(v.sample_count)||
                            v.sample_count<(profile?0:1)||v.status!==x.status||Object.keys(v).length!==3)invalid();
                        seconds[k]=v.mean;
                    }
                    return x.model_version;
                };
                if(!reset && this.useResearch)signature.model=check(this.researchText,false);
                if(!reset && this.useProfile)signature.profile=check(this.profileText,true);
                const bytes=new TextEncoder().encode(JSON.stringify([signature,seconds]));
                const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
                if(!this.canSim)return;
                if(reset)SORTIE_RELEASE.storage.removeItem('kaaProfile');
                else if(signature.profile)SORTIE_RELEASE.storage.kaaProfile=this.profileText;
                this.calibration=Object.keys(seconds).length?{...signature,hash,seconds}:null;
                if(reset){this.useResearch=this.useProfile=false;this.profileText=this.researchText=''}
            } catch(e){this.calibrationError=String(e.message).slice(0,120)}
            finally{this.calibrationBusy=false}
        },
        onchangeRtaMode: function() {
			// RTA's headline number is total time, so turn time statistics on for the user when that's already acknowledged
			if (this.rtaMode) this.timeExpCut = true;
			if (this.rtaMode && !this.includeTimeStats && SORTIE_RELEASE.storage.sim2_timeStatsVer == COMMON.TIME_BATTLE.VER) this.includeTimeStats = true;
		},
		onclickTimeStatsInfo: function(e) {
			UI_TIMESTATSINFO.doOpen();
		},
		
		onchangeNumSimThread: function() {
			if (!this.numSimThread || this.numSimThread < 1) this.numSimThread = 1;
			if (this.numSimThread > navigator.hardwareConcurrency*2) this.numSimThread = navigator.hardwareConcurrency*2;
		},
		
		_includeError(error) {
			return (this.results.isFromImport || !error.excludeClient) && (!this.results.isFromImport || !error.excludeImport);
		},
		callbackSimStats: function(res,view) {
			if (res.errors) {
				this.results.errors = res.errors.filter(obj => this._includeError(obj)).map(obj => ({ key: obj.key, args: obj.args }));
				this.canSim = true;
				this.showProgress = false;
				return;
			}
			if (res.warnings) {
				this.results.warnings = res.warnings.filter(obj => this._includeError(obj)).map(obj => ({ key: obj.key, args: obj.args }));
			}
			if (res.progress != null) {
				this.simProgressNum = res.progress;
				this.simProgressTotal = res.progressTotal;
			}
			if (res.result) {
				const prior=this._cloneResults();
				const version=this._resultsVer;
				try {
					this.updateResults(res.result,view);
					this.results.active = true;
					this.resultInput = this.pendingResultInput;
					this.results.showCFWarning = view.showCFWarning;
					this._captureSlotSummary();
				} catch (error) {
					const {phase2Input,...results}=prior;
					this.results=results;
					this.resultInput=phase2Input;
					this._resultsVer=version;
					this.results.errors=[{key:'bad_data',args:[]}];
					SIM.resetStats();
					console.error(error);
				} finally {
					this.canSim = true;
					this.showProgress = false;
				}
			}
		},
		onclickGo: function() {
			if (!this.canSim) return;
			if (!this.validateDeployment()) return;
			this.results.errors = [];
			this.numSim = Math.min(this.numSim,CONST.numSimMax);
			this.canSim = false;
			this.showProgress = true;
			let input = CONVERT.uiToSimInput(this);
			this.pendingResultInput = this.deploymentInputKey(input);
			const save = CONVERT.uiToSave(this);
			this.pendingEnemyInput = this.enemyConfiguration(save);
			this.runStatsForSelection(input);
		},
		runStatsForSelection(input) {
			const slot = this.simSlotActive, file = COMMON.UI_FILES?.activeId;
			const view={
				hasCF:this.fleetFMain.combined,hasSF:this.fleetFMain.type==CONST.SF,
				showCFWarning:!!(this.fleetFMain.combined || this.battles.some(battle=>+battle.formation==6 ||
					battle.enemyComps.some(comp=>comp.fleet.combined || comp.fleet.formation==6))),
			};
			let runId;
			SIM.runStats(input,event => {
				runId ??= event.runId;
				if (event.runId !== runId) return;
				if (slot !== this.simSlotActive || file !== COMMON.UI_FILES?.activeId) {
					if (event.errors || event.result) {
						SIM.resetStats();
						this.canSim = true;
						this.showProgress = false;
					}
					return;
				}
				this.callbackSimStats(event,view);
			});
		},
		validateDeployment() {
			this.deploymentErrors = WORKSPACE.violations(this.fleetWorkspace);
			return !this.deploymentErrors.length;
		},
		deploymentInputKey(input = CONVERT.uiToSimInput(this)) {
			const { numSims, numSimThread, ...conditions } = input;
			if(conditions.calibration){
                const {seconds,...identity}=conditions.calibration;
                conditions.calibration=identity;
            }
            return JSON.stringify(conditions);
		},
		
		_getWatch: function(replay,numRun=0) {
			if (!this.isRunningWatch) {
				this.canSim = true;
				this.watchFound = false;
				return;
			}
			
			replay.battles = [];
			let errors = SIM.runReplay(CONVERT.uiToSimInput(this),replay,this.watchCondition!='none');
			if (errors) {
				this.results.errors = errors.filter(obj => this._includeError(obj)).map(obj => ({ key: obj.key, args: obj.args }));
				this.canSim = true;
				this.isRunningWatch = false;
				return;
			}
			
			if (this.watchCondition != 'none') {
				this.watchCount = ++numRun;
				if (numRun >= CONST.watchCountMax) {
					this.canSim = true;
					this.watchFound = false;
					this.isRunningWatch = false;
					return;
				}
				let found = SIM.simResultPrev && ((this.watchCondition == 'no_boss' && SIM.simResultPrev.battleNum < this.battles.length)
					|| (this.watchCondition == 'boss' && SIM.simResultPrev.battleNum == this.battles.length)
					|| (this.watchCondition == 'flagsunk' && SIM.simResultPrev.battleNum == this.battles.length && SIM.simResultPrev.result.flagsunk)
					|| (this.watchCondition == 'S' && SIM.simResultPrev.battleNum == this.battles.length && SIM.simResultPrev.result.rank == 'S')
					|| (this.watchCondition == 'A' && SIM.simResultPrev.battleNum == this.battles.length && SIM.simResultPrev.result.rank == 'A')
					|| (this.watchCondition == 'B' && SIM.simResultPrev.battleNum == this.battles.length && SIM.simResultPrev.result.rank == 'B')
					|| (this.watchCondition == 'C' && SIM.simResultPrev.battleNum == this.battles.length && SIM.simResultPrev.result.rank == 'C')
					|| (this.watchCondition == 'D' && SIM.simResultPrev.battleNum == this.battles.length && SIM.simResultPrev.result.rank == 'D')
					|| (this.watchCondition == 'E' && SIM.simResultPrev.battleNum == this.battles.length && SIM.simResultPrev.result.rank == 'E'));
				if (!found) {
					setTimeout(() => this._getWatch(replay,numRun),1);
					return;
				} else {
					simConsole.print();
				}
			}
			
			console.log(replay)
			let s = JSON.stringify(replay);
			window.open((SORTIE_RELEASE.hosted ? '../battleplayer.html' : 'battleplayer.html') + '#' + encodeURIComponent(s),'_blank','noopener,noreferrer');
			this.canSim = true;
			this.isRunningWatch = false;
			this.watchFound = true;
		},
		onclickWatch: function() {
			if (!SORTIE_RELEASE.hosted && SORTIE_RELEASE.blockExternal()) return;
			if (!this.canSim) return;
			if (!this.validateDeployment()) return;
			this.canSim = false;
			this.isRunningWatch = true;
			this.watchCount = 0;
			this.results.errors = [];
			let replay = CONVERT.uiToReplay(this);
			this._getWatch(replay,0);
		},
		onclickClear: function() {
			if (!this.canSim) return;
			this.results.active = false;
			SIM.resetStats();
			this.simSlots[this.simSlotActive].results = null;
			this.simSlots[this.simSlotActive].summary = null;
		},
		onclickCancel: function() {
			SIM.cancelRun = true;
		},
		
		showNotice: function(txt) {
			this.noticeTxt = txt;
			let n = ++this.showNoticeCount;
			setTimeout(() => n == this.showNoticeCount && (this.showNoticeCount = 0), 1000);
		},
		onclickCopyResults: function(typeString) {
			let t = this.$i18n.t;
			let txt = '';
			if (typeString == 'S') {
				let rateNonS = 1 - this.results.rankS - this.results.retreat;
				txt += `${t('results.S_rate')}: ${Math.round(this.results.rankS*1000)/10}% (${t('results.retreat_rate')}: ${Math.round(this.results.retreat*1000)/10}%, ${t('results.non_S_rate')}: ${Math.round(rateNonS*1000)/10}%)
${t('results.avg_per_S')}
${t('results.fuel')}:	${this.results.fuelS}
${t('results.ammo')}:	${this.results.ammoS}
${t('results.steel')}:	${this.results.steelS}
${t('results.baux')}:	${this.results.bauxS}
${t('results.buckets')}:	${this.results.bucketS}`;
				if (this.results.dameconS) {
					txt += '\n' + t('results.damecon') + ': ' + this.results.dameconS;
				}
				if (this.results.underwayS) {
					txt += '\n' + t('results.underway') + ': ' + this.results.underwayS;
				}
			} else if (typeString == 'A') {
				let rateA = this.results.rankS + this.results.rankA, rateNonA = 1 - rateA - this.results.retreat;
				txt += `${t('results.A_rate')}: ${Math.round(rateA*1000)/10}% (${t('results.retreat_rate')}: ${Math.round(this.results.retreat*1000)/10}%, ${t('results.non_A_rate')}: ${Math.round(rateNonA*1000)/10}%)
${t('results.avg_per_A')}
${t('results.fuel')}:	${this.results.fuelA}
${t('results.ammo')}:	${this.results.ammoA}
${t('results.steel')}:	${this.results.steelA}
${t('results.baux')}:	${this.results.bauxA}
${t('results.buckets')}:	${this.results.bucketA}`;
				if (this.results.dameconA) {
					txt += '\n' + t('results.damecon') + ': ' + this.results.dameconA;
				}
				if (this.results.underwayA) {
					txt += '\n' + t('results.underway') + ': ' + this.results.underwayA;
				}
			} else if (typeString == 'B') {
				let rateB = this.results.rankS + this.results.rankA + this.results.rankB, rateNonB = 1 - rateB - this.results.retreat;
				txt += `${t('results.B_rate')}: ${Math.round(rateB*1000)/10}% (${t('results.retreat_rate')}: ${Math.round(this.results.retreat*1000)/10}%, ${t('results.non_B_rate')}: ${Math.round(rateNonB*1000)/10}%)
${t('results.avg_per_B')}
${t('results.fuel')}:	${this.results.fuelB}
${t('results.ammo')}:	${this.results.ammoB}
${t('results.steel')}:	${this.results.steelB}
${t('results.baux')}:	${this.results.bauxB}
${t('results.buckets')}:	${this.results.bucketB}`;
				if (this.results.dameconB) {
					txt += '\n' + t('results.damecon') + ': ' + this.results.dameconB;
				}
				if (this.results.underwayB) {
					txt += '\n' + t('results.underway') + ': ' + this.results.underwayB;
				}
			} else if (typeString == 'flagsunk') {
				let rateNonSunk = 1 - this.results.flagSunk - this.results.retreat;
				txt += `${t('results.flagsunk_rate')}: ${Math.round(this.results.flagSunk*1000)/10}% (${t('results.retreat_rate')}: ${Math.round(this.results.retreat*1000)/10}%, ${t('results.non_flagsunk_rate')}: ${Math.round(rateNonSunk*1000)/10}%)
${t('results.avg_per_flagsunk')}
${t('results.fuel')}:	${this.results.fuelSunk}
${t('results.ammo')}:	${this.results.ammoSunk}
${t('results.steel')}:	${this.results.steelSunk}
${t('results.baux')}:	${this.results.bauxSunk}
${t('results.buckets')}:	${this.results.bucketSunk}`;
				if (this.results.dameconSunk) {
					txt += '\n' + t('results.damecon') + ': ' + this.results.dameconSunk;
				}
				if (this.results.underwaySunk) {
					txt += '\n' + t('results.underway') + ': ' + this.results.underwaySunk;
				}
			} else if (typeString == 'hp') {
				txt += `${t('results.avg_per_hp',[this.results.perHPRes])}
${t('results.fuel')}:	${this.resultsFuelHPPer}
${t('results.ammo')}:	${this.resultsAmmoHPPer}
${t('results.steel')}:	${this.resultsSteelHPPer}
${t('results.baux')}:	${this.resultsBauxHPPer}
${t('results.buckets')}:	${this.resultsBucketHPPer}`;
				if (this.results.dameconHP) {
					txt += '\n' + t('results.damecon') + ': ' + this.resultsDameconHPPer;
				}
				if (this.results.underwayHP) {
					txt += '\n' + t('results.underway') + ': ' + this.resultsUnderwayHPPer;
				}
			} else if (typeString == 'tp') {
				txt += `${t('results.avg_per_tp',[this.results.perTPRes])}
${t('results.fuel')}:	${this.resultsFuelTPPer}
${t('results.ammo')}:	${this.resultsAmmoTPPer}
${t('results.steel')}:	${this.resultsSteelTPPer}
${t('results.baux')}:	${this.resultsBauxTPPer}
${t('results.buckets')}:	${this.resultsBucketTPPer}`;
				if (this.results.dameconTP) {
					txt += '\n' + t('results.damecon') + ': ' + this.resultsDameconTPPer;
				}
				if (this.results.underwayTP) {
					txt += '\n' + t('results.underway') + ': ' + this.resultsUnderwayTPPer;
				}
			}
			navigator.clipboard.writeText(txt);
			this.showNotice(t('copied_to_clipboard'));
		},
		onclickScreenShot: async function(e) {
			let includeFleet = !!e.altKey;
			let renderHtml = await COMMON.loadSimulatorImageRenderer();
			let results = this.$refs.divResults;
			const backgroundColor=getComputedStyle(document.body).getPropertyValue('--ui-panel').trim();
			let canvas=await renderHtml(results,{
				backgroundColor,windowWidth:Math.max(window.innerWidth,1440),
				onclone:clone=>clone.documentElement.classList.add('p3-export'),
			});
			
			if (includeFleet) {
				let canvasStats = canvas;
				let rectBase = document.querySelector('#divResults').getBoundingClientRect();
				let offsetX = 20 + Array.from(document.querySelectorAll('div.divResultColsWrap')).map(e => {
					let divs = Array.from(e.querySelectorAll('div.resultCol'));
					let rect = divs[divs.length-1].getBoundingClientRect();
					return rect.x + rect.width - rectBase.x;
				}).reduce((a,b) => Math.max(a,b),0);
				let offsetY = document.querySelector('div.divResultColsWrap').getBoundingClientRect().y - rectBase.y;
				if (matchMedia('(max-width: 1000px)').matches) {
					offsetX=0;offsetY=canvasStats.height+10;
				}
				
				let hasWait = false;
				if (this.combinedEditorAvailable && (!this.showCombinedEditor || !COMMON.global.fleetEditorGetOpenFleet())) {
					this.editCombined(true);
					hasWait = true;
				} else if (!this.showCombinedEditor && (!COMMON.global.fleetEditorGetOpenFleet() || this.editingFleet.id !== this.deployment.main)) {
					this.editPoolFleet(this.deployment.main);
					hasWait = true;
				}
				let includeLBAS = this.battles.some(battle => battle.lbasWaves.some(a=>a));
				if (includeLBAS && !this.lbExpanded) {
					this.lbExpanded = true;
					hasWait = true;
				}
				if (hasWait) {
					await new Promise(res => setTimeout(() => res(),500));
				}
				
				let canvasFleet = await COMMON.global.fleetEditorGetCanvas();
				let canvasFleetWidth = canvasFleet.width, canvasFleetHeight = canvasFleet.height;
				let canvasLBAS = null;
				if (includeLBAS) {
					canvasLBAS = await this.$refs.lbasEditor.screenshotGetCanvas();
					canvasFleetWidth = Math.max(canvasFleet.width,canvasLBAS.width);
					canvasFleetHeight = canvasFleet.height + canvasLBAS.height + 10;
				}
				
				canvas = document.createElement('canvas');
				canvas.width = Math.max(canvasStats.width, canvasFleetWidth + offsetX);
				canvas.height = Math.max(canvasStats.height, canvasFleetHeight + offsetY);
				let ctx = canvas.getContext('2d');
				ctx.fillStyle = backgroundColor;
				ctx.fillRect(0,0,canvas.width,canvas.height);
				ctx.drawImage(canvasStats,0,0);
				ctx.drawImage(canvasFleet,offsetX,offsetY);
				if (includeLBAS) {
					ctx.drawImage(canvasLBAS,offsetX,offsetY+canvasFleet.height+10);
				}
			}
			
			void COMMON.copyCanvasToClipboard(canvas).then(copied => {
				if (copied) this.showNotice(this.$i18n.t('copied_to_clipboard'));
			});
			
			let filename = 'KanColle_Sortie_Simulator_Statistics_' + (new Date).toISOString().slice(0,19).replace(/:/g,'-') + '.png';
			await COMMON.downloadCanvas(canvas,filename);
		},
		
		onclickDeckbuilder: function() {
			UI_DECKBUILDERIMPORTER.doOpen();
		},
		
		onclickBonusImporter: function() {
			UI_BONUSIMPORTER.doOpen();
		},
		onclickAutoBonus: function() {
			UI_AUTOBONUS.doOpen(this.autoBonus);
		},
		
		onclickBackup: function() {
			UI_BACKUP.doOpen();
		},
		
		initSimImport: function(dataInput) {
			let style = document.createElement('style');
			style.innerText = '#divMain > *, #divOther { display: none; }';
			document.head.appendChild(style);
			this.canSim = false;
			this.showProgress = true;
			this.results.isFromImport = true;
			this.runStatsForSelection(dataInput);
		},
		
		onclickSetFCF: function() {
			UI_FCFSETTINGS.doOpen(this.settingsFCF);
		},
		onclickSetRetreat: function() {
			UI_RETREATSETTINGS.doOpen();
		},
		onclickSetBucket: function() {
			UI_BUCKETSETTINGS.doOpen();
		},
		
		onclickNavButton: function(ref,idx) {
			let e = this.$refs[ref];
			if (idx != null) e = this.$refs[ref][idx];
			const role = ({ divPlayerMainScroll:'main',divPlayerSupportNScroll:'normalSupport',divPlayerSupportBScroll:'bossSupport' })[ref];
			if (role && this.deployment[role]) this.editPoolFleet(this.deployment[role]);
			e?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
		},
		onclickNavSim: function() {
			this.$refs.divSimulationScroll.scrollIntoView();
			this.onclickGo();
		},
		
		
		getNelsonTouchFormula: function() {
			if (FLEET_MODEL.shipIsEmpty(this.fleetFMain.ships[0]) || FLEET_MODEL.shipIsEmpty(this.fleetFMain.ships[2]) || FLEET_MODEL.shipIsEmpty(this.fleetFMain.ships[4])) return 0;
			let rate = 25;
			rate += 1.1*Math.sqrt(this.fleetFMain.ships[0].level) + 1.4*Math.sqrt(this.fleetFMain.ships[0].statsBase.luk);
			rate += Math.sqrt(this.fleetFMain.ships[2].level);
			rate += Math.sqrt(this.fleetFMain.ships[4].level);
			return Math.max(0, Math.min(100, Math.floor(rate)));
		},
		getNagatoSpecialFormula: function() {
			if (FLEET_MODEL.shipIsEmpty(this.fleetFMain.ships[0]) || FLEET_MODEL.shipIsEmpty(this.fleetFMain.ships[1])) return 0;
			let rate = 25;
			rate += Math.sqrt(this.fleetFMain.ships[0].level) + 1.5*Math.sqrt(this.fleetFMain.ships[0].statsBase.luk);
			rate += Math.sqrt(this.fleetFMain.ships[1].level) + 1.5*Math.sqrt(this.fleetFMain.ships[1].statsBase.luk);
			return Math.max(0, Math.min(100, Math.floor(rate)));
		},
		getKongouSpecialFormula: function() {
			let shipsF = this.fleetFMain.type > 0 && this.fleetFMain.type != 7 && this.fleetFMain.shipsEscort ? this.fleetFMain.shipsEscort : this.fleetFMain.ships;
			if (FLEET_MODEL.shipIsEmpty(shipsF[0]) || FLEET_MODEL.shipIsEmpty(shipsF[1])) return 0;
			let rate = -33;
			rate += 3.5*Math.sqrt(shipsF[0].level) + 1.1*Math.sqrt(shipsF[0].statsBase.luk);
			rate += 3.5*Math.sqrt(shipsF[1].level) + 1.1*Math.sqrt(shipsF[1].statsBase.luk);
			if (shipsF[0].mstId == 591) {
				if (shipsF[0].equips.find(eq => eq.mstId && [12,13,93].includes(EQDATA[eq.mstId].type) && EQDATA[eq.mstId].LOS >= 8)) rate += 30;
				if (shipsF[0].equips.find(eq => eq.mstId && [42].includes(EQDATA[eq.mstId].type))) rate += 10;
			} else if (shipsF[0].mstId == 592) {
				if (shipsF[0].equips.find(eq => eq.mstId && [12,13,93].includes(EQDATA[eq.mstId].type) && EQDATA[eq.mstId].LOS >= 8)) rate += 10;
				if (shipsF[0].equips.find(eq => eq.mstId && [42].includes(EQDATA[eq.mstId].type))) rate += 30;
			} else if (shipsF[0].mstId == 593) {
				if (shipsF[0].equips.find(eq => eq.mstId && [12,13,93].includes(EQDATA[eq.mstId].type) && EQDATA[eq.mstId].LOS >= 8)) rate += 15;
			} else if (shipsF[0].mstId == 954) {
				if (shipsF[0].equips.find(eq => eq.mstId && [12,13,93].includes(EQDATA[eq.mstId].type) && EQDATA[eq.mstId].LOS >= 8)) rate += 20;
			}
			return Math.max(0, Math.min(100, Math.floor(rate)));
		},
		getYamatoSpecial2Formula: function() {
			if (FLEET_MODEL.shipIsEmpty(this.fleetFMain.ships[0]) || FLEET_MODEL.shipIsEmpty(this.fleetFMain.ships[1])) return 0;
			let rate = 33;
			rate += Math.sqrt(this.fleetFMain.ships[0].level) + 1.25*Math.sqrt(this.fleetFMain.ships[0].statsBase.luk);
			rate += Math.sqrt(this.fleetFMain.ships[1].level) + 1.25*Math.sqrt(this.fleetFMain.ships[1].statsBase.luk);
			if ([911,916].includes(this.fleetFMain.ships[1].mstId)) rate += 4;
			if ([143,148,546].includes(this.fleetFMain.ships[1].mstId)) rate += 7;
			if (this.fleetFMain.ships[0].equips.find(eq => eq.mstId && [12,13,93].includes(EQDATA[eq.mstId].type) && EQDATA[eq.mstId].ACC >= 8)) rate += 10;
			if (this.fleetFMain.ships[1].equips.find(eq => eq.mstId && [12,13,93].includes(EQDATA[eq.mstId].type) && EQDATA[eq.mstId].ACC >= 8)) rate += 10;
			return Math.max(0, Math.min(100, Math.floor(rate)));
		},
		
		getNelsonTouchFormulaJervis: function() {
			if (FLEET_MODEL.shipIsEmpty(this.fleetFMain.ships[0]) || FLEET_MODEL.shipIsEmpty(this.fleetFMain.ships[2]) || FLEET_MODEL.shipIsEmpty(this.fleetFMain.ships[4])) return 0;
			let rate = 12;
			rate += 2*Math.sqrt(this.fleetFMain.ships[0].level) + Math.sqrt(this.fleetFMain.ships[0].statsBase.luk);
			rate += Math.sqrt(this.fleetFMain.ships[2].level) + .5*Math.sqrt(this.fleetFMain.ships[2].statsBase.luk);
			rate += Math.sqrt(this.fleetFMain.ships[4].level) + .5*Math.sqrt(this.fleetFMain.ships[4].statsBase.luk);
			return Math.max(0, Math.min(100, Math.floor(rate)));
		},
		getNagatoSpecialFormulaJervis: function() {
			if (FLEET_MODEL.shipIsEmpty(this.fleetFMain.ships[0]) || FLEET_MODEL.shipIsEmpty(this.fleetFMain.ships[1])) return 0;
			let rate = 30;
			rate += Math.sqrt(this.fleetFMain.ships[0].level) + 1.2*Math.sqrt(this.fleetFMain.ships[0].statsBase.luk);
			rate += Math.sqrt(this.fleetFMain.ships[1].level) + 1.2*Math.sqrt(this.fleetFMain.ships[1].statsBase.luk);
			return Math.max(0, Math.min(100, Math.floor(rate)));
		},
		getKongouSpecialFormulaJervis: function() {
			if (FLEET_MODEL.shipIsEmpty(this.fleetFMain.ships[0]) || FLEET_MODEL.shipIsEmpty(this.fleetFMain.ships[1])) return 0;
			let rate = -55;
			rate += 6*Math.sqrt(this.fleetFMain.ships[0].level) + 1.2*Math.sqrt(this.fleetFMain.ships[0].statsBase.luk);
			rate += 3*Math.sqrt(this.fleetFMain.ships[1].level) + .6*Math.sqrt(this.fleetFMain.ships[1].statsBase.luk);
			if (this.fleetFMain.ships[0].mstId == 591) {
				if (this.fleetFMain.ships[0].equips.find(eq => eq.mstId && [12,13,93].includes(EQDATA[eq.mstId].type) && EQDATA[eq.mstId].LOS >= 8)) rate += 31;
				if (this.fleetFMain.ships[0].equips.find(eq => eq.mstId && [42].includes(EQDATA[eq.mstId].type))) rate += 10;
			} else if (this.fleetFMain.ships[0].mstId == 592) {
				if (this.fleetFMain.ships[0].equips.find(eq => eq.mstId && [12,13,93].includes(EQDATA[eq.mstId].type) && EQDATA[eq.mstId].LOS >= 8)) rate += 10;
				if (this.fleetFMain.ships[0].equips.find(eq => eq.mstId && [42].includes(EQDATA[eq.mstId].type))) rate += 31;
			} else if (this.fleetFMain.ships[0].mstId == 593) {
				if (this.fleetFMain.ships[0].equips.find(eq => eq.mstId && [12,13,93].includes(EQDATA[eq.mstId].type) && EQDATA[eq.mstId].LOS >= 8)) rate += 16;
			} else if (this.fleetFMain.ships[0].mstId == 954) {
				if (this.fleetFMain.ships[0].equips.find(eq => eq.mstId && [12,13,93].includes(EQDATA[eq.mstId].type) && EQDATA[eq.mstId].LOS >= 8)) rate += 21;
			}
			return Math.max(0, Math.min(100, Math.floor(rate)));
		},
		getYamatoSpecial2FormulaJervis: function() {
			if (FLEET_MODEL.shipIsEmpty(this.fleetFMain.ships[0]) || FLEET_MODEL.shipIsEmpty(this.fleetFMain.ships[1])) return 0;
			let rate = 35;
			rate += Math.sqrt(this.fleetFMain.ships[0].level) + Math.sqrt(this.fleetFMain.ships[0].statsBase.luk);
			rate += Math.sqrt(this.fleetFMain.ships[1].level) + Math.sqrt(this.fleetFMain.ships[1].statsBase.luk);
			if ([911,916].includes(this.fleetFMain.ships[0].mstId)) rate += 2;
			if (SHIPDATA[this.fleetFMain.ships[1].mstId].sclass == 37) rate += 5;
			if (this.fleetFMain.ships[0].equips.find(eq => eq.mstId && [12,13,93].includes(EQDATA[eq.mstId].type) && EQDATA[eq.mstId].LOS >= 5)) rate += 10;
			if (this.fleetFMain.ships[1].equips.find(eq => eq.mstId && [12,13,93].includes(EQDATA[eq.mstId].type) && EQDATA[eq.mstId].LOS >= 5)) rate += 10;
			return Math.max(0, Math.min(100, Math.floor(rate)));
		},
		
		onclickFFSetLuck: function(val) {
			if (val === null) return;
			for (let comp of this.fleetsFFriend) {
				for (let ship of comp.fleet.ships) {
					if (FLEET_MODEL.shipIsEmpty(ship)) continue;
					let luckMin = SHIPDATA[ship.mstId].LUK, luckMax = SHIPDATA[ship.mstId].LUKmax || SHIPDATA[ship.mstId].LUK;
					ship.statsBase.luk = val == 'min' ? luckMin : val == 'max' ? luckMax : Math.max(luckMin,Math.min(luckMax,+val));
				}
			}
		},
	},
}).component('vbattle',{
	props: ['battle','candelete','isboss'],
	data: () => ({
		
	}),
	mounted: function() {
		
	},
	computed: {
		hasNB: function() {
			return this.battle.nodeType == CONST.NODE_NORMAL || this.battle.nodeType == CONST.NODE_AIR;
		},
		isImpOnly: function() {
			return this.battle.enemyComps.find(comp => comp.fleet.ships.find(ship => !FLEET_MODEL.shipIsEmpty(ship))) && !this.battle.enemyComps.find(comp => comp.fleet.ships.find(ship => !FLEET_MODEL.shipIsEmpty(ship) && !SHIPDATA[ship.mstId].isPT));
		},
		isSubstrike: function() {
			return this.battle.enemyComps.find(comp => comp.fleet.ships.find(ship => ship.isFaraway));
		},
		battleClass: function() {
			if (this.battle.nodeType==CONST.NODE_NORMAL) {
				if (this.isSubstrike) {
					return 'substrike';
				}
				if (this.isImpOnly) {
					return 'imp';
				}
				if (this.battle.subOnly) {
					return 'sub';
				}
			}
			return {
				normal: this.battle.nodeType==CONST.NODE_NORMAL,
				night: this.battle.nodeType==CONST.NODE_NIGHT,
				raid: this.battle.nodeType==CONST.NODE_RAID,
				air: this.battle.nodeType==CONST.NODE_AIR,
			};
		},
		hasCombinedFormations: function() {
			return this.battle.nodeType != CONST.NODE_NIGHT && UI_MAIN.fleetFMain.combined;
		},
	},
	methods: {
		hasBonusMain: function() {
			for (let key of ['ships','shipsEscort']) {
				if (UI_MAIN.fleetFMain[key] && UI_MAIN.fleetFMain[key].find(ship => !FLEET_MODEL.shipIsEmpty(ship) && ((ship.bonusByNode[this.battle.id] && Object.values(ship.bonusByNode[this.battle.id]).find(v => v))) || this.getShipHasPlaneBonus(ship))) return true;
			}
			return false;
		},
		hasBonusLBAS: function() {
			return false;
		},
		hasBonusFF: function() {
			return false;
		},
		hasSpecialAttack: function() {
			return COMMON.checkSpecialAttackUI(UI_MAIN,this.battle.formation);
		},
		getShipHasPlaneBonus: function(ship) {
			return !!(ship.equips && ship.equips.find(equip => equip.bonusByNode && equip.bonusByNode[this.battle.id] && equip.bonusByNode[this.battle.id].bonusGroups));
		},
		
		onclickDeleteBattle: function() {
			UI_MAIN.deleteBattle(this.battle.ind,this.$refs.comps);
		},
		onclickSetBonus: function() {
			UI_BONUSEDITOR.doOpen(this.battle.id,this.battle.ind == UI_MAIN.battles.length-1);
		},
		onclickImportBonus: function() {
			UI_BONUSIMPORTER.doOpen(this.battle.id);
		},
		
		onchangeLbasWaves: function(ind) {
			COMMON.BONUS_MANAGER.applyAutoLBAS(ind);
		},
		
		addBranch: function() {
			if (this.battle.branches.length >= 4) return;
			let others = UI_MAIN.battles.filter(b => b.id != this.battle.id);
			this.battle.branches.push({ targetId: others.length ? others[0].id : this.battle.id, rate: 0 });
		},
		deleteBranch: function(ind) {
			this.battle.branches.splice(ind,1);
		},
		branchTargetOptions: function() {
			let opts = UI_MAIN.battles.filter(b => b.id != this.battle.id).map(b => ({ id: b.id, label: this.$t('node_n',[UI_MAIN.battles.indexOf(b)+1]) }));
			for (let s of (UI_MAIN.startRoute.strays || [])) opts.push({ id: s.id, label: UI_MAIN.routeNodeLabel(s.id) });
			return opts;
		},
		branchRateTotal: function() {
			return this.battle.branches.reduce((a,br) => a+(+br.rate||0),0);
		},
	},
	watch: {
		hasCombinedFormations: function() {
			if (this.hasCombinedFormations) {
				if (this.battle.formation < 10) this.battle.formation = CONST.formationCombinedDefault;
			} else {
				if (this.battle.formation > 10) this.battle.formation = CONST.formationSingleDefault;
			}
		},
	},
	template: document.getElementById('tmpBattle')
}).component('vfleetcomps',{
	props: ['comps','fleetname','canimportkcnav','isfriendfleet'],
	data: () => ({
		
	}),
	computed: {
		canAddComp: function() {
			return this.comps.length < CONST.numCompMax;
		},
	},
	methods: {
		getCompPercent: function(comp) {
			let total = this.comps.reduce((a,b) => a + Math.max(0,b.rate),0);
			if (total <= 0) return Math.round(100/this.comps.length);
			return Math.round(100*Math.max(0,comp.rate)/total);
		},
		
		onclickAddComp: function() {
			UI_MAIN.addNewComp(this.comps);
		},
		onclickRemoveComp: function(battle) {
			UI_MAIN.deleteComp(this.comps,this.$refs['comp'+this.comps.length][0]);
		},
		onclickImportKCNav: function() {
			UI_KCNAVCOMPIMPORTER.doOpen(this.comps,this.isfriendfleet);
		},
	},
	template: document.getElementById('tmpFleetComps')
}).component('vfleet',CMP_FLEET).component('vlbaseditor',CMP_LBASEDITOR).component('vmodal',COMMON.CMP_MODAL).use(COMMON.i18n).mount('#divMain');




var UI_BONUSEDITOR = Vue.createApp({
	data: () => ({
		active: false,
		shipGroups: [],
		nodeId: 0,
		isBossNode: false,
		showOutdated: false,
	}),
	methods: {
		doOpen: function(nodeId,isBossNode) {
			this.active = true;
			this.nodeId = nodeId;
			this.isBossNode = isBossNode;
			this.shipGroups = [];
			this.shipGroups.push(UI_MAIN.fleetFMain.ships.filter(ship => !FLEET_MODEL.shipIsEmpty(ship)));
			if (UI_MAIN.fleetFMain.shipsEscort && UI_MAIN.fleetFMain.combined) this.shipGroups.push(UI_MAIN.fleetFMain.shipsEscort.filter(ship => !FLEET_MODEL.shipIsEmpty(ship)));
			for (let ships of this.shipGroups) {
				for (let ship of ships) {
					if (!ship.mstId) continue;
					if (!ship.bonusByNode[nodeId]) ship.bonusByNode[nodeId] = {};
				}
			}
			this.showOutdated = UI_MAIN.showOutdated;
		},
		doClose: function() {
			this.active = false;
		},
		
		getShipHasPlane: function(ship) {
			return !!ship.equips.find(equip => equip.mstId && EQTDATA[EQDATA[equip.mstId].type].isPlane);
		},
		getShipHasPlaneBonus: function(ship) {
			return !!ship.equips.find(equip => equip.bonusByNode && equip.bonusByNode[this.nodeId] && equip.bonusByNode[this.nodeId].bonusGroups);
		},
		getShipHasPlaneBonusMapwide: function(ship) {
			if (this.getShipHasPlaneBonus(ship)) return false;
			return !!ship.equips.find(equip => equip.bonusGroups);
		},
		onclickPlaneBonus: function(ship) {
			if (!this.getShipHasPlane(ship)) return;
			COMMON.global.fleetEditorOpenPlaneBonus(ship,this.nodeId);
		},
	},
}).component('vmodal',COMMON.CMP_MODAL).use(COMMON.i18n).mount('#divBonusEditor');


var UI_DECKBUILDERIMPORTER = Vue.createApp({
	data: () => ({
		active: false,
		textImport: '',
		importError: '',
		textExport: '',
		importMain: true,
		importSupportN: true,
		importSupportB: true,
		importLBAS: true,
		fleetNumMain: 11,
		fleetNumSupportN: 3,
		fleetNumSupportB: 4,
	}),
	methods: {
		doOpen: function() {
			this.active = true;
			let dataDb = this.getDataDb();
			this.textExport = JSON.stringify(dataDb);
		},
		
		getDataDb: function() {
			const fleets = WORKSPACE.resolve(UI_MAIN);
			let dataDb = CONVERT.saveToDeckbuilderFleet(CONVERT.uiToSaveFleet(fleets.fleetFMain));
			if (UI_MAIN.useSupportN) dataDb.f3 = CONVERT.saveToDeckbuilderFleet(CONVERT.uiToSaveFleet(fleets.fleetFSupportN)).f1;
			if (UI_MAIN.useSupportB) dataDb.f4 = CONVERT.saveToDeckbuilderFleet(CONVERT.uiToSaveFleet(fleets.fleetFSupportB)).f1;
			if (UI_MAIN.fleetFMain.type == CONST.SF) {
				dataDb.f2 = dataDb.f3;
				dataDb.f3 = dataDb.f1;
			}
			let dataDbLBAS = CONVERT.saveToDeckbuilderLBAS(CONVERT.uiToSaveLBAS(UI_MAIN.landBases));
			for (let key in dataDbLBAS) {
				dataDb[key] = dataDb[key] || dataDbLBAS[key];
			}
			return dataDb;
		},
		onclickImport: function() {
			if (!this.textImport || !UI_MAIN.canSim) return;
			this.importError="";
			const previousText=UI_MAIN.deckText;
			UI_MAIN.deckText=this.textImport;
			UI_MAIN.prepareDeckBuilder();
			UI_MAIN.deckText=previousText;
			if (!UI_MAIN.deckPlan) {
				this.importError=UI_MAIN.deckError;
				UI_MAIN.deckError="";
				return;
			}
			const plan=UI_MAIN.deckPlan;
			plan.legacy=true;
			const source=plan.rows;
			const main=+this.fleetNumMain;
			const requested=[];
			if (this.importMain) requested.push([main>10?1:main,'main']);
			if (this.importMain&&main>10) requested.push([2,'escort']);
			if (this.importSupportN) requested.push([+this.fleetNumSupportN,'normalSupport']);
			if (this.importSupportB) requested.push([+this.fleetNumSupportB,'bossSupport']);
			if(main>10 && plan.type===0)requested.forEach(pair=>{if(pair[1]==='escort')pair[1]='';});
			plan.rows=requested.flatMap(([number,role])=>{
				const row=source.find(candidate=>candidate.index===number);
				if (!row) return [];
				return [{...row,key:row.key+'-'+role,role,target:UI_MAIN.deployment[role] || row.target}];
			});
			if (this.importMain && main<=4 && !source.some(row=>row.key==='f1')) plan.type=plan.rows.find(row=>row.role==='main')?.fleet.type ?? UI_MAIN.deployment.type;
			plan.importBases=!!plan.bases&&this.importLBAS;
			if (!plan.rows.length&&!plan.importBases&&!plan.route) {
				this.importError=this.$t('p21_unsupported_or_invalid_deckbuilder_data');
				UI_MAIN.deckPlan=null;
				return;
			}
			this.active=false;
		},

		onclickExport: function() {
			let dataDb = this.getDataDb();
			this.textExport = JSON.stringify(dataDb);
			setTimeout(() => this.$refs.textExport.select());
		},
		onclickOpenDb: function() {
			if (SORTIE_RELEASE.blockExternal()) return;
			let dataDb = this.getDataDb();
			window.open(CONST.urlDeckbuilder + encodeURI(JSON.stringify(dataDb)));
		},
		onclickOpenLBASSim: function() {
			if (SORTIE_RELEASE.blockExternal()) return;
			let dataDb = this.getDataDb();
			window.open(CONST.urlLBASSim + encodeURI(JSON.stringify(dataDb)));
		},
		onclickOpenJervis: function() {
			if (SORTIE_RELEASE.blockExternal()) return;
			let dataDb = this.getDataDb();
			window.open(CONST.urlJervis + encodeURI(JSON.stringify(dataDb)));
		},
		onclickOpenCompassSim: function() {
			if (SORTIE_RELEASE.blockExternal()) return;
			let dataDb = this.getDataDb();
			window.open(CONST.urlCompassSim + encodeURI(JSON.stringify(dataDb)));
		},
		onclickSelectAll: function(event) {
			event.target.select();
		},
		
		oninputTextImport: function() {
			if (!this.textImport) return;
			let m = this.textImport.match(/"t":\s*(\d),/);
			if (m && [0,1,2,3].includes(+m[1])) {
				this.fleetNumMain = +m[1] == 0 ? 1 : 10 + +m[1];
			}
		},
	},
}).component('vmodal',COMMON.CMP_MODAL).use(COMMON.i18n).mount('#divDeckbuilderImporter');


var UI_KCNAVCOMPIMPORTER = Vue.createApp({
	data: () => ({
		active: false,
		canClose: true,
		showNoData: false,
		showError: false,
		showTimeout: false,
		txtLoading: '',
		comps: null,
		isFriendFleet: false,
		
		world: null,
		mapnum: null,
		edges: null,
		gaugeNum: null,
		gaugeHPMin: null,
		gaugeHPMax: null,
		diff: 0,
		hqMin: null,
		hqMax: null,
		ffSkipSame: true,
		ffStrong: true,
		dateStart: null,
		dateEnd: null,
		
		selectWorld: 0,
		selectLetter: 0,
		optionsWorld: [],
		optionsLetter: [],
	}),
	mounted: function() {
		let keys = [1,2,3,7,4,5,6].concat(Object.keys(MAPDATA).filter(id => +id > 7 && +id >= CONST.kcnavEventFirst).sort((a,b) => +b-+a));
		for (let id of keys) {
			this.optionsWorld.push({ id: +id, name: MAPDATA[id].name.replace('Event ','') });
		}
	},
	computed: {
		// a clickable minimap, when we happen to have node-coordinate art for this exact map
		// (currently the 33 regular world maps 1-1..7-2); purely a shortcut for filling in
		// world/mapnum/edges below, the actual data always comes live from KCNav on submit
		mapPickerData: function() {
			if (!this.world || !this.mapnum) return null;
			let m = this.world + '-' + this.mapnum;
			let nodeCoords = MAP_NODES[m];
			if (!nodeCoords) return null;
			let markers = Object.keys(nodeCoords).map(letter => {
				let opt = this.optionsLetter.find(o => o.letter == letter);
				return {
					letter: letter,
					xPct: Math.round(1000*nodeCoords[letter][0]/1200)/10,
					yPct: Math.round(1000*nodeCoords[letter][1]/720)/10,
					edges: opt ? opt.edges : null,
				};
			});
			return { img: 'assets/maps/m'+this.world+this.mapnum+'.png', markers: markers };
		},
	},
	methods: {
		doOpen: function(compUI,isFriendFleet) {
			this.active = true;
			this.canClose = true;
			this.showNoData = this.showError = this.showTimeout = false;
			this.comps = compUI;
			this.isFriendFleet = !!isFriendFleet;
		},
		
		onchangeWorldMap: function() {
			this.optionsLetter = [];
			let key = 'World ' + this.world + '-' + this.mapnum;
			if (!EDGES[key]) return;
			let letterToEdges = {};
			for (let edgeId in EDGES[key]) {
				let letter = EDGES[key][edgeId][1];
				if (letter.indexOf('Start') == 0) continue;
				if (!letterToEdges[letter]) letterToEdges[letter] = [];
				letterToEdges[letter].push(edgeId);
			}
			for (let letter of Object.keys(letterToEdges).sort()) {
				this.optionsLetter.push({ letter: letter, edges: letterToEdges[letter].join(',') });
			}
		},
		onchangeSelectWorld: function() {
			if (this.selectWorld) {
				this.world = this.selectWorld;
				this.onchangeWorldMap();
			}
			this.selectWorld = 0;
		},
		onchangeSelectLetter: function() {
			if (this.selectLetter) {
				this.edges = this.selectLetter;
			}
			this.selectLetter = 0;
		},
		onclickMapNode: function(marker) {
			if (!marker.edges) return;
			this.edges = marker.edges;
		},
		
		onclickLoad: function() {
			if (!this.canClose || (!SORTIE_RELEASE.hosted && SORTIE_RELEASE.blockExternal())) return;
			this.showNoData = this.showError = this.showTimeout = false;
			if (!this.world) {
				this.$refs.inputWorld.focus();
				return;
			}
			if (!this.mapnum) {
				this.$refs.inputMapnum.focus();
				return;
			}
			if (!this.edges || !this.edges.match(/^[0-9,]+$/g)) {
				this.$refs.inputEdges.focus();
				return;
			}
			this.canClose = false;
			
			let url = this.isFriendFleet ? CONST.urlKCNavFriendFleets : CONST.urlKCNavEnemyComps;
			url = url.replace('{maps}',this.world + '-' + this.mapnum);
			url = url.replace('{edges}',this.edges);
			if (!this.isFriendFleet) {
				url += '?start=' + (this.dateStart ? this.dateStart : +this.world < 10 ? CONST.kcnavDateStart : '');
				if (this.dateEnd != null && this.dateEnd !== '') url += '&end=' + this.dateEnd;
				if (this.gaugeHPMin != null && this.gaugeHPMin !== '' && this.gaugeHPMin != 0) url += '&minGaugeLevel=' + this.gaugeHPMin;
				if (this.gaugeHPMax != null && this.gaugeHPMax !== '' && this.gaugeHPMax != 99999) url += '&maxGaugeLevel=' + this.gaugeHPMax;
				if (this.gaugeNum != null && this.gaugeNum !== '' && this.gaugeNum != 1) url += '&minGauge=' + this.gaugeNum;
				if (this.gaugeNum != null && this.gaugeNum !== '' && this.gaugeNum != 5) url += '&maxGauge=' + this.gaugeNum;
				if (this.diff && +this.world > 10) url += '&difficulty=' + this.diff;
				if (this.hqMin) url += '&minHqLevel=' + this.hqMin;
				if (this.hqMax) url += '&maxHqLevel=' + this.hqMax;
			} else {
				url += '?start=' + (this.dateStart ? this.dateStart : '');
				if (this.dateEnd != null && this.dateEnd !== '') url += '&end=' + this.dateEnd;
			}
			// if (+this.world < 10) {
				// let d = new Date();
				// d.setDate(d.getDate() - CONST.kcnavDaysMax);
				// url += '&start=' + d.toISOString().split('T')[0];
			// }
			console.log(url);
			
			this.txtLoading = ' •';
			this.updateLoading();
			
			let xhr = new XMLHttpRequest();
			xhr.open('GET',url);
			xhr.timeout = 30000;
			xhr.ontimeout = () => { this.txtLoading = ''; this.canClose = true; this.showTimeout = true; };
			xhr.onload = function() {
				this.txtLoading = '';
				this.canClose = true;
				if (xhr.status >= 500 && xhr.status < 600) {
					this.showTimeout = true;
					return;
				}
				if (xhr.status !== 200) { this.showError = true; return; }
				let compsNav;
				try {
					compsNav = JSON.parse(xhr.response);
				} catch (e) {
					console.error(e);
					this.showError = true;
					return;
				}
				console.log(compsNav);
				if (!compsNav?.result) {
					this.showError = true;
					return;
				}
				if (!compsNav.result.entries || compsNav.result.entries.length <= 0) {
					this.showNoData = true;
					return;
				}
				COMMON.global.fleetEditorMoveTemp();
				if (this.isFriendFleet) {
					compsNav.result.entries = compsNav.result.entries.filter(entry => !!entry.requestType == !!this.ffStrong);
					if (this.ffSkipSame) {
						let idsMain = UI_MAIN.fleetFMain.ships.filter(ship => !FLEET_MODEL.shipIsEmpty(ship)).map(ship => ship.mstId);
						if (UI_MAIN.fleetFMain.combined) idsMain = idsMain.concat(UI_MAIN.fleetFMain.shipsEscort.filter(ship => !FLEET_MODEL.shipIsEmpty(ship)).map(ship => ship.mstId));
						let idsAll = {};
						for (let idMain of idsMain) {
							let id = window.getBaseId(idMain);
							do {
								idsAll[id] = 1;
								id = SHIPDATA[id].next;
							} while (id && !idsAll[id]);
						}
						compsNav.result.entries = compsNav.result.entries.filter(entry => !entry.fleet.map(ship => ship.id).find(id => idsAll[id]));
					}
				}
				let compsSave = CONVERT.kcnavToSaveComps(compsNav.result);
				
				if (this.isFriendFleet) {
					let improveSpecial = COMMON.friendFleetImproveSpecial[this.world + '-' + this.mapnum];
					if (improveSpecial) {
						let compSaveByKey = {};
						for (let compSave of compsSave) {
							let key = compSave.fleet.ships.map(ship => ship.mstId).join(',');
							compSaveByKey[key] = compSave;
							compSave.rate = 0;
						}
						let rateLeft = 1;
						for (let item of improveSpecial) {
							let key = item.ships.map(ship => ship.id).join(',');
							let compSave = compSaveByKey[key];
							if (!compSave) continue;
							for (let i=0; i<item.ships.length; i++) {
								let shipSave = compSave.fleet.ships[i];
								for (let j=0; j<item.ships[i].improvement.length; j++) {
									shipSave.equips[j].level = item.ships[i].improvement[j];
								}
							}
							compSave.rate = Math.round(10*item.rate*rateLeft) || 1;
							rateLeft *= (1-item.rate/100);
						}
					}
				}
				
				if (!compsSave.length) { this.showNoData = true; return; }
				compsSave.sort((a,b) => b.rate - a.rate);
				for (let i=this.comps.length; i>compsSave.length; i--) UI_MAIN.deleteComp(this.comps);
				for (let comp of this.comps) comp.fleet = FLEET_MODEL.getBlankFleet(comp.fleet);
				for (let i=this.comps.length; i<compsSave.length; i++) UI_MAIN.addNewComp(this.comps);
				CONVERT.loadSaveComps(compsSave,this.comps,true);
				this.active = false;
			}.bind(this);
			xhr.onerror = function() {
				this.txtLoading = '';
				this.canClose = true;
				this.showError = true;
			}.bind(this);
			xhr.send();
		},
		
		updateLoading: function() {
			setTimeout(function() {
				if (!this.txtLoading) return;
				this.txtLoading += ' •';
				if (this.txtLoading.length > 6) this.txtLoading = ' •';
				this.updateLoading();
			}.bind(this),500);
		},
	},
}).component('vmodal',COMMON.CMP_MODAL).use(COMMON.i18n).mount('#divKCNavCompImporter');


var UI_BONUSIMPORTER = Vue.createApp({
	data: () => ({
		active: false,
		canClose: true,
		showNoData: false,
		showError: false,
		showTimeout: false,
		showNoMatches: false,
		txtLoading: '',
		
		world: null,
		mapnum: null,
		letter: null,
		
		selectWorld: 0,
		selectLetter: 0,
		optionsWorld: [],
		optionsLetter: [],
		
		forNode: null,
		includeMain: true,
		includeFF: true,
		fromDebuffed: false,
		fromFF: false,
		fromBoss: false,
		bonusData: [],
	}),
	mounted: function() {
		let keys = [1,2,3,7,4,5,6].concat(Object.keys(MAPDATA).filter(id => +id > 7 && +id >= CONST.kcnavEventFirst).sort((a,b) => +a-+b));
		for (let id of keys) {
			this.optionsWorld.push({ id: +id, name: MAPDATA[id].name.replace('Event ','') });
		}
	},
	methods: {
		doOpen: function(forNode) {
			this.active = true;
			this.canClose = true;
			this.showNoData = this.showError = this.showTimeout = this.showNoMatches = false;
			this.forNode = forNode || null;
			this.bonusData = [];
		},
		
		onchangeWorldMap: function() {
			this.optionsLetter = [];
			let key = 'World ' + this.world + '-' + this.mapnum;
			if (!EDGES[key]) return;
			let letterToEdges = {};
			for (let edgeId in EDGES[key]) {
				let letter = EDGES[key][edgeId][1];
				if (letter.indexOf('Start') == 0) continue;
				if (!letterToEdges[letter]) letterToEdges[letter] = [];
				letterToEdges[letter].push(edgeId);
			}
			for (let letter of Object.keys(letterToEdges).sort()) {
				this.optionsLetter.push({ letter: letter, edges: letterToEdges[letter].join(',') });
			}
		},
		onchangeSelectWorld: function() {
			if (this.selectWorld) {
				this.world = this.selectWorld;
				this.onchangeWorldMap();
			}
			this.selectWorld = 0;
		},
		onchangeSelectLetter: function() {
			if (this.selectLetter) {
				this.letter = this.selectLetter;
			}
			this.selectLetter = 0;
		},
		
		onclickLoad: function(source='kcnav') {
			if (SORTIE_RELEASE.blockExternal()) return;
			this.showNoData = this.showError = this.showTimeout = this.showNoMatches = false;
			if (!this.world) {
				this.$refs.inputWorld.focus();
				return;
			}
			if (!this.mapnum) {
				this.$refs.inputMapnum.focus();
				return;
			}
			if (!this.letter) {
				this.$refs.inputNode.focus();
				return;
			}
			this.canClose = false;
			
			let url;
			if (source == 'dewy') {
				url = CONST.urlDewyAbnormalDamage;
				url += '/' + this.world + '-' + this.mapnum;
				url += '/' + this.letter;
				if (this.fromFF) url += '_friendlyfleet';
				if (this.fromDebuffed) url += '_debuffed';
				if (this.fromBoss) url += '_vsboss';
				url += '.json';
			} else {
				url = CONST.urlKCNavAbnormalDamage;
				url += '?map=' + this.world + '-' + this.mapnum;
				url += '&node=' + this.letter;
			}
			
			this.txtLoading = ' •';
			this.updateLoading();
			
			let xhr = new XMLHttpRequest();
			xhr.open('GET',url);
			xhr.onload = function() {
				this.txtLoading = '';
				this.canClose = true;
				if (xhr.status >= 500 && xhr.status < 600) {
					this.showTimeout = true;
					return;
				}
				if (xhr.status >= 400 && xhr.status < 500) {
					this.showError = true;
					return;
				}
				let data = JSON.parse(xhr.response), result;
				if (source == 'dewy') {
					if (!Object.keys(data).length) {
						this.showNoData = true;
						return;
					}
					result = [];
					for (let id in data) {
						let obj = { id: +id, count: data[id][2], min: data[id][0], max: data[id][1] };
						if (SHIPDATA[id]) {
							obj.name = SHIPDATA[id].nameJP;
							obj.name_en = SHIPDATA[id].name;
						}
						result.push(obj);
					}
					result.sort((a,b) => b.count - a.count);
				} else {
					if (!data.result || data.result.length <= 0) {
						this.showNoData = true;
						return;
					}
					result = data.result;
				}
				let ids = [];
				if (this.forNode || this.includeMain) {
					ids = ids.concat(UI_MAIN.fleetFMain.ships.filter(ship => !FLEET_MODEL.shipIsEmpty(ship)).map(ship => ship.mstId));
					if (UI_MAIN.fleetFMain.combined) ids = ids.concat(UI_MAIN.fleetFMain.shipsEscort.filter(ship => !FLEET_MODEL.shipIsEmpty(ship)).map(ship => ship.mstId));
				}
				if (!this.forNode && this.includeFF) {
					for (let comp of UI_MAIN.fleetsFFriend) {
						ids = ids.concat(comp.fleet.ships.filter(ship => !FLEET_MODEL.shipIsEmpty(ship)).map(ship => ship.mstId));
					}
				}
				this.bonusData = [];
				for (let obj of result) {
					if (!ids.includes(obj.id)) continue;
					let bonusShip = {
						id: obj.id,
						count: obj.count,
						max: Math.round(1000*obj.max)/1000,
						min: Math.round(1000*obj.min)/1000,
						name: (COMMON.i18n.global.locale == 'en' ? obj.name_en : obj.name),
						value: null,
					};
					this.bonusData.push(bonusShip);
				}
				this.onclickSetAll('avg');
				if (!this.bonusData.length) {
					this.showNoMatches = true;
				}
				
			}.bind(this);
			xhr.onerror = function() {
				this.txtLoading = '';
				this.canClose = true;
				this.showError = true;
			}.bind(this);
			xhr.send();
		},
		
		onclickSetAll: function(type) {
			for (let bonusShip of this.bonusData) {
				let value = type == 'max' ? bonusShip.max : type == 'min' ? bonusShip.min : (bonusShip.max+bonusShip.min)/2;
				bonusShip.value = Math.round(1000*value)/1000;
				if (bonusShip.value < 1.02) bonusShip.value = 1;
			}
		},
		onclickConfirm: function() {
			let idToBonus = {};
			for (let bonusShip of this.bonusData) {
				idToBonus[bonusShip.id] = bonusShip.value;
			}
			let ships = [];
			if (this.forNode || this.includeMain) {
				ships = ships.concat(UI_MAIN.fleetFMain.ships.filter(ship => !FLEET_MODEL.shipIsEmpty(ship)));
				if (UI_MAIN.fleetFMain.combined) ships = ships.concat(UI_MAIN.fleetFMain.shipsEscort.filter(ship => !FLEET_MODEL.shipIsEmpty(ship)));
			}
			if (!this.forNode && this.includeFF) {
				for (let comp of UI_MAIN.fleetsFFriend) {
					ships = ships.concat(comp.fleet.ships.filter(ship => !FLEET_MODEL.shipIsEmpty(ship)));
				}
			}
			if (!this.forNode) COMMON.global.fleetEditorMoveTemp();
			for (let ship of ships) {
				if (!idToBonus[ship.mstId]) continue;
				if (this.forNode) {
					if (!ship.bonusByNode[this.forNode]) ship.bonusByNode[this.forNode] = {};
					ship.bonusByNode[this.forNode].bonusDmg = idToBonus[ship.mstId];
				} else {
					ship.bonusDmg = idToBonus[ship.mstId];
				}
			}
			this.active = false;
		},
		
		updateLoading: function() {
			setTimeout(function() {
				if (!this.txtLoading) return;
				this.txtLoading += ' •';
				if (this.txtLoading.length > 6) this.txtLoading = ' •';
				this.updateLoading();
			}.bind(this),500);
		},
	},
}).component('vmodal',COMMON.CMP_MODAL).use(COMMON.i18n).mount('#divBonusImporter');


var UI_BACKUP = Vue.createApp({
	data: () => ({
		active: false,
		canClose: true,
		isReplayImport: false,
		confirmReset: false,
		showImportError: false,
		importGeneration: 0,
		shareURLLoading: false,
		showShareURLCopied: false,
		showShareURLError: false,
		showShareURLManual: false,
		shareURL: '',
		hosted: SORTIE_RELEASE.hosted,
		canShorten: false, regularLink:'', tinyStatus:'', tinySite:false,
		
		callback: null,
	}),
	methods: {
		doOpen: function(callbackReplayImport) {
			this.tinySite=false; this.canShorten = false; this.regularLink=this.tinyStatus=this.shareURL='';
			if (this.$refs.tinyToken) this.$refs.tinyToken.value = '';
			this.importGeneration++;
			CONVERT.setSimBackupFile(null);
			this.active = true;
			this.confirmReset = false;
			this.showImportError = false;
			this.isReplayImport = false;
			this.canClose = true;
			if (callbackReplayImport) {
				this.isReplayImport = true;
				this.canClose = false;
				this.callback = callbackReplayImport;
			}
			this.shareURLLoading = false;
			this.showShareURLCopied = false;
			this.showShareURLError = false;
			this.showShareURLManual = false;
		},
		
		onclickDownload: function() {
			let data = this.isReplayImport ? SORTIE_RELEASE.storage.sim2 : JSON.stringify(UI_MAIN.uiToSaveWithSlots());
			let save = { data: data, source: CONST.simSaveKey };
			
			let filename = 'KanColle_Sortie_Simulator_Backup_' + (new Date).toISOString().slice(0,10) + '.kcsim';

			let a = window.document.createElement('a');
			a.href = window.URL.createObjectURL(new Blob([LZString.compressToBase64(JSON.stringify(save))], {type: 'application/json'}));
			a.download = filename;
			document.body.appendChild(a);
			a.click();
			document.body.removeChild(a);
		},
		
		onchangeFileBackup: async function(e) {
			const generation = ++this.importGeneration;
			CONVERT.setSimBackupFile(null);
			this.showImportError = false;
			const file = e.target.files[0];
			if (!file) return;
			try {
				const text = await SORTIE_RELEASE.checkFile(file).text();
				if (generation !== this.importGeneration) return;
				const json = await SORTIE_RELEASE.decodeBackup('backup',text);
				if (generation !== this.importGeneration) return;
				const backup = SORTIE_RELEASE.parseImport(json);
				if (backup?.source !== CONST.simSaveKey || !WORKSPACE.validSave(SORTIE_RELEASE.parseImport(backup.data))) {
					throw new Error('Unsupported backup');
				}
				CONVERT.setSimBackupFile(backup);
			} catch {
				if (generation === this.importGeneration) this.showImportError = true;
			}
		},
		
		onclickImportAll: function() {
			let save = CONVERT.getSimBackupFile();
			if (!save || !save.data) {
				this.showImportError = true;
				return;
			}
			try {
				if (!WORKSPACE.validSave(SORTIE_RELEASE.parseImport(save.data))) throw new Error();
				if (!window.confirm(this.$t('p221_restore_confirm'))) return;
				SORTIE_RELEASE.storage.sim2 = save.data;
			} catch {
				this.showImportError=true;
				return;
			}
			COMMON.UI_FILES?.pauseAutoSaveForRestore();
			UI_MAIN.canSave = false;
			SORTIE_RELEASE.storage.removeItem(SIM_SLOT_STORAGE_KEY);
			window.location.reload();
		},
		
		onclickImportPlayer: function() {
			let save = CONVERT.getSimBackupFile();
			if (!save || !save.data) {
				this.showImportError = true;
				return;
			}
			let dataSave;
			let workspace;
			try {
				dataSave=SORTIE_RELEASE.parseImport(save.data);
				if (!WORKSPACE.validSave(dataSave)) throw new Error();
				workspace=dataSave.fleetWorkspace ? WORKSPACE.decode(dataSave.fleetWorkspace) : WORKSPACE.migrate(dataSave);
			} catch {
				this.showImportError=true;
				return;
			}
			if (!window.confirm(this.$t('p221_restore_confirm'))) return;
			COMMON.UI_FILES?.pauseAutoSaveForRestore();
			COMMON.global.fleetEditorMoveTemp();
			UI_MAIN.fleetWorkspace=workspace;
			COMMON.BONUS_MANAGER.applyAutoBonusFleet(UI_MAIN.fleetFMain);
			if (dataSave.landBases) {
				CONVERT.loadSaveLBAS(dataSave.landBases,UI_MAIN.landBases);
			}
			COMMON.global.fleetEditorMoveTemp();
		},
		
		onclickContinue: function() {
			this.canClose = true;
			this.active = false;
			this.callback();
		},
		
		onclickResetAll: function() {
			if (!this.confirmReset) return;
			UI_MAIN.canSave = false;
			SORTIE_RELEASE.storage.sim2 = '';
			SORTIE_RELEASE.storage.removeItem(SIM_SLOT_STORAGE_KEY);
			window.location.reload();
		},
		
		async copyShare() {
            this.showShareURLCopied = await this._copyText(this.shareURL);
        },
        prepareTinySite() {
            if (!this.hosted || this.shareURLLoading) return;
            this.onclickShareURL(null,true);
        },
        createTinyLink() {
            if (!this.hosted || this.shareURLLoading) return;
            const token=this.$refs.tinyToken.value.trim();
            this.$refs.tinyToken.value='';
            if (!token) {
                this.tinyStatus=this.$i18n.locale==='en'?'Enter your TinyURL API token.':'TinyURLのAPIトークンを入力してください。';
                this.$refs.tinyToken.focus();
                return;
            }
            this.onclickShareURL(token);
        },
        shortenShareURL: async function(token) {
            if (!this.hosted || !this.canShorten || !token) return;
            const en=this.$i18n.locale==='en';
            this.tinyStatus=en?'Shortening…':'短縮中…';
            this.shareURLLoading = true;
            this.showShareURLError = false;
            try {
                const response = await fetch('https://api.tinyurl.com/create', {
                    method:'POST', credentials:'omit', redirect:'error', referrerPolicy:'no-referrer',
                    headers:{'Content-Type':'application/json', Authorization:'Bearer ' + token},
                    body:JSON.stringify({url:this.shareURL}), signal:AbortSignal.timeout(15000)
                });
                if (!response.ok) throw new Error();
                const short = new URL((await response.json()).data.tiny_url);
                if (short.origin !== 'https://tinyurl.com' || short.username || short.password || short.pathname==='/' || short.hash || short.search) throw new Error();
                this.shareURL = short.href;
                this.canShorten = false;
                this.showShareURLCopied = await this._copyText(short.href);
                this.tinyStatus=en?'Short link ready.':'短縮URLを作成しました。';
            } catch {
                this.tinySite=true;
                this.tinyStatus=en?'Shortening failed. The regular URL is available.':'短縮できませんでした。通常URLをそのまま使えます。';
                this.showShareURLError = true;
            } finally {
                this.showShareURLManual = true;
                this.shareURLLoading = false;
            }
        },
        // Copy text to the clipboard. The async clipboard API is refused when called long after the click (the fetch below takes time),
		// so fall back to execCommand, and report failure so the URL can be shown for manual copy.
		_copyText: async function(txt) {
			try {
				if (navigator.clipboard && navigator.clipboard.writeText) {
					await navigator.clipboard.writeText(txt);
					return true;
				}
			} catch (e) { console.log(e); }
			try {
				let ta = document.createElement('textarea');
				ta.value = txt;
				ta.setAttribute('readonly','');
				ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
				document.body.appendChild(ta);
				ta.focus();
				ta.select();
				ta.setSelectionRange(0,txt.length);
				let ok = document.execCommand('copy');
				document.body.removeChild(ta);
				return !!ok;
			} catch (e) { console.log(e); }
			return false;
		},
		_shareURLKCRDB: function(strSim,clipPromise) {
			if (SORTIE_RELEASE.blockExternal()) return;
			fetch('https://kcrdb.hitomaru.dev/simulators', {
				method: 'POST',
				headers: {
					'Accept': 'application/json',
					'Content-Type': 'application/json',
					'Data-Origin': 'simulator',
				},
				body: JSON.stringify({ data: strSim }),
			}).then(async(res) => {
				let txt = await res.text();
				if (!res.ok) {
					throw new Error('kcrdb: ' + txt);
				}
				let data = JSON.parse(txt);
				let url = window.location.origin + window.location.pathname.replace(/[^/]*$/,'') + '?s=' + data.id;
				console.log(url);
				this.shareURL = url;
				let copied = false;
				if (clipPromise) {
					// the clipboard write was started inside the click, resolve it with the URL
					clipPromise.resolve(url);
					try { await clipPromise.written; copied = true; } catch (e) { console.log(e); }
				}
				if (!copied) copied = await this._copyText(url);
				this.showShareURLCopied = copied;
				this.showShareURLManual = !copied;
				this.showShareURLError = false;
				this.shareURLLoading = false;
			}).catch(error => {
				console.log(error);
				if (clipPromise) clipPromise.reject(error);
				this.showShareURLCopied = false;
				this.showShareURLManual = false;
				this.showShareURLError = true;
				this.shareURLLoading = false;
			});
		},
		onclickShareURL: function(token,site=false) {
            if (SORTIE_RELEASE.inspection) {
                if(this.shareURLLoading)return;
                const shorten=this.hosted && typeof token==='string' && token.length>0;
				const message = this.$i18n.locale === 'en' ?
					'Create a link that contains this formation and its battle settings? Anyone with the link can read them.' :
					'編成と戦闘設定を含むリンクを作成しますか？ リンクを入手した人は内容を読み取れます。';
				if (!shorten && !window.confirm(message)) return;
                this.tinySite=site===true;
                this.tinyStatus='';
                this.canShorten=false;
                this.shareURLLoading = true;
				this.showShareURLCopied = this.showShareURLManual = this.showShareURLError = false;
				const save = UI_MAIN.uiToSaveWithSlots(true);
				delete save.memo;
				for (const slot of save.simSlotsShare?.slots || []) if (slot?.save) delete slot.save.memo;
				LZMA.compress(JSON.stringify(save),9,bytes => {
					this.shareURLLoading = false;
					if (!bytes || !SORTIE_RELEASE.allowsCompressedLink(bytes)) {
						this.showShareURLError = true;
						return;
					}
					this.canShorten = true;
					this.regularLink = this.shareURL = new URL('simulator.html',window.location.href).href +
						'#backup=' + COMMON.arrayBufferToBase64(bytes);
                    if(shorten)return this.shortenShareURL(token);
                    if(this.tinySite){
                        this.copyShare().then(()=>{
                            if(!this.tinySite)return;
                            const en=this.$i18n.locale==='en';
                            this.tinyStatus=this.showShareURLCopied ? (en?'Regular link copied.':'通常URLをコピーしました。') : (en?'Copy the regular link below.':'下の通常URLをコピーしてください。');
                        });
                    }
                    this.showShareURLManual = true;
				});
				return;
			}
			this.shareURLLoading = true;
			this.showShareURLCopied = false;
			this.showShareURLManual = false;
			this.showShareURLError = false;
			// start a deferred clipboard write right now, while the click's user activation is still valid
			let clipPromise = null;
			try {
				if (window.ClipboardItem && navigator.clipboard && navigator.clipboard.write) {
					clipPromise = {};
					let p = new Promise((resolve,reject) => { clipPromise.resolve = resolve; clipPromise.reject = reject; });
					clipPromise.written = navigator.clipboard.write([new ClipboardItem({ 'text/plain': p.then(u => new Blob([u],{ type: 'text/plain' })) })]);
					clipPromise.written.catch(() => {});
				}
			} catch (e) { console.log(e); clipPromise = null; }
			try {
				LZMA.compress(JSON.stringify(UI_MAIN.uiToSaveWithSlots(true)), 9, (ab) => {
					this._shareURLKCRDB(COMMON.arrayBufferToBase64(ab),clipPromise);
				});
			} catch (e) {
				console.log(e);
				if (clipPromise) clipPromise.reject(e);
				this.showShareURLError = true;
				this.shareURLLoading = false;
			}
		},
	},
}).component('vmodal',COMMON.CMP_MODAL).use(COMMON.i18n).mount('#divSimBackup');


var UI_FCFSETTINGS = Vue.createApp({
	data: () => ({
		active: false,
		canClose: true,
		
		settings: null,
		nodes: [],
		ruleNew: { shipStr: '', count: 0, node: 0 },
		shipGroups: [],
	}),
	methods: {
		doOpen: function(settings) {
			this.active = true;
			this.settings = settings;
			
			this.ruleNew.shipStr = '';
			this.ruleNew.count = 0;
			this.ruleNew.node = 0;
			
			this.nodes = [];
			for (let battle of UI_MAIN.battles) {
				this.nodes.push(battle.id);
			}
			if (!this.nodes.includes(this.settings.losNode)) this.settings.losNode = 0;
			for (let rule of this.settings.rules) {
				if (!this.nodes.includes(rule.node)) rule.node = 0;
			}
			
			this.shipGroups = [];
			this.shipGroups.push(UI_MAIN.fleetFMain.ships.filter(ship => !FLEET_MODEL.shipIsEmpty(ship)));
			if (UI_MAIN.fleetFMain.shipsEscort && UI_MAIN.fleetFMain.combined) this.shipGroups.push(UI_MAIN.fleetFMain.shipsEscort.filter(ship => !FLEET_MODEL.shipIsEmpty(ship)));
		},
		doClose: function() {
			this.active = false;
		},
		
		onclickAddRule: function() {
			let shipStr = this.ruleNew.shipStr.trim().replaceAll('"','').replaceAll(/[, ]+/g,'/').toUpperCase();
			if (!shipStr || (shipStr != 'XX' && shipStr.split('/').find(type => !COMMON.shipTypeHullToId[type]) != null)) {
				this.$refs.inputShipStrNew.focus();
				return;
			}
			if (this.ruleNew.count <= 0 || !+this.ruleNew.count) {
				this.$refs.inputCountNew.focus();
				return;
			}
			
			shipStr = shipStr.split('/').filter((type,i,a) => a.indexOf(type) == i).join('/');
			this.settings.rules.push({ shipStr: shipStr, count: this.ruleNew.count, node: this.ruleNew.node });
			this.ruleNew.shipStr = '';
			this.ruleNew.count = 0;
			this.ruleNew.node = 0;
		},
		onclickDelRule: function(rule) {
			this.settings.rules.splice(this.settings.rules.indexOf(rule),1);
		},
		onclickShipCanRetreat: function(ship) {
			ship.neverFCF = !ship.neverFCF;
		},
	},
}).component('vmodal',COMMON.CMP_MODAL).use(COMMON.i18n).mount('#divFCFSettings');

var UI_RETREATSETTINGS = Vue.createApp({
	data: () => ({
		active: false,
		canClose: true,
		
		shipGroups: [],
		retreatIfAll: 0,
	}),
	methods: {
		doOpen: function() {
			this.active = true;
			this.shipGroups = [];
			this.shipGroups.push(UI_MAIN.fleetFMain.ships.filter(ship => !FLEET_MODEL.shipIsEmpty(ship)));
			if (UI_MAIN.fleetFMain.shipsEscort && UI_MAIN.fleetFMain.combined) this.shipGroups.push(UI_MAIN.fleetFMain.shipsEscort.filter(ship => !FLEET_MODEL.shipIsEmpty(ship)));
			this.retreatIfAll = UI_MAIN.settings.retreatOnChuuhaIfAll ?? 0;
		},
		
		onclickShipNoTaiha: function(ship) {
			ship.noRetreatOnTaiha = !ship.noRetreatOnTaiha;
			if (ship.noRetreatOnTaiha && ship.retreatOnChuuha) ship.retreatOnChuuha = false;
		},
		onclickShipChuuha: function(ship) {
			ship.retreatOnChuuha = !ship.retreatOnChuuha;
			if (ship.retreatOnChuuha && ship.noRetreatOnTaiha) ship.noRetreatOnTaiha = false;
		},
		onchangeRetreatIfAll: function() {
			UI_MAIN.settings.retreatOnChuuhaIfAll = +this.retreatIfAll;
		},
	},
}).component('vmodal',COMMON.CMP_MODAL).use(COMMON.i18n).mount('#divRetreatSettings');
	

var UI_BUCKETSETTINGS = Vue.createApp({
	data: () => ({
		active: false,
		canClose: true,
		
		shipGroups: [],
	}),
	methods: {
		doOpen: function() {
			this.active = true;
			this.shipGroups = [];
			this.shipGroups.push(UI_MAIN.fleetFMain.ships.filter(ship => !FLEET_MODEL.shipIsEmpty(ship)));
			if (UI_MAIN.fleetFMain.shipsEscort && UI_MAIN.fleetFMain.combined) this.shipGroups.push(UI_MAIN.fleetFMain.shipsEscort.filter(ship => !FLEET_MODEL.shipIsEmpty(ship)));
		},
	},
}).component('vmodal',COMMON.CMP_MODAL).use(COMMON.i18n).mount('#divBucketSettings');


var UI_AUTOBONUS = Vue.createApp({
	data: () => ({
		active: false,
		canClose: true,
		hasError: false,
		
		type: 'preset',
		keyPreset: '',
		keyDewy: '',
		nodeToLetterListPreset: [],
		nodeToLetterListDewy: [],
		useDebuff: false,
		dmgType: 0,
		accEvaType: 4,
		useSpeculated: true,
		applyToCurrent: true,
		applyToCurrentDmgOnly: false,
		
		optionsPresetName: [],
		optionsPresetLetter: [],
		optionsDewyName: [],
		optionsDewyLetter: [],
		hasDebuff: false,
		hasAccEva: false,
		hasSpeculated: false,
		
		datePreset: '',
		notePreset: '',
		
		isPreloader: false,
		namePreloader: '',
		datePreloader: '',
		cancelledPreloader: false,
		isUpdate: false,
		
		hashes: { preset: {}, dewy: {} },
		
		showOutdated: false,
	}),
	mounted: function() {
		for (let key of Object.keys(COMMON.BONUS_MANAGER.PRESET_INDEX).sort((keyA,keyB) => {
			let sA = keyA.split('-'), sB = keyB.split('-');
			if (sA[0] == sB[0]) return +sA[1]-+sB[1];
			if (+sA[0] < 10 && +sB[0] < 10) return +sA[0]-+sB[0];
			if (+sA[0] > 10 && +sB[0] > 10) return +sB[0]-+sA[0];
			if (+sA[0] < 10 && +sB[0] > 10) return -1;
			if (+sA[0] > 10 && +sB[0] < 10) return 1;
		})) {
			this.optionsPresetName.push({ name: COMMON.BONUS_MANAGER.PRESET_INDEX[key].name, key: key });
		}
	},
	computed: {
		canStart: function() {
			if (this.type == 'preset') {
				return !this.keyPreset || this.hashes.preset[this.keyPreset] != null;
			} else if (this.type == 'dewy') {
				return Object.values(this.hashes.dewy).every(v => v != null);
			}
		},
		classApplyToCurrentDmgOnly: function() {
			return { 'invisible': !this.applyToCurrent || (this.accEvaType != 0 && this.accEvaType != 1) };
		},
	},
	methods: {
		doOpen: function(autoBonusInit) {
			this.isPreloader = this.isUpdate = false;
			this.canClose = true;
			this.active = true;
			this.hasError = false;
			this._initNodeToLetter();
			if (autoBonusInit) {
				this._initSettings(autoBonusInit)
			}
			this.showOutdated = UI_MAIN.showOutdated;
		},
		doOpenPreloader: async function(autoBonus) {
			if (!autoBonus) return;
			this.cancelledPreloader = false;
			this.hasError = false;
			let isUpdated = false;
			if (autoBonus.type == 'preset') {
				let result = await COMMON.BONUS_MANAGER.getPreset(autoBonus.key);
				if (this.cancelledPreloader) return;
				this.hasError = result.data == null;
				isUpdated = autoBonus.hash != result.hash;
				this.hashes.preset[autoBonus.key] = result.hash;
			} else if (autoBonus.type == 'dewy') {
				this.isPreloader = true;
				this.isUpdate = false;
				this.canClose = false;
				this.active = true;
				this.$refs.txtLoadingPL.start();
				
				let results = await Promise.all(autoBonus.files.map(file => COMMON.BONUS_MANAGER.getDewy(file.key)));
				if (this.cancelledPreloader) return;
				this.canClose = true;
				this.$refs.txtLoadingPL.stop();
				for (let i=0; i<results.length; i++) {
					if (results[i].data == null) this.hasError = true;
					if (autoBonus.files[i].hash != results[i].hash) isUpdated = true;
					this.hashes.dewy[autoBonus.files[i].key] = results[i].hash;
				}
			}
			if (this.hasError) {
				UI_MAIN.autoBonus = null;
				this.canClose = true;
			} else {
				this.active = false;
				this.canClose = true;
				if (isUpdated) {
					this.$nextTick(() => this.doOpenUpdate(autoBonus));
				}
			}
		},
		cancelPreload: function() {
			this.active = false;
			this.canClose = true;
			UI_MAIN.autoBonus = null;
			this.cancelledPreloader = true;
		},
		doOpenUpdate: function(autoBonus) {
			if (!autoBonus) return;
			this.isUpdate = true;
			this.isPreloader = false;
			this.canClose = true;
			this.active = true;
			
			this._initNodeToLetter();
			this._initSettings(autoBonus);
			this.applyToCurrent = true;
		},
		doClose: function() {
			this.active = false;
		},
		
		_initNodeToLetter: function() {
			let idToLetterPrev = {};
			for (let nodeToLetterListKey of ['nodeToLetterListPreset', 'nodeToLetterListDewy']) {
				for (let node of this[nodeToLetterListKey]) idToLetterPrev[node.id] = node.letter;
				this[nodeToLetterListKey] = [];
				for (let battle of UI_MAIN.battles) {
					let obj = { id: battle.id, letter: '' };
					if (idToLetterPrev[battle.id]) obj.letter = idToLetterPrev[battle.id];
					this[nodeToLetterListKey].push(obj);
				}
			}
		},
		_initSettings: function(autoBonus) {
			this.type = autoBonus.type;
			if (autoBonus.type == 'preset') {
				if (this.keyPreset != autoBonus.key) {
					this.keyPreset = autoBonus.key;
					this.onchangeNamePreset();
				}
				this.useDebuff = autoBonus.useDebuff != null ? autoBonus.useDebuff : true;
				this.accEvaType = autoBonus.accEvaType;
				for (let obj of this.nodeToLetterListPreset) {
					if (autoBonus.nodeToLetter[obj.id]) obj.letter = autoBonus.nodeToLetter[obj.id];
				}
				this.useSpeculated = autoBonus.useSpeculated != null ? autoBonus.useSpeculated : true;
			}
			if (autoBonus.type == 'dewy') {
				this.onclickDewy();
				if (this.keyDewy != autoBonus.key) {
					this.keyDewy = autoBonus.key;
					this.onchangeNameDewy();
				}
				this.dmgType = autoBonus.dmgType;
				this.accEvaType = autoBonus.accEvaType;
				for (let obj of this.nodeToLetterListDewy) {
					if (autoBonus.nodeToLetter[obj.id]) obj.letter = autoBonus.nodeToLetter[obj.id];
				}
			}
		},
		_applySettings: function() {
			let autoBonus = null;
			if (this.type == 'preset' && this.keyPreset) {
				autoBonus = {
					type: this.type,
					key: this.keyPreset,
					hash: this.hashes.preset[this.keyPreset],
					nodeToLetter: {},
					accEvaType: this.accEvaType,
				};
				if (this.hasDebuff) autoBonus.useDebuff = this.useDebuff;
				if (this.hasSpeculated) autoBonus.useSpeculated = this.useSpeculated;
				for (let node of this.nodeToLetterListPreset) {
					autoBonus.nodeToLetter[node.id] = node.letter;
					
					let keyB = this.keyPreset + '-' + node.letter;
					console.log(keyB, +COMMON.BARRAGE_BALLOON_NODES.includes(keyB))
					let battle = UI_MAIN.battles.find(battle => battle.id == node.id);
					if (battle) battle.useBalloon = COMMON.BARRAGE_BALLOON_NODES.includes(keyB);
					if (battle) battle.useAtoll = COMMON.ATOLL_NODES.includes(keyB);
				}
				if (Array.from(UI_MAIN.$refs.selTPFormula.options).find(opt => opt.value == this.keyPreset)) UI_MAIN.settings.tpFormula = this.keyPreset;
			}
			if (this.type == 'dewy' && this.keyDewy) {
				autoBonus = {
					type: this.type,
					key: this.keyDewy,
					files: [],
					nodeToLetter: {},
					dmgType: this.dmgType,
					accEvaType: this.accEvaType,
				};
				for (let node of this.nodeToLetterListDewy) {
					if (!node.letter) continue;
					let key = this.keyDewy + '/' + node.letter;
					autoBonus.nodeToLetter[node.id] = node.letter;
					if (this.hashes.dewy[key]) autoBonus.files.push({ key: key, hash: this.hashes.dewy[key] });
					
					let keyB = this.keyDewy + '-' + node.letter;
					let battle = UI_MAIN.battles.find(battle => battle.id == node.id);
					if (battle) battle.useBalloon = COMMON.BARRAGE_BALLOON_NODES.includes(keyB);
					if (battle) battle.useAtoll = COMMON.ATOLL_NODES.includes(keyB);
				}
			}
			UI_MAIN.autoBonus = autoBonus;
			
			if (this.applyToCurrent) {
				if (autoBonus) {
					COMMON.BONUS_MANAGER.applyAutoAll(false);
				} else {
					COMMON.BONUS_MANAGER.resetAll();
				}
			}
		},
		
		
		onclickDewy: async function() {
			if (this.type != 'dewy') return;
			if (this.accEvaType == 1) this.accEvaType = 4;
			if (this.optionsDewyName.length) return;
			
			let dataIndex = await COMMON.BONUS_MANAGER.getDewyIndex();
			if (!dataIndex) return;
			let objs = {};
			for (let item of dataIndex.tree.filter(obj => obj.path.indexOf('/') == -1)) {
				let name = COMMON.BONUS_MANAGER.getDewyName(item.path);
				let s = item.path.split('-');
				let keySort = '' + (1000 - +s[0]) + '-' + s[1];
				objs[keySort] = { name: name, key: item.path };
			}
			for (let keySort of Object.keys(objs).sort()) this.optionsDewyName.push(objs[keySort]);
		},
		_getLetterToEdges: function(keyEdges) {
			let letterToEdges = {};
			for (let edgeId in EDGES[keyEdges]) {
				let letter = EDGES[keyEdges][edgeId][1];
				if (letter.indexOf('Start') == 0) continue;
				if (!letterToEdges[letter]) letterToEdges[letter] = [];
				letterToEdges[letter].push(edgeId);
			}
			return letterToEdges;
		},
		onchangeNamePreset: async function() {
			this.optionsPresetLetter = [];
			for (let node of this.nodeToLetterListPreset) {
				node.letter = '';
			}
			
			if (this.keyPreset) {
				let keyNow = this.keyPreset;
				this.hashes.preset[this.keyPreset] = null;
				this.hasError = false;
				
				let result = await COMMON.BONUS_MANAGER.getPreset(this.keyPreset);
				if (!result.data) {
					delete this.hashes.preset[keyNow];
					if (this.keyPreset == keyNow) {
						this.hasError = true;
						this.keyPreset = '';
					}
				}
				if (result.key == this.keyPreset) {
					let keyEdges = 'World ' + result.data.world + '-' + result.data.mapnum;
					for (let letter of Object.keys(this._getLetterToEdges(keyEdges)).sort()) {
						this.optionsPresetLetter.push(letter);
					}
					this.hasDebuff = !!result.data.listDebuff;
					this.hasAccEva = !!(
						(result.data.listBonus && result.data.listBonus.find(item => item.bonuses.find(bonus => bonus.acc != null || bonus.eva != null))) ||
						(result.data.listBonusLBAS && result.data.listBonusLBAS.find(item => item.bonuses.find(bonus => bonus.acc != null)))
					);
					this.hasSpeculated = result.data.listBonus && result.data.listBonus.find(item => item.bonuses.find(bonus => bonus.unconfirmed));
					if (!this.accEvaType || this.accEvaType == 1 || this.accEvaType == 4) this.accEvaType = this.hasAccEva ? 1 : 4;
					// this.applyToCurrentDmgOnly = !this.hasAccEva;
					this.hashes.preset[this.keyPreset] = result.hash;
					this.datePreset = result.data.date || '';
					this.notePreset = result.data.note || '';
				}
			}
		},
		onchangeNameDewy: function() {
			this.optionsDewyLetter = [];
			for (let node of this.nodeToLetterListDewy) {
				node.letter = '';
			}
			if (this.keyDewy) {
				let keyEdges = 'World ' + this.keyDewy;
				for (let letter of Object.keys(this._getLetterToEdges(keyEdges)).sort()) {
					this.optionsDewyLetter.push(letter);
				}
			}
		},
		onchangeLetterDewy: async function(letter) {
			if (!letter) return;
			
			let dataIndex = await COMMON.BONUS_MANAGER.getDewyIndex();
			let key = this.keyDewy + '/' + letter;
			if (!dataIndex?.tree.find(item => item.path == key + '.json')) return;
			this.hashes.dewy[key] = null;
			this.hasError = false;
			
			let result = await COMMON.BONUS_MANAGER.getDewy(key);
			this.hashes.dewy[key] = result.hash;
			if (!result.data) {
				this.hasError = true;
				delete this.hashes.dewy[key];
				for (let node of this.nodeToLetterListDewy) {
					if (node.letter == letter) node.letter = '';
				}
			}
		},
		onclickStart: function() {
			if (!this.canClose) return;
			if (!this.hasError) {
				this._applySettings();
			}
			this.active = false;
		},
		onclickDismiss: function() {
			let autoBonus = UI_MAIN.autoBonus;
			if (this.type == 'preset') {
				autoBonus.hash = this.hashes.preset[autoBonus.key];
			} else if (this.type == 'dewy') {
				for (file of autoBonus.files) {
					file.hash = this.hashes.dewy[file.key];
				}
			}
			this.active = false;
		},
	},
	watch: {
		canStart: function() {
			this.canStart ? this.$refs.txtLoading.stop() : this.$refs.txtLoading.start();
		},
	},
}).component('vmodal',COMMON.CMP_MODAL).component('vloading',COMMON.CMP_LOADING).use(COMMON.i18n).mount('#divAutoBonus');


var UI_TIMESTATSINFO = Vue.createApp({
	data: () => ({
		active: false,
		canClose: true,
		
		showAcknowledge: true,
	}),
	methods: {
		doOpen: function() {
			this.active = true;
			this.showAcknowledge = SORTIE_RELEASE.storage.sim2_timeStatsVer != COMMON.TIME_BATTLE.VER;
		},
		
		onclickAcknowledge: function() {
			SORTIE_RELEASE.storage.sim2_timeStatsVer = COMMON.TIME_BATTLE.VER;
			UI_MAIN.includeTimeStats = true;
			this.active = false;
		},
	},
}).component('vmodal',COMMON.CMP_MODAL).use(COMMON.i18n).mount('#divTimeStatsInfo');


var UI_OTHER = Vue.createApp({
	data: () => ({
		showChangeLog: false,
	})
}).use(COMMON.i18n).mount('#divOther');



// several simulator pages can be open at once: the page that was operated last owns the saved working state
var PAGE_ID = Math.random().toString(36).slice(2);
function markPageActive() { try { SORTIE_RELEASE.storage.sim2_lastActive = PAGE_ID; } catch(e) { /* storage blocked: this page just never claims ownership */ } }
markPageActive();
['pointerdown','keydown','wheel','focus'].forEach(ev => window.addEventListener(ev,markPageActive,true));
document.addEventListener('visibilitychange',() => { if (!document.hidden) markPageActive(); });
COMMON.global.isLastActivePage = function() { try { return !SORTIE_RELEASE.storage.sim2_lastActive || SORTIE_RELEASE.storage.sim2_lastActive == PAGE_ID; } catch(e) { return true; } };

document.body.onbeforeunload = function() {
	if (UI_MAIN.canSave && !UI_MAIN.protectSavedState && COMMON.global.isLastActivePage()) {
		SORTIE_RELEASE.storage.sim2 = JSON.stringify(CONVERT.uiToSave(UI_MAIN));
		SORTIE_RELEASE.storage.sim2_g = JSON.stringify(CONVERT.uiToSaveGlobal(UI_MAIN));
		UI_MAIN._saveSlotsToStorage();
	}
}

COMMON.global.showNotice = function(txt) {
	UI_MAIN.showNotice(txt);
}

COMMON.UI_MAIN = UI_MAIN; //debug

})
