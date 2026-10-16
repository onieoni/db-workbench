// ER diagram from the collected snapshot: table neighborhood, whole schema, highlight, zoom/fit, properties, SVG save.
const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
(async()=>{const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py'),'--fk']);let browser;child.stderr.on('data',b=>process.stderr.write(b));
try{const [data]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(([code])=>{throw new Error('Fixture exited before ready: '+code);})]);browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
let runs=0;page.on('request',r=>{if(/\/(execute|query|schema)$/.test(new URL(r.url()).pathname))runs++;});
await page.fill('#schema-filter','order_lines');
const row=page.locator('.table-row:visible').filter({has:page.locator('.table-select[data-table="order_lines"]')}).first();
await row.click({button:'right'});await page.getByRole('menuitem',{name:'ER 다이어그램 (주변 테이블)'}).click();
await page.locator('#er-dialog').waitFor();
const tables=()=>page.locator('#er-canvas .er-table').evaluateAll(g=>g.map(x=>x.dataset.key).sort());
assert.deepEqual(await tables(),['main.order_lines','main.orders']);assert.equal(await page.locator('#er-canvas .er-edge').count(),1);
assert.match(await page.locator('#er-meta').innerText(),/테이블 2개 · 관계 1개/);assert.equal(await page.locator('#er-title').innerText(),'main.order_lines 주변');
assert.equal(await page.locator('.er-table[data-key="main.order_lines"]').evaluate(g=>g.classList.contains('er-selected')),true,'focus table starts highlighted');
// Layout: the referenced table (orders) sits left of the referencing one.
const x=k=>page.locator(`.er-table[data-key="${k}"]`).evaluate(g=>g.getBoundingClientRect().left);assert((await x('main.orders'))<(await x('main.order_lines')));
// Click highlights the table's relations; zoom changes the viewBox and fit restores it.
await page.locator('.er-table[data-key="main.orders"]').click();assert.equal(await page.locator('.er-edge.er-active').count(),1);
const vb=()=>page.locator('#er-canvas svg').getAttribute('viewBox');const fitted=await vb();
await page.click('#er-zoom-in');assert.notEqual(await vb(),fitted);await page.click('#er-fit');assert.equal(await vb(),fitted);
// Whole schema view and back to the neighborhood of the clicked table.
await page.selectOption('#er-hops','0');assert.deepEqual(await tables(),['main.empty_table','main.order_lines','main.orders']);assert.equal(await page.locator('#er-title').innerText(),'main 전체');
await page.selectOption('#er-hops','1');assert.deepEqual(await tables(),['main.order_lines','main.orders'],'neighborhood of the last clicked table');
// SVG download is a standalone file with the tables.
const [download]=await Promise.all([page.waitForEvent('download'),page.click('#er-save')]);const svg=fs.readFileSync(await download.path(),'utf8');
assert.match(download.suggestedFilename(),/^er-main\.orders-\d{14}\.svg$/);assert(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')&&svg.includes('order_lines'));
// Enter on a table opens its properties over the diagram.
await page.locator('.er-table[data-key="main.orders"]').focus();await page.keyboard.press('Enter');await page.locator('#table-dialog').waitFor();
assert.equal(await page.locator('#table-dialog-title').innerText(),'main.orders');await page.locator('[data-close="table-dialog"]').click();
await page.locator('[data-close="er-dialog"]').click();
// Schema branch menu opens the whole-schema diagram.
await page.fill('#schema-filter','');const scope=page.locator('.connection-branch details[data-branch="scope:main"] > summary').first();
await scope.click({button:'right'});await page.getByRole('menuitem',{name:'ER 다이어그램 (스키마 전체)'}).click();await page.locator('#er-dialog').waitFor();
assert.equal(await page.locator('#er-canvas .er-table').count(),3);assert.equal(runs,0,'the diagram never queries the DB');
assert.deepEqual(errors,[]);
console.log('ER diagram browser checks passed: table neighborhood, parent-left layout, highlight, zoom/fit, whole schema, SVG save, properties from Enter, schema menu, no DB calls.');
}finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
