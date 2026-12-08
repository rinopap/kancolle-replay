(() => {
	'use strict';
	const ships = {
		BB:'p21_ship_bb', FBB:'p21_ship_fbb', BBV:'p21_ship_bbv',
		CV:'p21_ship_cv', CVL:'p21_ship_cvl', CVB:'p21_ship_cvb',
		CA:'p21_ship_ca', CAV:'p21_ship_cav', CL:'p21_ship_cl',
		CLT:'p21_ship_clt', CT:'p21_ship_ct',
		DD:'p21_ship_dd', DE:'p21_ship_de', SS:'p21_ship_ss',
		SSV:'p21_ship_ssv', AV:'p21_ship_av', LHA:'p21_ship_lha',
		AO:'p21_ship_ao', AR:'p21_ship_ar', AS:'p21_ship_as', AT:'p21_ship_at',
	};
	const groups = {
		guns:'p21_group_guns', torpedo:'p21_group_torpedo',
		aircraft:'p21_group_aircraft', asw:'p21_group_asw', radar:'p21_group_radar',
		landing:'p21_group_landing', other:'p21_group_other',
	};
	const types = {
		1:['guns','p21_item_1'], 101:['guns','p21_item_101'],
		2:['guns','p21_item_2'], 3:['guns','p21_item_3'], 38:['guns','p21_item_38'],
		4:['guns','p21_item_4'], 95:['guns','p21_item_95'], 104:['guns','p21_item_104'],
		18:['guns','p21_item_18'], 19:['guns','p21_item_19'],
		5:['torpedo','p21_item_5'], 32:['torpedo','p21_item_32'], 22:['torpedo','p21_item_22'],
		6:['aircraft','p21_item_6'], 7:['aircraft','p21_item_7'], 8:['aircraft','p21_item_8'],
		9:['aircraft','p21_item_9'], 94:['aircraft','p21_item_94'],
		10:['aircraft','p21_item_10'], 11:['aircraft','p21_item_11'], 41:['aircraft','p21_item_41'],
		45:['aircraft','p21_item_45'], 47:['aircraft','p21_item_47'], 48:['aircraft','p21_item_48'],
		49:['aircraft','p21_item_49'], 53:['aircraft','p21_item_53'], 25:['aircraft','p21_item_25'],
		26:['aircraft','p21_item_26'], 56:['aircraft','p21_item_56'], 57:['aircraft','p21_item_57'], 59:['aircraft','p21_item_59'],
		14:['asw','p21_item_14'], 40:['asw','p21_item_40'], 15:['asw','p21_item_15'],
		12:['radar','p21_item_12'], 13:['radar','p21_item_13'], 93:['radar','p21_item_93'], 51:['radar','p21_item_51'],
		24:['landing','p21_item_24'], 46:['landing','p21_item_46'], 37:['landing','p21_item_37'], 52:['landing','p21_item_52'],
		17:['other','p21_item_17'], 21:['other','p21_item_21'], 23:['other','p21_item_23'],
		27:['other','p21_item_27'], 28:['other','p21_item_28'], 29:['other','p21_item_29'],
		30:['other','p21_item_30'], 31:['other','p21_item_31'], 33:['other','p21_item_33'],
		34:['other','p21_item_34'], 35:['other','p21_item_35'], 36:['other','p21_item_36'],
		39:['other','p21_item_39'], 42:['other','p21_item_42'], 43:['other','p21_item_43'],
		44:['other','p21_item_44'], 50:['other','p21_item_50'], 54:['other','p21_item_54'],
		99:['other','p21_item_99'],
	};
	function equipmentType(item) {
		if (+item.type === DEPTHCHARGE && item.isDCProjector) return '15-projector';
		if (+item.type === DEPTHCHARGE && item.isDCOnly) return '15-charge';
		return Object.hasOwn(types,item.type) ? String(item.type) : 'unknown';
	}
	types['15-projector']=['asw','p21_item_15_projector'];
	types['15-charge']=['asw','p21_item_15_charge'];
	types.unknown=['other','p21_item_unknown'];
	function shipSide(id) {
		id=+id;
		if ((id>=3001 && id<=3008) || (id>=9000 && id<=9999)) return 'other';
		return COMMON.isShipIdPlayable(id) ? 'ally' : 'enemy';
	}
	COMMON.PICKER_CATEGORIES = {ships,groups,types,equipmentType,shipSide};
})();
