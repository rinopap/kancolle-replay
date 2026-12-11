// Shared import validation. Only fields explicitly converted below reach the simulator.
const SORTIE_IMPORT = (() => {
	const fail = (path,reason) => { throw new Error(path+' — '+reason); };
	const object = (v,p) => v && typeof v==='object' && !Array.isArray(v) ? v : fail(p,'object / オブジェクトが必要');
	function number(v,p,min,max,integer=true) {
		if (typeof v==='string' && /^-?\d+(\.\d+)?$/.test(v)) v=Number(v);
		if (!Number.isFinite(v) || (integer&&!Number.isInteger(v)) || v<min || v>max) fail(p,'out of range / 範囲外');
		return v;
	}
	function master(v,p,data) {
		const id=number(v,p,1,99999);
		if (!Object.hasOwn(data,id)) fail(p,'unknown ID / 未登録ID');
		return id;
	}
	function equipment(item,p) {
		object(item,p);
		const eq={id:master(item.id,p+'.id',EQDATA)};
		for (const [k,max] of [['rf',10],['mas',7],['ac',999],['count',999]]) if (item[k]!=null) eq[k]=number(item[k],p+'.'+k,0,max);
		if (eq.ac!=null && eq.count!=null && eq.ac!==eq.count) fail(p+'.ac/count','conflict / 数値が不一致');
		return eq;
	}
	function deck(raw,warnings) {
		object(raw,'JSON');
		if (raw.version!=null && +raw.version!==4) fail('version','unsupported / 未対応');
		const out={}; const warn=k=>warnings.add(k);
		for (const [k,v] of Object.entries(raw)) {
			if (v==null) continue;
			if (['t','hqlv','s','version'].includes(k)) {out[k]=v;continue;}
			if (!/^[fa]\d+$/.test(k)) {warn(k);continue;}
			if (!/^(f[1-4]|a[1-3])$/.test(k)) fail(k,'unsupported index / 対象外番号');
			object(v,k);
			const row=out[k]={};
			for (const [key,val] of Object.entries(v)) {
				const p=k+'.'+key;
				if (val==null) continue;
				if (key==='name') {if(typeof val!=='string'||val.length>200) fail(p,'name / 名称');row.name=val;continue;}
				if (k[0]==='a') {
					if(key==='mode'){row.mode=number(val,p,0,3);warn(p+' = '+row.mode);continue;}
					if(key!=='items'){warn(p+' = '+JSON.stringify(val).slice(0,80));continue;}
					row.items={};for(const [slot,item] of Object.entries(object(val,p))) {
						if(!/^i[1-4]$/.test(slot)) fail(p+'.'+slot,'slot / スロット');if(item) row.items[slot]=equipment(item,p+'.'+slot);
					}
					continue;
				}
				if(key==='t'){row.t=number(val,p,0,7);if(![0,1,2,3,7].includes(row.t))fail(p,'fleet type / 艦隊種別');continue;}
				if(!/^s[1-7]$/.test(key)){if(/^s\d+$/.test(key))fail(p,'slot / スロット');warn(p);continue;}
				object(val,p);const ship=row[key]={id:master(val.id,p+'.id',SHIPDATA),items:{}};
				for(const [field,limit] of [['lv',999],['hp',9999],['luck',999],['asw',999]]) if(val[field]!=null) ship[field]=number(val[field],p+'.'+field,field==='lv'?1:-1,limit);
				if(val.exa!=null){if(typeof val.exa!=='boolean') fail(p+'.exa','boolean / 真偽値');ship.exa=val.exa;}
				const slots=SHIPDATA[ship.id].SLOTS.length;
				for(const [slot,item] of Object.entries(object(val.items??{},p+'.items'))){
					if(!item)continue;
					if(slot==='ix' ? val.exa===false : !/^i[1-6]$/.test(slot)||+slot.slice(1)>slots) fail(p+'.items.'+slot,'slot / スロット不一致');
					ship.items[slot]=equipment(item,p+'.items.'+slot);
					const ac=ship.items[slot].ac;if(ac!=null&&slot!=='ix'&&ac!==SHIPDATA[ship.id].SLOTS[+slot.slice(1)-1])warn(p+'.items.'+slot+'.ac = '+ac+' (input / 指定値)');
				}
				for(const field of Object.keys(val)) if(!['id','lv','hp','luck','asw','exa','items'].includes(field)) warn(k+'.*.'+field);
			}
			if(k[0]==='a' && !row.items) fail(k+'.items','equipment slots required / 装備欄が必要');
		}
		const t=out.t??out.f1?.t;
		if(t!=null && (![0,1,2,3,7].includes(+t)||(out.t!=null&&out.f1?.t!=null&&+out.t!==out.f1.t))) fail('t / f1.t','fleet type conflict / 艦種別不一致');
		out.t=t;if(out.hqlv!=null) number(out.hqlv,'hqlv',1,999);
		return out;
	}
	function form(v,p){const n=number(v,p,1,14);if(![1,2,3,4,5,6,11,12,13,14].includes(n))fail(p,'formation / 陣形');return n;}
	function cells(s) {
		object(s,'s');number(s.a,'s.a',1,999);number(s.i,'s.i',1,99);
		if(!Array.isArray(s.c)||!s.c.length||s.c.length>9)fail('s.c','1–9 battles / 戦闘');
		const seen=new Set();
		return s.c.map((cell,i)=>{
			const p='s.c['+i+']';
			const cellId=number(cell.c,p+'.c',1,9999); if(seen.has(cellId))fail(p+'.c','duplicate / 番号重複');seen.add(cellId);
			function ships(f,k){
				if(!Array.isArray(f?.s)||!f.s.length||f.s.length>6)fail(p+'.'+k+'.s','1–6 ships / 隻');
				return f.s.map((ship,j)=>{
					const q=p+'.'+k+'.s['+j+']';const id=master(ship.id,q+'.id',SHIPDATA);
					if(COMMON.isShipIdPlayable(id))fail(q+'.id','enemy ID required / 敵艦IDが必要');
					if(!Array.isArray(ship.items)||ship.items.length>6)fail(q+'.items','equipment / 装備');
					return {mstId:id,equips:ship.items.map((e,n)=>e==null||e.id===0?null:{mstId:master(e.id,q+'.items['+n+'].id',EQDATA)})};
				});
			}
			const fleet={type:cell.f2?1:0,version:2,formation:form(cell.ef,p+'.ef'),ships:ships(cell.f1,'f1')};
			if(cell.f2)fleet.shipsEscort=ships(cell.f2,'f2');
			return {id:number(cell.c,p+'.c',1,9999),formation:form(cell.pf,p+'.pf'),nodeType:0,enemyComps:[{rate:0,fleet}]};
		});
	}
	function sharedURL(text) {
		if(text.length>1400008||/[\u0000-\u0020\u007f\\]/.test(text)||/\/(?:\.|%2e)(?:\.|%2e)?(?:\/|$)/i.test(text))fail('URL','invalid / 不正');
		const u=new URL(text);
		if(u.protocol!=='https:'||u.username||u.password||!['kc3kai.github.io','rinopap.github.io'].includes(u.host)||
			!/^\/kancolle-replay\/(sortie-simulator-extended\/)?(index\.html|simulator\.html)?$/.test(u.pathname))fail('URL','unsupported address / 対象外');
		if(/^\?s=[A-Za-z0-9_-]{1,128}$/.test(u.search)&&!u.hash)return {token:u.search.slice(3)};
		if(!u.search&&/^#backup=[A-Za-z0-9+/]+={0,2}$/.test(u.hash))return {backup:u.hash.slice(8)};
		fail('URL','expected ?s= or #backup= / 共有形式を確認');
	}
	async function fetchBackup(token,signal) {
		const r=await fetch('https://kcrdb.hitomaru.dev/simulators/'+encodeURIComponent(token)+'/data',{signal,credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});
		if(!r.ok) fail('KCRDB','HTTP '+r.status);
		const reader=r.body.getReader(),decoder=new TextDecoder();let size=0,text='';
		for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>1400000){await reader.cancel();fail('KCRDB','size / 容量超過');}text+=decoder.decode(value,{stream:true});}
		return text+decoder.decode();
	}
	return {deck,cells,sharedURL,fetchBackup,form,master,number,fail};
})();
function readSharedRoute(save) {
	const {number,form,master,fail}=SORTIE_IMPORT;
	const list=(v,p,max)=>Array.isArray(v)&&v.length<=max?v:fail(p,'array limit / 配列上限');
	const bool=(v,p)=>typeof v==='boolean'?v:fail(p,'boolean / 真偽値');
	const numeric=(v,p,max)=>number(v,p,0,max,false);
	function ships(input,path,version) {
		return list(input,path,7).map((v,i)=>{
			if(v==null||v.mstId===0)return null;
			const p=path+'['+i+']',s={mstId:master(v.mstId,p+'.mstId',SHIPDATA)};
			for(const k of ['level','hp','hpInit','morale','fuelInit','ammoInit','bonusDmg','bonusAcc','bonusEva','bonusDmgDebuff'])if(v[k]!=null)s[k]=numeric(v[k],p+'.'+k,9999);
			if(COMMON.isShipIdPlayable(s.mstId))fail(p+'.mstId','enemy ID required / 敵艦IDが必要');
			if(v.statsBase){
				s.statsBase={};
				for(const [k,n] of Object.entries(v.statsBase)){
					if(!['fp','tp','aa','ar','ev','asw','los','luk','tacc','range'].includes(k))fail(p+'.statsBase.'+k,'unsupported / 未対応');
					s.statsBase[k]=numeric(n,p+'.statsBase.'+k,9999);
				}
			}
			if(v.slots)s.slots=list(v.slots,p+'.slots',6).map(n=>number(n,p+'.slots',0,999));
			s.equips=list(v.equips,p+'.equips',6).map((e,j)=>{
				if(!e||!e.mstId)return null;
				const q=p+'.equips['+j+']',id=number(e.mstId,q+'.mstId',1,99999);
                const eq={mstId:master(version===1?CONVERT._convertEquipId20221109(id):id,q,EQDATA)};
				if(e.level!=null)eq.level=number(e.level,q+'.level',0,10);
				if(e.rank!=null)eq.rank=number(e.rank,q+'.rank',0,7);
				for(const k of ['bonusDmg','bonusAcc'])if(e[k]!=null && e[k]!=='')eq[k]=numeric(e[k],q+'.'+k,9999);
                for(const k of Object.keys(e))if(!['mstId','level','rank','bonusDmg','bonusAcc'].includes(k)&&e[k])fail(q+'.'+k,'unsupported modifier / 未対応補正');
				return eq;
			});
			for(const k of ['isFaraway','neverFCF','retreatOnChuuha','noRetreatOnTaiha'])if(v[k]!=null)s[k]=bool(v[k],p+'.'+k);
			for(const k of Object.keys(v))if(!Object.hasOwn(s,k)&&v[k]&&!['inventoryLink','inventoryExpansion','neverFCF','retreatOnChuuha','noRetreatOnTaiha'].includes(k))fail(p+'.'+k,'unsupported modifier / 未対応補正');
			return s;
		});
	}
	const branches=(v,p)=>list(v??[],p,9).map(b=>({targetId:number(b.targetId,p,1,999999999),rate:numeric(b.rate,p,100)}));
	const battles=list(save.battles,'battles',9).map((v,i)=>{
		const p='battles['+i+']',b={id:number(v.id,p+'.id',1,999999999),formation:form(v.formation,p+'.formation'),nodeType:number(v.nodeType,p+'.nodeType',1,6)};
		if(![1,2,4,6].includes(b.nodeType))fail(p+'.nodeType','unsupported / 未対応');
		for(const k of ['doNB','subOnly','useBalloon','useAtoll','useSmoke','useAnchorageRepair','nextOff','isStray','formationUseLAIfNoSpAttack'])if(v[k]!=null)b[k]=bool(v[k],p+'.'+k);
		for(const k of ['offrouteRate','addCostFuel','addCostAmmo','addCostMax','forceEngagement'])if(v[k]!=null)b[k]=numeric(v[k],p+'.'+k,100);
		for(const k of ['routeX','routeY'])if(v[k]!=null)b[k]=number(v[k],p+'.'+k,-99999,99999,false);
		if(v.doNBCond!=null){if(!['','flagsunk','A','B','S'].includes(v.doNBCond))fail(p+'.doNBCond','unsupported / 未対応');b.doNBCond=v.doNBCond;}
		b.branches=branches(v.branches,p+'.branches');
		for(const k of Object.keys(v))if(!Object.hasOwn(b,k)&&v[k]!=null&&!['ind','enemyComps','lbasWaves','useNormalSupport'].includes(k))fail(p+'.'+k,'unsupported / 未対応');
		b.enemyComps=list(v.enemyComps,p+'.enemyComps',12).map((c,j)=>{
			const q=p+'.enemyComps['+j+']',f=c.fleet;
			if(!f)return {rate:numeric(c.rate,q+'.rate',Number.MAX_SAFE_INTEGER),fleet:null};
            const version=number(f.version??1,q+'.version',1,2);
			const fleet={version:2,type:number(f.type,q+'.type',0,3),formation:form(f.formation,q+'.formation'),ships:ships(f.ships,q+'.ships',version)};
			if(f.shipsEscort)fleet.shipsEscort=ships(f.shipsEscort,q+'.shipsEscort',version);
			return {rate:numeric(c.rate,q+'.rate',Number.MAX_SAFE_INTEGER),fleet};
		});
		if(!b.enemyComps.length)fail(p+'.enemyComps','empty / 空');
		return b;
	});
	if(!battles.length)fail('battles','empty / 空');
	const ids=new Set(battles.map(b=>b.id)),startBranches=branches(save.startBranches,'startBranches');
	if(ids.size!==battles.length||[...startBranches,...battles.flatMap(b=>b.branches)].some(b=>!ids.has(b.targetId)))fail('branches','invalid reference / 参照不整合');
	const startRoute={nextOff:false,x:null,y:null};
	if(save.startRoute){if(save.startRoute.nextOff!=null)startRoute.nextOff=bool(save.startRoute.nextOff,'startRoute.nextOff');for(const k of ['x','y'])if(save.startRoute[k]!=null)startRoute[k]=number(save.startRoute[k],'startRoute.'+k,-99999,99999,false);}
	return {battles,startBranches,startRoute};
}
