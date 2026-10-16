// Structure editor turns edits into DDL for the normal preview; schema compare shows differences from stored snapshots.
const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events'),assert=require('node:assert/strict'),path=require('node:path');
const C=require('./connections.cjs');
(async()=>{const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);let browser;child.stderr.on('data',b=>process.stderr.write(b));
try{const [data]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(([code])=>{throw new Error('Fixture exited before ready: '+code);})]);browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);
const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
const maria=await C.active(page);await C.branch(page,maria).evaluate(e=>{e.open=true;e.querySelectorAll('details').forEach(d=>d.open=true);});
// Editor: no change → no SQL; a type change and a new column become two ordered statements.
await C.branch(page,maria).locator('.table-select[data-table="orders"]').click({button:'right'});await page.getByRole('menuitem',{name:'구조 편집…'}).click();
await page.locator('#structure-dialog').waitFor();assert.equal(await page.locator('#structure-sql').innerText(),'(바뀐 내용이 없습니다)');assert.equal(await page.locator('#structure-preview').isDisabled(),true);
await page.getByLabel('amount 타입').fill('BIGINT');
await page.click('#structure-add-column');await page.getByLabel('새 컬럼 이름').fill('memo');assert.match(await page.locator('#structure-error').innerText(),/타입이 비어/);
await page.getByLabel('새 컬럼 타입').fill('VARCHAR(20)');
const sql=await page.locator('#structure-sql').innerText();
assert.match(sql,/^ALTER TABLE `main`\.`orders` MODIFY COLUMN `amount` BIGINT NULL;\nALTER TABLE `main`\.`orders` ADD COLUMN `memo` VARCHAR\(20\) NULL;$/);
await page.click('#structure-preview');await page.locator('#preview-dialog').waitFor();
assert.match(await page.locator('#preview-context').innerText(),/구조 변경 2개 문장/);assert.match(await page.locator('#preview-notice').innerText(),/중간 문장이 실패하면/);
assert.equal(await page.locator('#preview-rows tbody tr').count(),2);await page.locator('#preview-dialog [data-close="preview-dialog"]').last().click();
// Compare with the PostgreSQL fixture connection (same synthetic tables) and with the previous collection.
const scope=C.branch(page,maria).locator('.database-branch > summary, .schema-branch > summary').first();
await scope.click({button:'right'});await page.getByRole('menuitem',{name:'스키마 비교…'}).click();await page.locator('#compare-dialog').waitFor();
await page.selectOption('#compare-target',{index:0});await page.click('#compare-run');
await page.waitForFunction(()=>document.querySelector('#compare-summary').innerText.length>0);assert.match(await page.locator('#compare-summary').innerText(),/지난 수집과 달라진 기록이 없습니다/);
const other=await page.locator('#compare-target option').nth(1).getAttribute('value');await page.selectOption('#compare-target',other);await page.click('#compare-run');
await page.waitForFunction(()=>/같음 \d+/.test(document.querySelector('#compare-summary').innerText));
assert.match(await page.locator('#compare-summary').innerText(),/왼쪽 .* ↔ 오른쪽/);
assert.deepEqual(errors,[]);
console.log('Structure/compare browser checks passed: editor no-op, validation, ordered MODIFY+ADD into the DDL preview, compare previous/other connection.');
}finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
