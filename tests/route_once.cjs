// Playwright's {times:1} auto-unroute races the next request: one sent right after the handled one can stay paused forever (seen as a 30s idle timeout). Keep the route and fall back after first use instead.
const routeOnce=async(page,url,handler)=>{let used=false;await page.route(url,route=>{if(used)return route.fallback();used=true;return handler(route);});};
module.exports=routeOnce;
if(require.main===module){const fs=require('node:fs');const bad=fs.readdirSync(__dirname).filter(f=>f.endsWith('.cjs')&&f!=='route_once.cjs'&&/times\s*:\s*1\b/.test(fs.readFileSync(__dirname+'/'+f,'utf8')));if(bad.length){console.error('Use route_once.cjs instead of {times:1}:',bad.join(', '));process.exit(1);}console.log('No {times:1} routes in browser tests.');}
