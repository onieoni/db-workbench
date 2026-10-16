// FK navigation from result rows, row duplication and record view; SQLite fixture with a synthetic FK.
const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events'),assert=require('node:assert/strict'),path=require('node:path');
(async()=>{const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py'),'--fk']);let browser;child.stderr.on('data',b=>process.stderr.write(b));
try{const [data]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(([code])=>{throw new Error('Fixture exited before ready: '+code);})]);browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
const submit=async text=>{await page.fill('#request-input',text);await page.click('#run-request');await idle();};
const menu=async(row,column,item)=>{await page.locator(`td[data-row="${row}"][data-column="${column}"]`).click({button:'right'});await page.getByRole('menuitem',{name:item}).click();await idle();};
const rows=()=>page.locator('#results tbody tr').evaluateAll(r=>r.map(x=>[...x.querySelectorAll('td')].map(td=>td.textContent)));
const tabTitle=()=>page.locator('#result-tabs [aria-selected="true"]').innerText();
// Outgoing FK: a line's order_id opens the referenced order as a new validated SQL tab; the input is untouched.
await submit('SELECT * FROM main.order_lines ORDER BY id');await page.fill('#request-input','내 입력');
await menu(0,'order_id',/참조 행 열기 → main\.orders \(order_id\)/);
assert.deepEqual(await rows(),[['2','고객 2','2000']]);assert.match(await page.locator('#generated-sql').textContent(),/WHERE\s+`id` = '2'/);assert.equal(await page.inputValue('#request-input'),'내 입력');
// Incoming FK: from the order back to every line that references it.
await menu(0,'id',/이 행을 참조하는 행 → main\.order_lines \(order_id\)/);assert.deepEqual((await rows()).map(r=>r[2]),['펜','노트']);
// NULL FK value and non-single-table results offer no reference items.
await submit('SELECT * FROM main.order_lines WHERE id = 4');await page.locator('td[data-row="0"][data-column="order_id"]').click({button:'right'});
assert.equal(await page.getByRole('menuitem',{name:/참조 행 열기/}).count(),0);await page.keyboard.press('Escape');
await submit('SELECT id AS line FROM main.order_lines');await page.locator('td[data-row="0"][data-column="line"]').click({button:'right'});
assert.equal(await page.getByRole('menuitem',{name:/참조/}).count(),0);assert.equal(await page.getByRole('menuitem',{name:'레코드로 보기'}).count(),1);await page.keyboard.press('Escape');
// Advanced copy: the clicked cell (outside the selection) or the selected block, with headers; ⇧⌘C shortcut.
await page.evaluate(()=>{window.copied=[];navigator.clipboard.writeText=async t=>window.copied.push(t);});
await submit('SELECT * FROM main.orders WHERE id < 4 ORDER BY id');
await menu(1,'customer','헤더 포함 복사 (⇧⌘C)');assert.equal(await page.evaluate(()=>window.copied.at(-1)),'customer\r\n고객 2');
await page.locator('td[data-row="0"][data-column="id"]').click();await page.locator('td[data-row="2"][data-column="customer"]').click({modifiers:['Shift']});
await page.keyboard.press('ControlOrMeta+Shift+C');assert.equal(await page.evaluate(()=>window.copied.at(-1)),'id\tcustomer\r\n1\t고객 1\r\n2\t고객 2\r\n3\t고객 3');
await menu(2,'customer','Markdown 표로 복사');assert.equal(await page.evaluate(()=>window.copied.at(-1)),'| id | customer |\n| --- | --- |\n| 1 | 고객 1 |\n| 2 | 고객 2 |\n| 3 | 고객 3 |','a click inside the selection copies the whole block');
// Duplicate (editable single-table result): copies values except the primary key, one undo step.
await submit('SELECT * FROM main.orders WHERE id < 4 ORDER BY id');
await menu(1,'customer','행 복제 (기본키 제외)');
assert.deepEqual((await rows()).at(-1).slice(0,3),['기본값','고객 2','2000']);assert.match(await page.locator('.grid-toolbar').innerText(),/1행 추가 · DB 미반영/);
await page.click('#grid-undo');assert.equal((await rows()).length,3);
// Record view: column/value pairs, next/previous by button and arrow keys, TSV copy.
await menu(0,'amount','레코드로 보기');await page.locator('#record-dialog').waitFor();
const record=()=>page.locator('#record-body tr').evaluateAll(r=>r.map(x=>[x.children[0].textContent,x.children[1].textContent]));
assert.deepEqual(await record(),[['id','1'],['customer','고객 1'],['amount','1000']]);assert.equal(await page.locator('#record-prev').isDisabled(),true);
await page.click('#record-next');assert.deepEqual((await record())[0],['id','2']);await page.locator('#record-body').focus();await page.keyboard.press('ArrowDown');assert.deepEqual((await record())[0],['id','3']);
assert.equal(await page.locator('#record-next').isDisabled(),true);assert.match(await page.locator('#record-meta').innerText(),/3 \/ 3/);
await page.evaluate(()=>{window.copied=[];navigator.clipboard.writeText=async t=>window.copied.push(t);});await page.click('#record-copy');
assert.equal(await page.evaluate(()=>window.copied[0]),'id\t3\r\ncustomer\t고객 3\r\namount\t3000');
await page.keyboard.press('Escape');assert.equal(await page.locator('#record-dialog').isVisible(),false);
assert.deepEqual(errors,[]);
console.log('Reference browser checks passed: outgoing/incoming FK tabs without touching input, NULL/alias guards, duplicate without PK + undo, record view navigation and copy.');
}finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
