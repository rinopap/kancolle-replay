(() => {
	'use strict';
	const kinds = ['ships','items'];
	const key = 'inventory';
	const defaults = {
		shipsEnabled: false, itemsEnabled: false, hideUsedShips: false, hideUsedItems: false,
		grid: false, large: true, maxRank: true, shipType: '', shipSort: '', shipDirection:-1, itemType: '', itemSorts: {},
	};
	const fresh = () => ({ version:1, ships:null, items:null, settings:{ ...defaults } });
	const state = Vue.reactive({ data:fresh(), ready:false, error:'' });
	const clone = value => JSON.parse(JSON.stringify(value));
	const own = (object,name) => Object.hasOwn(object,name);
	const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
	const fail = (field,index) => { throw new Error(index == null ? field : (index+1) + ': ' + field); };
	const number = (value,min,max,field,index,optional=false) => {
		if (optional && value == null) return null;
		if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) fail(field,index);
		return value;
	};
	const numericArray = (value, field, index, length, max=Number.MAX_SAFE_INTEGER) => {
		if (value == null) return null;
		if (!Array.isArray(value) || (length != null && value.length !== length)) fail(field,index);
		return value.map(n => number(n,0,max,field,index));
	};
	const itemKey = (masterId,remodel) => masterId + ':' + remodel;
	const shipIndexes = new WeakMap();
	let database;
	let channel;
	let generation = 0;

	function inputRows(text,kind) {
		const json = SORTIE_RELEASE.parseImport(text.trim().replace(/^svdata=/,''));
		const field = kind === 'ships' ? 'api_ship' : 'api_slot_item';
		const data = object(json?.api_data) ? json.api_data[field] : (json?.api_data ?? json);
		if (!Array.isArray(data)) fail('Unsupported JSON structure');
		return data;
	}

	function shipRows(rows) {
		const seen = new Set();
		return rows.map((row,index) => {
			if (!object(row)) fail('ship',index);
			const api = own(row,'api_ship_id');
			const modern = own(row,'ship_id');
			const source = api ? 'api' : modern ? 'compact' : 'compact-legacy';
			const masterId = number(api ? row.api_ship_id : modern ? row.ship_id : row.id,1,999999,'master ID',index);
			const instanceId = number(api ? row.api_id : modern ? row.id : null,1,Number.MAX_SAFE_INTEGER,'instance ID',index,true);
			if (instanceId !== null && seen.has(instanceId)) fail('duplicate instance ID',index);
			seen.add(instanceId);
			const effects = api ? row.api_sp_effect_items : row.sp;
			if (effects != null && !Array.isArray(effects)) fail('special effects',index);
			let expansion = api ? row.api_slot_ex : row.ex;
			if (expansion != null) {
				if (typeof expansion !== 'boolean') number(expansion,api ? -1 : 0,Number.MAX_SAFE_INTEGER,'expansion slot',index);
				expansion = api ? expansion !== 0 : !!expansion;
			}
			const maxSlots = numericArray(api ? (row.api_onslot_max ?? row.api_maxeq) : row.slots,'maximum aircraft slots',index,null,999);
			const slotCount = number(api ? row.api_slotnum : null,0,6,'slot count',index,true);
			if (slotCount != null && maxSlots && maxSlots.length < slotCount) fail('maximum aircraft slots',index);
			return {
				masterId, instanceId, source, identity: instanceId === null ? 'row-' + index : 'id-' + instanceId,
				level:number(api ? row.api_lv : row.lv,1,999,'level',index),
				experience:numericArray(api ? row.api_exp : row.exp,'experience',index,3),
				modernization:numericArray(api ? row.api_kyouka : row.st,'modernization',index,7,999),
				expansion:expansion ?? null,
				area:number(api ? row.api_sally_area : row.area,0,999,'sortie tag',index,true),
				slots:slotCount != null && maxSlots ? maxSlots.slice(0,slotCount) : maxSlots,
				effects:effects == null ? null : effects.map(effect => number(api ? effect?.api_kind : effect,1,999,'special effect',index)),
			};
		});
	}

	function itemRows(rows) {
		const grouped = new Map();
		rows.forEach((row,index) => {
			if (!object(row)) fail('equipment',index);
			const api = own(row,'api_slotitem_id');
			const id = number(api ? row.api_slotitem_id : row.id,1,999999,'master ID',index);
			const remodel = number(api ? row.api_level : row.lv,0,10,'remodel',index);
			if (!grouped.has(id)) grouped.set(id,{masterId:id,counts:Array(11).fill(0)});
			grouped.get(id).counts[remodel]++;
		});
		return [...grouped.values()];
	}

	function parse(text,kind) {
		if (!kinds.includes(kind)) fail('Inventory category');
		const rows = inputRows(text,kind);
		return { id:crypto.randomUUID(), updated:new Date().toISOString(), rows:kind==='ships' ? shipRows(rows) : itemRows(rows) };
	}

	function count(kind,dataset) {
		if (!dataset) return null;
		return kind==='ships' ? dataset.rows.length : dataset.rows.reduce((total,row) => total+row.counts.reduce((a,b)=>a+b,0),0);
	}

	function inspect(kind,dataset) {
		const master = kind==='ships' ? SHIPDATA : EQDATA;
		return {
			count:count(kind,dataset),
			unknown:[...new Set(dataset.rows.filter(row=>!master[row.masterId]).map(row=>row.masterId))],
			incomplete:kind==='ships' ? dataset.rows.filter(row=>[row.expansion,row.area,row.slots,row.modernization,row.experience].some(x=>x==null)).length : 0,
		};
	}

	function verifyDataset(data,kind) {
		if (data === null) return null;
		if (!object(data) || typeof data.id !== 'string' || !data.id || !Number.isFinite(Date.parse(data.updated)) || !Array.isArray(data.rows)) fail(kind);
		const ids = new Set();
		const rows = data.rows.map((row,index) => {
			if (!object(row)) fail(kind,index);
			const masterId = number(row.masterId,1,999999,'master ID',index);
			if (kind === 'items') {
				if (ids.has(masterId) || !Array.isArray(row.counts)) fail(kind,index);
				ids.add(masterId);
				return {masterId, counts:numericArray(row.counts,'counts',index,11)};
			}
			const instanceId = number(row.instanceId,1,Number.MAX_SAFE_INTEGER,'instance ID',index,true);
			const identity = instanceId === null ? 'row-'+index : 'id-'+instanceId;
			if (ids.has(identity) || !['api','compact','compact-legacy'].includes(row.source) ||
				(row.expansion != null && typeof row.expansion !== 'boolean')) fail(kind,index);
			ids.add(identity);
			return {
				masterId, instanceId, identity, source:row.source,
				level:number(row.level,1,999,'level',index), expansion:row.expansion ?? null,
				experience:numericArray(row.experience,'experience',index,3),
				modernization:numericArray(row.modernization,'modernization',index,7,999),
				area:number(row.area,0,999,'sortie tag',index,true),
				slots:numericArray(row.slots,'maximum aircraft slots',index,null,999),
				effects:numericArray(row.effects,'special effects',index),
			};
		});
		if (data.revision != null && (typeof data.revision !== 'string' || !data.revision || data.revision.length > 128)) fail(kind);
		return {id:data.id, updated:data.updated, ...(data.revision ? {revision:data.revision} : {}), rows};
	}

	function parseBackup(text) {
		const data = SORTIE_RELEASE.parseImport(text);
		if (!object(data) || data.sortieInventory !== 1) fail('Unsupported inventory backup');
		return {ships:verifyDataset(data.ships,'ships'),items:verifyDataset(data.items,'items')};
	}

	function open() {
		if (!database) database = new Promise((resolve,reject) => {
			const request = indexedDB.open(SORTIE_RELEASE.storageName('kcsim_inventory'),1);
			request.onupgradeneeded = () => request.result.createObjectStore('state');
			request.onsuccess = () => {
				const db = request.result;
				db.onversionchange = () => { db.close(); database = null; state.error = 'Inventory database version changed'; };
				resolve(db);
			};
			request.onerror = () => reject(request.error);
			request.onblocked = () => reject(new Error('Inventory database upgrade blocked'));
		}).catch(err => { database = null; throw err; });
		return database;
	}

	async function transaction(update) {
		const db = await open();
		return new Promise((resolve,reject) => {
			const tx = db.transaction('state',update ? 'readwrite' : 'readonly');
			const store = tx.objectStore('state');
			let result;
			let failure;
			tx.oncomplete = () => resolve(result);
			tx.onabort = () => reject(failure || tx.error || new Error('Inventory transaction aborted'));
			const request = store.get(key);
			request.onsuccess = () => {
				try {
					const current = request.result ?? fresh();
					if (current.version !== 1) fail('Unsupported inventory database record');
					current.settings = { ...defaults, ...current.settings };
					result = update ? update(current) : current;
					if (update) store.put(result,key);
				} catch (err) { failure = err; tx.abort(); }
			};
		});
	}

	async function refresh(update) {
		const sequence = ++generation;
		try {
			const result = await transaction(update);
			if (sequence === generation) {
				state.data = result;
				state.ready = true;
				state.error = '';
			}
			if (update) channel?.postMessage('change');
			return result;
		} catch (err) {
			if (sequence === generation) state.error = err?.message || 'Inventory storage unavailable';
			throw err;
		}
	}

	const versionOf = dataset => dataset ? JSON.stringify([dataset.id,dataset.revision ?? dataset.updated]) : null;
	const versions = () => Object.fromEntries(kinds.map(kind => [kind,versionOf(state.data[kind])]));
	const stable = row => row?.instanceId != null && ['api','compact'].includes(row.source);

	function remodelPath(from,to) {
		const origin = from;
		const seen = new Set();
		while (from && !seen.has(from)) {
			if (from === to && SHIPDATA[from]) return true;
			seen.add(from);
			from = SHIPDATA[from]?.next;
		}
		// Some branches record the predecessor without being the predecessor's default successor.
		seen.clear();
		while (to && !seen.has(to)) {
			if (to === origin && SHIPDATA[to]) return true;
			seen.add(to);
			to = SHIPDATA[to]?.prev;
		}
		return false;
	}

	function difference(kind,before,after) {
		const summary = { matched:0, added:0, removed:0, changed:0, uncertain:0, rows:[] };
		if (kind==='items') {
			const indexed = dataset => new Map((dataset?.rows || []).map(row => [row.masterId,row.counts]));
			const current=indexed(before), next=indexed(after);
			for (const id of new Set([...current.keys(),...next.keys()])) {
				for (let rank=0;rank<=10;rank++) {
					const old=current.get(id)?.[rank] || 0, value=next.get(id)?.[rank] || 0;
					if (old && value) summary.matched++;
					if (old===value) continue;
					const status = old ? value ? 'changed' : 'removed' : 'added';
					summary[status]++;
					summary.rows.push({ key:itemKey(id,rank), id, rank, old, value, status });
				}
			}
			return summary;
		}
		const current=new Map((before?.rows || []).filter(stable).map(row=>[row.instanceId,row]));
		const next=new Map((after?.rows || []).filter(stable).map(row=>[row.instanceId,row]));
		for (const id of new Set([...current.keys(),...next.keys()])) {
			const old=current.get(id), value=next.get(id);
			let status = old ? value ? 'same' : 'removed' : 'added';
			if (old && value) {
				const masterChanged=old.masterId!==value.masterId;
				const suspect=old.source!==value.source || (masterChanged && !remodelPath(old.masterId,value.masterId)) ||
					value.level<old.level || (old.experience && value.experience && value.experience[0]<old.experience[0]);
				if (suspect) status='uncertain';
				else {
					summary.matched++;
					if (JSON.stringify(old)!==JSON.stringify(value)) status='changed';
				}
			}
			if (status==='same') continue;
			summary[status]++;
			summary.rows.push({key:'id-'+id,id,old,value,status});
		}
		for (const [side,dataset] of [['old',before],['value',after]]) {
			for (const row of dataset?.rows || []) if (!stable(row)) {
				summary.uncertain++;
				summary.rows.push({ key:side+'-'+row.identity, [side]:row, status:'uncertain' });
			}
		}
		return summary;
	}

	async function replace(changes,{ expected, same=false }={}) {
		const validated = Object.fromEntries(kinds.filter(kind=>own(changes,kind)).map(kind=>[kind,verifyDataset(changes[kind],kind)]));
		return refresh(data => {
			for (const [kind,dataset] of Object.entries(validated)) {
				const current=data[kind];
				if (expected && versionOf(current)!==expected[kind]) fail('Inventory changed since preview');
				if (same && (!expected || !current || !dataset || difference(kind,current,dataset).uncertain)) fail('Inventory identity uncertain');
				if (!dataset || !data[kind]) data.settings[kind+'Enabled'] = dataset !== null;
				data[kind] = dataset ? {...dataset, id:same ? current.id : dataset.id, revision:crypto.randomUUID()} : null;
			}
			return data;
		});
	}

	function linkedRow(dataset,link,index,shipMasterId) {
		if (!link || !dataset || link.dataset!==dataset.id) return {status:'unconfirmed'};
		const row=index ? index.get(link.identity) : dataset.rows.find(candidate=>candidate.identity===link.identity);
		if (!row) return {status:'missing'};
		const master=link.masterId ?? shipMasterId;
		if (row.masterId!==master && (!link.masterId || !stable(row) || !remodelPath(master,row.masterId))) return {status:'unconfirmed'};
		return {status:row.masterId===master ? 'linked' : 'remodel',row};
	}

	function preferences(changes) {
		const fields = Object.fromEntries(Object.entries(changes).filter(([name])=>own(defaults,name)));
		return refresh(data => {
			Object.assign(data.settings,clone(fields));
			for (const kind of kinds) if (!data[kind]) data.settings[kind+'Enabled'] = false;
			return data;
		});
	}

	function countUsage(ui, exclude) {
		const W = COMMON.FLEET_WORKSPACE;
		const workspace = ui.fleetWorkspace;
		const d = workspace.deployment;
		const usage = { ships:new Map(), equips:new Map(), duplicates:[], unlinked:[], unconfirmed:[], missing:[], remodeled:[], occurrences:0 };
		const add = (map,id,location) => {
			if (!map.has(id)) map.set(id,[]);
			map.get(id).push(location);
		};
		const roles = W.roles.filter(role => role === 'main' || (role==='escort' ? W.combined(d.type) : d[role+'Enabled']));
		const activeIds = new Set();
		const roster = state.data.ships;
		if (roster && !shipIndexes.has(roster)) shipIndexes.set(roster,new Map(roster.rows.map(row=>[row.identity,row])));
		const rosterIndex = roster ? shipIndexes.get(roster) : null;
		for (const role of roles) {
			const fleet = W.assigned(workspace,role);
			if (!fleet) continue;
			if (activeIds.has(fleet.id)) usage.duplicates.push(fleet.id);
			activeIds.add(fleet.id);
			const limit = role==='main' && d.type===7 ? 7 : 6;
			for (const [slot,ship] of fleet.data.ships.slice(0,limit).entries()) {
				if (!ship?.mstId || !ship.active) continue;
				const location = {role,fleetId:fleet.id,slot,mstId:ship.mstId};
				const same = exclude?.fleetId === fleet.id && exclude.shipSlot === slot;
				if (same && exclude.equipSlot == null) { usage.occurrences++; continue; }
				if (!ship.inventoryLink) usage.unlinked.push(location);
				else {
					const {status} = linkedRow(roster,ship.inventoryLink,rosterIndex,ship.mstId);
					if (status==='missing') usage.missing.push(location);
					else if (status==='unconfirmed') usage.unconfirmed.push(location);
					else {
						if (status==='remodel') usage.remodeled.push(location);
						add(usage.ships,ship.inventoryLink.identity,location);
					}
				}
				for (const [i,equip] of (ship.equips || []).entries()) {
					if (same && exclude.equipSlot === i) { usage.occurrences++; continue; }
					if (equip?.mstId && !COMMON.isEquipIdAbyssal(equip.mstId)) add(usage.equips,itemKey(equip.mstId,+equip.level || 0),{...location,equipSlot:i});
				}
			}
			if (exclude?.fleetId === fleet.id && exclude.equipSlot == null && !fleet.data.ships[exclude.shipSlot]?.mstId && exclude.shipSlot < limit) usage.occurrences++;
		}
		const bases = new Set();
		for (const battle of ui.battles) battle.lbasWaves.forEach((enabled,i) => { if (enabled) bases.add(Math.floor(i/2)); });
		for (const index of bases) {
			for (const [i,equip] of (ui.landBases[index]?.equips || []).entries()) {
				if (exclude?.base === index && exclude.equipSlot === i) { usage.occurrences++; continue; }
				if (equip?.mstId && !COMMON.isEquipIdAbyssal(equip.mstId)) add(usage.equips,itemKey(equip.mstId,+equip.level || 0),{base:index,equipSlot:i});
			}
		}
		return usage;
	}

	function remaining(usage,masterId,remodel,stock) {
		if (!stock) return null;
		return (stock.counts[remodel] || 0) - (usage.equips.get(itemKey(masterId,remodel))?.length || 0);
	}

	function shipStats(row) {
		const master = SHIPDATA[row.masterId];
		const upgrades = row.modernization;
		const stats = {};
		for (const [index,stat] of ['FP','TP','AA','AR'].entries()) {
			if (upgrades && Number.isFinite(master[stat+'base']) && Number.isFinite(master[stat])) {
				stats[stat.toLowerCase()] = Math.min(master[stat],master[stat+'base']+upgrades[index]);
			}
		}
		if (upgrades && Number.isFinite(master.LUK)) stats.luk = master.LUK + upgrades[4];
		if (Number.isFinite(master.ASWbase) && Number.isFinite(master.ASW)) {
			stats.asw = COMMON.getScaledStat(master.ASWbase,master.ASW,row.level) + (upgrades?.[6] ?? 0);
		}
		const hp = Number.isFinite(master.HP) && Number.isFinite(master.HPmax) ?
			COMMON.getHP(master.HP,master.HPmax,row.level) + (upgrades?.[5] ?? 0) : null;
		return {stats,hp};
	}

	function projectShip(ship,row,dataset) {
		const info = shipStats(row);
		Object.assign(ship.statsBase,info.stats);
		if (info.hp !== null) ship.hp = ship.hpInit = info.hp;
		if (row.slots?.length === ship.slots.length) ship.slots = row.slots.slice();
		ship.inventoryLink = {dataset,identity:row.identity,masterId:row.masterId};
		ship.inventoryExpansion = row.expansion;
	}

	try {
		channel = new BroadcastChannel(SORTIE_RELEASE.storageName('kcsim_inventory'));
		channel.onmessage = () => { refresh().catch(()=>{}); };
	} catch { /* IndexedDB remains available without cross-tab notifications */ }
	refresh().catch(()=>{});
	COMMON.INVENTORY = {
		state, defaults, parse, inspect, count, parseBackup, replace, refresh, preferences, countUsage, remaining, itemKey, shipStats, projectShip,
		difference, versionOf, versions, stable, linkedRow,
		backup: () => clone({sortieInventory:1,ships:state.data.ships,items:state.data.items}),
	};
})();
