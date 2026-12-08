(() => {
	'use strict';

	const version = 1;
	const minimum = 4;
	const limit = 10;
	const types = [0, 7, 1, 2, 3];
	const roles = ['main', 'escort', 'normalSupport', 'bossSupport'];
	const legacyKeys = { main: 'fleetFMain', normalSupport: 'fleetFSupportN', bossSupport: 'fleetFSupportB' };
	const copy = value => JSON.parse(JSON.stringify(value));
	const combined = type => [1, 2, 3].includes(+type);
	const defaultName = index => ({ en: 'Fleet ' + (index + 1), ja: '第' + (index + 1) + '艦隊' });
	const blank = () => Object.assign(FLEET_MODEL.getBlankFleet({ isPlayer: true }),{ workspaceFleet: true });
	const entry = (id, data = blank(), name = '') => ({ id, name, data });
	const lookup = (workspace, id) => workspace.fleets.find(fleet => fleet.id === id);
	const assigned = (workspace, role) => lookup(workspace, workspace.deployment[role]);

	function create() {
		return {
			fleets: Array.from({ length: minimum }, (_, index) => entry('fleet-' + (index + 1))),
			deployment: {
				type: 0, formation: 1,
				main: 'fleet-1', escort: 'fleet-2', normalSupport: 'fleet-3', bossSupport: 'fleet-4',
				normalSupportEnabled: true, bossSupportEnabled: true,
			},
		};
	}

	function valid(saved) {
		if (!saved || saved.version !== version || !Array.isArray(saved.fleets) ||
			saved.fleets.length < 1 || saved.fleets.length > limit || !saved.deployment) return false;
		const ids = new Set();
		for (const fleet of saved.fleets) {
			if (!fleet || typeof fleet.id !== 'string' || !fleet.id || ids.has(fleet.id) ||
				typeof fleet.name !== 'string' || !fleet.data || !Array.isArray(fleet.data.ships) ||
				fleet.data.ships.length > 7 || fleet.data.shipsEscort != null ||
				fleet.data.ships.some(ship => ship != null && (!ship || !Array.isArray(ship.equips)))) return false;
			ids.add(fleet.id);
		}
		const d = saved.deployment;
		return types.includes(d.type) && Number.isFinite(+d.formation) && ids.has(d.main) &&
			roles.slice(1).every(role => d[role] === null || ids.has(d[role])) &&
			typeof d.normalSupportEnabled === 'boolean' && typeof d.bossSupportEnabled === 'boolean';
	}

	function validSave(save) {
		if (!save || typeof save !== 'object' || Array.isArray(save)) return false;
		if (Object.hasOwn(save,'fleetWorkspace') && !valid(save.fleetWorkspace)) return false;
		const shared=save.simSlotsShare;
		return !shared || (Array.isArray(shared.slots) && shared.slots.length <= 7 && shared.slots.every(slot=>!slot ||
			(slot.save && !Object.hasOwn(slot.save,'simSlotsShare') && validSave(slot.save))));
	}

	function materializeFleet(saved) {
		const fleet = blank();
		if (saved) CONVERT.loadSaveFleet(copy(saved), fleet);
		return fleet;
	}

	function decode(saved) {
		if (!valid(saved)) throw new Error('Unsupported fleet workspace');
		const fleets=saved.fleets.map(fleet => entry(fleet.id,materializeFleet(fleet.data),fleet.name));
		for (let n=1; fleets.length<minimum; n++) {
			const id='fleet-restored-'+n;
			if (!fleets.some(fleet=>fleet.id===id)) fleets.push(entry(id));
		}
		return {
			fleets,
			deployment: Object.fromEntries(['type','formation',...roles,'normalSupportEnabled','bossSupportEnabled']
				.map(key => [key, saved.deployment[key]])),
		};
	}

	function single(fleet, type, ships) {
		return { ...fleet, type, combined: false, isPlayer: true, isSupport: false, ships, shipsEscort: null };
	}

	function migrate(saved) {
		const workspace = create();
		const main = materializeFleet(saved.fleetFMain);
		workspace.fleets[0].data = single(main, main.type === 7 ? 7 : 0, main.ships);
		if (main.shipsEscort) workspace.fleets[1].data = single(blank(), 0, main.shipsEscort);
		for (const [index, role] of [[2,'normalSupport'], [3,'bossSupport']]) {
			workspace.fleets[index].data = materializeFleet(saved[legacyKeys[role]]);
			workspace.deployment[role + 'Enabled'] = !!saved[role === 'normalSupport' ? 'useSupportN' : 'useSupportB'];
		}
		workspace.deployment.type = main.type;
		workspace.deployment.formation = main.formation ?? 1;
		return workspace;
	}

	function encode(workspace) {
		return {
			version,
			fleets: workspace.fleets.map(({ id, name, data }) => ({
				id, name, data: {
					...CONVERT.uiToSaveFleet(data),
					ships: data.ships.map(ship => CONVERT.uiToSaveShip({ ...ship, active: true })),
				},
			})),
			deployment: { ...workspace.deployment },
		};
	}

	function setType(workspace, type) {
		type = +type;
		if (!types.includes(type)) return;
		const d = workspace.deployment;
		d.type = type;
		if (combined(type) && +d.formation < 10) d.formation = 14;
		if (!combined(type) && +d.formation > 10) d.formation = 1;
	}

	// Compatibility view for existing bonus/settings/editor callers. Edits go to the pool.
	function roleView(workspace, role) {
		const fallback = blank();
		const current = () => assigned(workspace, role)?.data || fallback;
		const d = workspace.deployment;
		const main = role === 'main';
		return {
			isPlayer: main, isSupport: !main, isEnemy: false, isFriend: false,
			workspaceFleet: true, workspaceRole: role,
			get type() { return main ? d.type : current().type; },
			set type(value) { if (main) setType(workspace, value); else current().type = +value; },
			get combined() { return main && combined(d.type); },
			set combined(value) { /* derived from type */ },
			get ships() { return current().ships; },
			set ships(value) { current().ships = value; },
			get shipsEscort() {
				return this.combined ? assigned(workspace, 'escort')?.data.ships || [] : null;
			},
			set shipsEscort(value) {
				const escort = assigned(workspace, 'escort');
				if (escort && value) escort.data.ships = value;
			},
			get formation() { return main ? d.formation : current().formation; },
			set formation(value) { if (main) d.formation = value; else current().formation = value; },
		};
	}

	function replaceRole(workspace, role, fleet) {
		const slot = assigned(workspace, role);
		if (slot) slot.data = single(fleet, fleet.type === 7 ? 7 : 0, fleet.ships);
	}

	function resolve(ui) {
		const workspace = ui.fleetWorkspace;
		if (!workspace) return ui;
		const result = Object.create(ui);
		for (const [role,key] of Object.entries(legacyKeys)) {
			const view = roleView(workspace, role);
			const fleet = { ...view, ships: copy(view.ships),
				shipsEscort: view.combined ? copy(view.shipsEscort || []) : null };
			if (role === 'main' && +view.type !== 7 && fleet.ships[6]) fleet.ships[6].active = false;
			Object.defineProperty(result,key,{ value: fleet });
		}
		return result;
	}

	function violations(workspace) {
		const d = workspace.deployment;
		const problems = [];
		for (const role of roles) {
			if (role === 'escort' && !combined(d.type)) continue;
			if (role.endsWith('Support') && (!d[role + 'Enabled'] || !d[role])) continue;
			const fleet = assigned(workspace, role);
			if (!fleet) { problems.push({ role, error: 'missing' }); continue; }
			const capacity = role === 'main' && d.type === 7 ? 7 : 6;
			if (fleet.data.ships.slice(capacity).some(ship => ship?.mstId)) problems.push({ role, error: 'capacity' });
		}
		return problems;
	}

	function add(workspace, sourceId) {
		if (workspace.fleets.length >= limit) return null;
		const source = sourceId && lookup(workspace, sourceId);
		if (sourceId && !source) return null;
		const id = crypto.randomUUID();
		workspace.fleets.push(source ? entry(id, copy(source.data), source.name) : entry(id));
		return id;
	}

	function removalRequired(deployment,role) {
		return role==='main' || (role==='escort' && combined(deployment.type));
	}

	function removalDeployment(workspace,id,replacements) {
		const d = workspace.deployment;
		if (workspace.fleets.length<=minimum || !lookup(workspace,id)) return null;
		const draft={...d};
		for (const role of roles.filter(role=>d[role]===id)) {
			const replacement=replacements?.[role] || null;
			if (replacement===id || (!replacement && removalRequired(d,role))) return null;
			if (replacement) {
				const fleet=lookup(workspace,replacement);
				const capacity=role==='main'&&d.type===7 ? 7 : 6;
				const active=removalRequired(d,role) || d[role+'Enabled'];
				if (!fleet || (active&&fleet.data.ships.slice(capacity).some(ship=>ship?.mstId))) return null;
			}
			draft[role]=replacement;
			if (!replacement && role.endsWith('Support')) draft[role+'Enabled']=false;
		}
		return draft;
	}

	function remove(workspace,id,replacements) {
		const deployment=removalDeployment(workspace,id,replacements);
		if (!deployment) return false;
		Object.assign(workspace.deployment,deployment);
		workspace.fleets.splice(workspace.fleets.findIndex(fleet => fleet.id === id), 1);
		return true;
	}

	function move(workspace, id, target, position = 'before') {
		const from = workspace.fleets.findIndex(fleet => fleet.id === id);
		if (id === target || from < 0 || !lookup(workspace,target)) return false;
		const [fleet] = workspace.fleets.splice(from,1);
		const index = workspace.fleets.findIndex(candidate => candidate.id === target);
		workspace.fleets.splice(index + (position === 'after' ? 1 : 0), 0, fleet);
		return true;
	}

	function stripPrivate(save) {
		// External links keep the legacy deployment snapshot and omit the local fleet workspace.
		delete save.fleetWorkspace;
		for (const key of Object.values(legacyKeys)) {
			for (const ship of [...(save[key]?.ships || []), ...(save[key]?.shipsEscort || [])]) {
				if (ship) {
					delete ship.inventoryLink;
					delete ship.inventoryExpansion;
				}
			}
		}
		for (const fleet of [
			...(save.fleetsFFriend || []).map(comp=>comp.fleet),
			...(save.battles || []).flatMap(battle=>(battle.enemyComps || []).map(comp=>comp.fleet)),
		]) for (const ship of [...(fleet?.ships || []), ...(fleet?.shipsEscort || [])]) {
			if (ship) { delete ship.inventoryLink; delete ship.inventoryExpansion; }
		}
		return save;
	}

	COMMON.FLEET_WORKSPACE = {
		create, valid, validSave, decode, encode, migrate, setType, roleView, replaceRole, resolve, violations,
		add, remove, removalRequired, removalDeployment, move, stripPrivate, lookup, assigned, defaultName, blank, combined, roles, minimum, limit,
	};
})();
