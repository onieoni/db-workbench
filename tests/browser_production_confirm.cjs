// Production connections: every change preview (cell edit, grid row ops, import) asks for the connection name.
const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events'),assert=require('node:assert/strict'),path=require('node:path');
(async()=>{const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);let browser;child.stderr.on('data',b=>process.stderr.write(b));
try{const [data]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(([code])=>{throw new Error('Fixture exited before ready: '+code);})]);browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
const maria=await page.inputValue('#connection-select');
await page.evaluate(async id=>{const c=state.connections.find(x=>x.id===id);await api('/connections',{...c,environment:'production'});},maria);await page.reload();await require('./browser_start.cjs')(page);await idle();
await page.selectOption('#connection-select',maria);await idle();
const name=await page.evaluate(()=>state.detail.connection.name);
const submit=async text=>{await page.fill('#request-input',text);await page.click('#run-request');await idle();};
const amount=async id=>{await submit('SELECT amount FROM main.orders WHERE id = '+id);return page.locator('#results tbody td').first().innerText();};
// Grid cell edit: wrong name keeps the dialog, the preview and the draft; the right name applies.
await submit('SELECT * FROM main.orders WHERE id < 3 ORDER BY id');
await page.locator('td[data-row="0"][data-column="amount"]').dblclick();await page.keyboard.press('ControlOrMeta+a');await page.keyboard.type('4321');await page.keyboard.press('Enter');
await page.click('#grid-preview');await page.locator('#preview-dialog').waitFor();
assert.equal(await page.locator('#preview-confirm-name-row').isVisible(),true,'production grid preview asks for the name');
await page.fill('#preview-confirm-name','틀린 이름');await page.click('#confirm-write');await idle();
assert.match(await page.locator('#preview-error').innerText(),/연결 이름/);assert.equal(await page.locator('#preview-dialog').isVisible(),true);
assert.equal(await page.locator('.grid-dirty').count(),1,'the grid draft survives a mistyped name');
await page.fill('#preview-confirm-name',name);await page.click('#confirm-write');await idle();
assert.equal(await page.locator('#preview-dialog').isVisible(),false);assert.equal(await amount(1),'4321');
// Typed single-statement change: same requirement.
await submit('UPDATE main.orders SET amount = 1111 WHERE id = 2');await page.locator('#preview-dialog').waitFor();
assert.equal(await page.locator('#preview-confirm-name-row').isVisible(),true);await page.click('#confirm-write');await idle();
assert.match(await page.locator('#preview-error').innerText(),/연결 이름/);await page.fill('#preview-confirm-name',name);await page.click('#confirm-write');await idle();assert.equal(await amount(2),'1111');
// Import preview: same requirement.
await page.fill('#schema-filter','orders');const row=page.locator('.table-row:visible').filter({has:page.locator('.table-select[data-table="orders"]')}).first();
await row.click({button:'right'});const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.getByRole('menuitem',{name:'CSV / XLSX 가져오기…'}).click()]);
await chooser.setFiles({name:'o.csv',mimeType:'text/csv',buffer:Buffer.from('id,customer,amount\n301,운영 고객,1\n')});await idle();
assert.equal(await page.locator('#preview-confirm-name-row').isVisible(),true);await page.fill('#preview-confirm-name',name);await page.click('#confirm-write');await idle();
assert.equal(await amount(301),'1');
assert.deepEqual(errors,[]);
console.log('Production confirm browser checks passed: grid edit keeps draft on a wrong name, typed change and import require the name.');
}finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
