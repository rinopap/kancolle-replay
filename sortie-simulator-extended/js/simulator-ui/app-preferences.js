(() => {
	'use strict';
	const key='sim221_preferences';
	const defaults=Object.freeze({
		theme:'light',confirmClose:true,autoSave:false,image:'png',equipmentFrame:'standard',
		shipHover:true,itemHover:true,hoverDelay:0,defaultTrials:10000,deckAll:true,compareEquipment:false,ranks:{},
	});
	const options={theme:['light','dark','system'],image:['png','jpeg'],equipmentFrame:['standard','strong','rounded']};
	const integer=(v,min,max)=>Number.isInteger(v)&&v>=min&&v<=max;
	function valid(name,value) {
		if (options[name]) return options[name].includes(value);
		if (name==='defaultTrials') return integer(value,1,10000000);
		if (name==='hoverDelay') return integer(value,0,2000);
		if (name==='ranks') return !!value && typeof value==='object' && !Array.isArray(value) &&
			Object.entries(value).every(([type,rank])=>EQTDATA[type]?.isPlane && integer(rank,0,7));
		return typeof defaults[name]==='boolean' && typeof value==='boolean';
	}
	let saved;
	try { saved=JSON.parse(SORTIE_RELEASE.storage.getItem(key)); } catch { /* Use defaults if storage is unavailable. */ }
	const values=Vue.reactive({...defaults,...Object.fromEntries(Object.entries(saved?.version===1?saved.values||{}:{}).filter(([k,v])=>valid(k,v)))});
	const system=matchMedia('(prefers-color-scheme: dark)');
	let paletteFrame;
	function apply() {
		const root=document.documentElement;
		const theme=values.theme==='system' ? (system.matches?'dark':'light') : values.theme;
		if (root.dataset.theme!==theme) {
			root.classList.add('p3-palette-change');
			root.dataset.theme=theme;
			if (paletteFrame!=null) cancelAnimationFrame(paletteFrame);
			paletteFrame=requestAnimationFrame(()=>{
				paletteFrame=requestAnimationFrame(()=>{
					root.classList.remove('p3-palette-change');
					paletteFrame=null;
				});
			});
		}
		root.dataset.equipmentFrame=values.equipmentFrame;
	}
	function set(changes) {
		if (!Object.entries(changes).every(([name,value])=>valid(name,value))) return false;
		try { SORTIE_RELEASE.storage.setItem(key,JSON.stringify({version:1,values:{...values,...changes}})); }
		catch { return false; }
		Object.assign(values,changes);
		apply();
		return true;
	}
	const planeTypes=Object.keys(EQTDATA).filter(type=>EQTDATA[type].isPlane);
	const rank=type=>values.ranks[type] ?? (COMMON.INVENTORY?.state.data.settings.maxRank===false ? 0 : 7);
	COMMON.APP_PREFS={key,values,defaults,set,planeTypes,rank,reset:()=>set(defaults)};
	COMMON.downloadCanvas=async (canvas,filename)=>{
		try {
			const format=values.image;
			let output=canvas;
			if (format==='jpeg') {
				output=document.createElement('canvas');
				output.width=canvas.width; output.height=canvas.height;
				const context=output.getContext('2d');
				context.fillStyle=getComputedStyle(document.body).getPropertyValue('--ui-panel').trim() || '#ffffff';
				context.fillRect(0,0,output.width,output.height);
				context.drawImage(canvas,0,0);
			}
			const mime='image/'+format;
			const blob=await new Promise(resolve=>output.toBlob(resolve,mime,.92));
			if (!blob || blob.type!==mime) throw new Error('Unsupported image format');
			const url=URL.createObjectURL(blob);
			const link=document.createElement('a');
			link.href=url; link.download=filename.replace(/\.png$/i,format==='jpeg'?'.jpg':'.png');
			link.click();
			setTimeout(()=>URL.revokeObjectURL(url),1000);
		} catch {
			COMMON.UI_FILES?.showToast(COMMON.i18n.global.t('p221_image_failed'),'error');
		}
	};
	system.addEventListener('change',apply);
	apply();
})();
