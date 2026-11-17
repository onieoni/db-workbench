// CSV/XLSX import into a table through the ordinary change preview; SQLite fixture (writes allowed).
const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events'),assert=require('node:assert/strict'),path=require('node:path');
const C=require('./connections.cjs');
(async()=>{const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);let browser;child.stderr.on('data',b=>process.stderr.write(b));
try{const [data]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(([code])=>{throw new Error('Fixture exited before ready: '+code);})]);browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
await page.fill('#schema-filter','orders');const row=page.locator('.table-row:visible').filter({has:page.locator('.table-select[data-table="orders"]')}).first();
const importFile=async file=>{await row.click({button:'right'});const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.getByRole('menuitem',{name:'CSV / XLSX 가져오기…'}).click()]);await chooser.setFiles(file);await idle();};
const count=async()=>{await page.fill('#request-input','SELECT COUNT(*) AS n FROM main.orders');await page.click('#run-request');await idle();return page.locator('#results tbody td').first().innerText();};
// CSV: header names columns (case-insensitive), empty → NULL; preview first, nothing written yet.
await importFile({name:'orders.csv',mimeType:'text/csv',buffer:Buffer.from('﻿ID,Customer,amount\r\n201,"새 고객, 1",5000\r\n202,,\r\n')});
await page.locator('#preview-dialog').waitFor();assert.match(await page.locator('#preview-context').innerText(),/insert · 대상 2행/);
assert.match(await page.locator('#preview-sql').innerText(),/INSERT INTO `main`.`orders` \(`id`, `customer`, `amount`\)/);
await page.locator('[data-close="preview-dialog"]').first().click();assert.equal(await count(),'150','closing the preview writes nothing');
await importFile({name:'orders.csv',mimeType:'text/csv',buffer:Buffer.from('id,customer,amount\n201,"새 고객, 1",5000\n202,,\n')});
await page.click('#confirm-write');await idle();assert.equal(await count(),'152');
// XLSX written by the grid's own exporter imports back (round trip of this app's file format).
const xlsx=await page.evaluate(async()=>Array.from(new Uint8Array(await ResultGrid.exportBlob('xlsx',['id','customer','amount'],[[203,'엑셀 고객',7000],[204,'숫자 문자열','8000']]).arrayBuffer())));
await importFile({name:'orders.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:Buffer.from(xlsx)});
await page.locator('#preview-dialog').waitFor();assert.match(await page.locator('#preview-sql').innerText(),/203, '엑셀 고객', 7000/);await page.click('#confirm-write');await idle();assert.equal(await count(),'154');
// Problems are reported before any preview: row/column named, nothing written.
await importFile({name:'bad.csv',mimeType:'text/csv',buffer:Buffer.from('id,amount\n205,많음\n')});
assert.match(await page.locator('#notice').innerText(),/2행 amount: 정수 값/);assert.equal(await page.locator('#preview-dialog').isVisible(),false);
await importFile({name:'bad.csv',mimeType:'text/csv',buffer:Buffer.from('id,nope\n205,1\n')});assert.match(await page.locator('#notice').innerText(),/테이블에 없는 컬럼입니다: nope/);
assert.equal(await count(),'154');
// Read-only connections do not offer import.
const pg=await C.idByName(page,'PostgreSQL');
await page.evaluate(async id=>{const call=(path,body)=>fetch('/api'+path,{method:'POST',headers:{'X-DB-Workbench':'1','Content-Type':'application/json'},body:JSON.stringify(body)}).then(r=>r.json());const c=state.connections.find(x=>x.id===id);await call('/connections',{...c,allowWrites:false});},pg);await page.reload();await require('./browser_start.cjs')(page);await idle();
await C.pick(page,pg);await idle();await page.fill('#schema-filter','orders');
const pgRow=page.locator('.connection-branch[data-connection="'+pg+'"] .table-row:visible').filter({has:page.locator('.table-select[data-table="orders"]')}).first();
await pgRow.click({button:'right'});assert.equal(await page.getByRole('menuitem',{name:/가져오기/}).count(),0);await page.keyboard.press('Escape');
assert.deepEqual(errors,[]);
console.log('Import browser checks passed: CSV preview without writing, confirm applies, XLSX round trip from the grid exporter, row/column errors, read-only connections hide import.');
}finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
