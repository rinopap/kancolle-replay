(() => {
	'use strict';
	const inventory = COMMON.INVENTORY;
	const same = (a,b) => JSON.stringify(a)===JSON.stringify(b);

	function inspect(workspace,dataset,ids) {
		const index=new Map((dataset?.rows || []).map(row=>[row.identity,row]));
		const plan=[];
		for (const id of new Set(ids)) {
			const fleet=COMMON.FLEET_WORKSPACE.lookup(workspace,id);
			if (!fleet) continue;
			for (const [slot,ship] of fleet.data.ships.entries()) {
				if (!ship?.mstId) continue;
				const {status,row}=inventory.linkedRow(dataset,ship.inventoryLink,index,ship.mstId);
				const entry={id,slot,status,key:id+':'+slot,master:ship.mstId,changes:[],apply:false};
				plan.push(entry);
				if (!row || !inventory.stable(row) || (ship.inventoryLink.masterId ?? ship.mstId)!==ship.mstId || !SHIPDATA[row.masterId]) {
					if (row) entry.status='unconfirmed';
					continue;
				}
				const remodel=status==='remodel';
				const next=FLEET_MODEL.getDefaultShip(row.masterId,slot,row.level);
				if (remodel && (ship.equips.some(equip=>equip?.mstId) ||
					next.slots.length!==ship.slots.length || !row.modernization)) {
					entry.status='blocked_remodel';
					entry.target=row.masterId;
					continue;
				}
				inventory.projectShip(next,row,dataset.id);
				const add=(field,value,old,group='ship')=>{
					if (value!=null && !same(value,old)) entry.changes.push({field,old,value,group,use:true});
				};
				if (remodel) add('mstId',row.masterId,ship.mstId);
				add('level',next.level,ship.level);
				if (row.modernization) {
					add('hpInit',next.hpInit,ship.hpInit);
					const currentHP=ship.hp===ship.hpInit ? next.hpInit : Math.min(ship.hp,next.hpInit);
					add('hp',currentHP,ship.hp);
				}
				for (const key of (remodel ? Object.keys(next.statsBase) : ['fp','tp','aa','ar','ev','asw','los','luk'])) {
					const master=SHIPDATA[row.masterId];
					if (key==='ev' || key==='los') {
						const field=key.toUpperCase();
						if (!Number.isFinite(master[field+'base']) || !Number.isFinite(master[field])) continue;
					} else if (!remodel && !row.modernization) continue;
					add(key,next.statsBase[key],ship.statsBase[key],'stat');
				}
				if (remodel || row.slots?.length===ship.slots.length) add('slots',next.slots,ship.slots);
				add('inventoryExpansion',row.expansion,ship.inventoryExpansion);
				entry.remodel=remodel;
				entry.status=entry.changes.length ? remodel ? 'remodel' : 'changed' : 'same';
				entry.apply=entry.status==='changed';
			}
		}
		return plan;
	}

	function apply(workspace,dataset,entries) {
		const selected=entries.filter(entry=>entry.apply && entry.changes.some(change=>entry.remodel||change.use));
		const commits=[];
		for (const entry of selected) {
			const fleet=COMMON.FLEET_WORKSPACE.lookup(workspace,entry.id);
			const ship=fleet.data.ships[entry.slot];
			const changes=entry.changes.filter(change=>entry.remodel||change.use);
			const newHP=changes.find(change=>change.field==='hpInit')?.value ?? ship.hpInit;
			const currentHP=changes.find(change=>change.field==='hp')?.value ?? ship.hp;
			if (changes.some(change=>change.field==='hpInit'||change.field==='hp') && currentHP>newHP) return false;
			const next={...ship,statsBase:{...ship.statsBase},statsEquip:{...ship.statsEquip}};
			for (const change of changes) {
				const target=change.group==='stat'?next.statsBase:next;
				target[change.field]=Array.isArray(change.value)?change.value.slice():change.value;
			}
			const defaults=FLEET_MODEL.getDefaultShip(next.mstId,entry.slot,next.level);
			next._levelPrev=next.level;
			next.statsDefault=defaults.statsDefault;
			if (entry.remodel) {
				Object.assign(next,{name:defaults.name,type:defaults.type,imgName:defaults.imgName,statsUnknown:defaults.statsUnknown,
					inventoryLink:{...ship.inventoryLink,dataset:dataset.id,masterId:next.mstId}});
			}
			FLEET_MODEL.updateEquipStats(next);
			commits.push([ship,next]);
		}
		for (const [ship,next] of commits) Object.assign(ship,next);
		return selected.length;
	}
	COMMON.INVENTORY_FLEET_UPDATE = {inspect,apply};
})();
