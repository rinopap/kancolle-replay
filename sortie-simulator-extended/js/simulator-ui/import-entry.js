(() => {
	const target=new URL('simulator.html',location.href);
	if (!location.hash && /^\?s=[A-Za-z0-9_-]{1,128}$/.test(location.search)) target.search=location.search;
	if (!location.search && location.hash.length<=1400000 && /^#backup=[A-Za-z0-9+/]+={0,2}$/.test(location.hash)) target.hash=location.hash;
	location.replace(target.href);
})();
