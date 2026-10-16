// DDL runs after one confirmation and refreshes the explorer; dump backup/restore ask for the password in a dialog.
const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events'),assert=require('node:assert/strict'),path=require('node:path');
const C=require('./connections.cjs');
(async()=>{const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')],{env:{...process.env,PATH:'/usr/bin:/bin'}});let browser;child.stderr.on('data',b=>process.stderr.write(b));
try{const [data]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(([code])=>{throw new Error('Fixture exited before ready: '+code);})]);browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);
const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
const maria=await C.active(page);
// DDL: preview labels it a structure change with the row count; applying drops the table and the explorer forgets it.
await page.fill('#request-input','DROP TABLE main.empty_table');await page.click('#run-request');await page.locator('#preview-dialog').waitFor();
assert.match(await page.locator('#preview-context').innerText(),/구조 변경 DROP TABLE · 데이터 삭제/);assert.match(await page.locator('#preview-notice').innerText(),/되돌릴 수 없습니다/);
assert.match(await page.locator('#preview-rows').innerText(),/empty_table/);
let schemaCalls=0;page.on('request',r=>{if(new URL(r.url()).pathname.endsWith('/schema'))schemaCalls++;});
await page.click('#confirm-write');await idle();await page.waitForFunction(()=>/구조 변경\(DROP TABLE\)/.test(document.querySelector('#notice').innerText));
assert.equal(schemaCalls,1,'the schema is collected again after DDL');
// Dump backup: schema menu → dialog with a password field; missing tools explain how to install them.
const scope=C.branch(page,maria).locator('.database-branch > summary, .schema-branch > summary').first();
await scope.click({button:'right'});await page.getByRole('menuitem',{name:'덤프 백업…'}).click();await page.locator('#dump-dialog').waitFor();
assert.equal(await page.getAttribute('#dump-password','type'),'password');assert.equal(await page.locator('#dump-file-row').isVisible(),false);
await page.fill('#dump-password','pw');await page.click('#dump-run');await idle();
await page.waitForFunction(()=>/brew install/.test(document.querySelector('#notice').innerText));
// Restore needs a file first.
await scope.click({button:'right'});await page.getByRole('menuitem',{name:'덤프로 복원…'}).click();
assert.equal(await page.locator('#dump-file-row').isVisible(),true);assert.equal(await page.inputValue('#dump-password'),'','the password is not kept between jobs');
await page.click('#dump-run');assert.match(await page.locator('#dump-error').innerText(),/파일을 선택/);
await page.setInputFiles('#dump-file',{name:'d.sql',mimeType:'application/sql',buffer:Buffer.from('DROP TABLE IF EXISTS a;\nCREATE TABLE a (id int);\n')});await page.click('#dump-run');await idle();
// The client tool is checked before the preview; this machine lacks it, so the notice says how to install it.
await page.waitForFunction(()=>/brew install mariadb/.test(document.querySelector('#notice').innerText));assert.equal(await page.locator('#preview-dialog').isVisible(),false);
assert.deepEqual(errors,[]);
console.log('DDL/dump browser checks passed: DDL preview label and row count, apply refreshes schema, dump dialog with password, missing tool guidance, restore file required.');
}finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
