// Editor syntax colors: tokens get classes, the colored layer follows scrolling and tab switches, typing stays cheap.
const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events'),assert=require('node:assert/strict'),path=require('node:path');
(async()=>{const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);let browser;child.stderr.on('data',b=>process.stderr.write(b));
try{const [data]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(([code])=>{throw new Error('Fixture exited before ready: '+code);})]);browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);
await page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');
const editor=page.locator('#request-input'),layer=page.locator('#editor-highlight'),frame=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
await editor.fill("-- 메모\nSELECT `customer`, 'a;b' AS s, 12 FROM main.orders /* x */");await frame();
const spans=async cls=>layer.locator('.'+cls).allInnerTexts();
assert.deepEqual(await spans('tk-comment'),['-- 메모','/* x */']);assert.deepEqual(await spans('tk-keyword'),['SELECT','AS','FROM']);
assert.deepEqual(await spans('tk-string'),["'a;b'"]);assert.deepEqual(await spans('tk-ident'),['`customer`']);assert.deepEqual(await spans('tk-number'),['12']);
assert.equal(await layer.innerText(),await editor.inputValue(),'the layer shows exactly the editor text');
assert.equal(await editor.evaluate(e=>getComputedStyle(e).color),'rgba(0, 0, 0, 0)','editor text itself is transparent');
// WebKit (the macOS app) lays textarea lines out at whole pixels; a fractional line height drifts from the layer.
{const [a,b]=await Promise.all([editor,layer].map(l=>l.evaluate(e=>getComputedStyle(e).lineHeight)));assert.equal(a,b);assert.match(a,/^\d+px$/,'whole-pixel line height: '+a);}
// Long text: only visible lines are drawn and the layer follows scrolling.
await editor.fill(Array.from({length:400},(_,i)=>'SELECT '+i+' AS line_'+i).join('\n'));await editor.evaluate(e=>{e.scrollTop=200*20.8;e.dispatchEvent(new Event('scroll'));});await frame();
const drawn=await layer.innerText();assert(drawn.split('\n').length<40,'only visible lines are drawn');assert.match(drawn,/SELECT 200 AS line_200/);
const top=await layer.locator('div').evaluate(d=>d.getBoundingClientRect().top),box=await editor.boundingBox();assert(top<=box.y+box.height,'layer stays over the editor');
// Programmatic changes repaint: a new worksheet tab is empty, switching back shows the text again.
await page.click('.worksheet-add');await frame();assert.equal(await layer.innerText(),'');
await editor.fill('DELETE FROM main.orders');await frame();assert.deepEqual(await spans('tk-keyword'),['DELETE','FROM']);
// Typing stays cheap in a 400-line tab.
await page.locator('.worksheet-label',{hasText:'SQL 1'}).click();await editor.evaluate(e=>{e.focus();e.setSelectionRange(e.value.length,e.value.length);});
const t0=Date.now();await page.keyboard.type(' WHERE 1 = 1');await frame();const per=(Date.now()-t0)/12;assert(per<40,'ms per key: '+per);
assert.deepEqual(errors,[]);
console.log('Editor highlight browser checks passed: token colors, transparent editor text, visible-lines drawing with scroll sync, tab switch repaint, typing cost.');
}finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
