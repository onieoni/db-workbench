// Synthetic HTTP export results; no vendor DB or real row data.
const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events'),assert=require('node:assert/strict'),path=require('node:path');
const C=require('./connections.cjs');
(async()=>{const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py'),'--lookups']);let browser;child.stderr.on('data',b=>process.stderr.write(b));
try{const [data]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(([code])=>{throw new Error('Fixture exited before ready: '+code);})]);browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
let executes=0;const long="INSERT INTO `synthetic` VALUES ('"+'긴 원문 '.repeat(150)+"\t줄\\n', NULL);\n-- 다음 줄";const rows=Array.from({length:30},(_,i)=>['table '+i,long+' '+i]),script=rows.map(r=>r[1]).join('\n');
await page.route('**/api/connections/*/execute',async route=>{executes++;const response=await route.fetch(),json=await response.json();if(route.request().postDataJSON().input.includes('NULL AS nil')&&json.result)json.result.rows=[['1',null,'\t\n"']];if(json.export){json.result.rows=rows;json.result.rowCount=rows.length;json.export.script=script;}await route.fulfill({response,json});});
await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
const submit=async text=>{await page.fill('#request-input',text);await page.click('#run-request');await idle();};
await submit('at 도메인 genai 데이터를 INSERT 쿼리로 뽑아줘');const exportId=await page.locator('#result-tabs [aria-selected="true"]').getAttribute('id');
const last=page.locator('td[data-row="29"][data-column="insert_sql"]');await last.dblclick();assert.equal(await page.locator('.grid-editor').inputValue(),rows[29][1]);assert.equal(await page.locator('.grid-editor').getAttribute('readonly'),'');
assert.equal(await page.locator('#grid-expand-dialog').isVisible(),true,'read-only values open in the expand window');assert.equal(await page.locator('#grid-expand-dialog .grid-editor').isVisible(),true);assert.equal(await page.locator('#grid-expand-dialog [data-apply]').isVisible(),false,'read-only window has no apply');
await page.evaluate(()=>{window.copied=[];navigator.clipboard.writeText=async text=>window.copied.push(text);});await page.getByRole('button',{name:'전체 값 복사',exact:true}).focus();await page.getByRole('button',{name:'전체 값 복사',exact:true}).click();assert.equal(await page.evaluate(()=>window.copied.at(-1)),rows[29][1]);await page.keyboard.press('Escape');
for(const [id,label] of [['grid-undo','실행 취소'],['grid-redo','다시 실행'],['grid-null','NULL로 설정'],['grid-discard','변경 취소'],['grid-preview','변경 미리보기 후 적용 (셀 변경 즉시 저장: ⌘ / Ctrl + S 또는 ⌘ / Ctrl + Enter)']]){assert.equal(await page.locator('#'+id).getAttribute('aria-label'),label);assert.equal(await page.locator('#'+id).getAttribute('title'),label);assert(!((await page.locator('#'+id).innerText()).includes(label)));}
assert.equal((await page.locator('#grid-null').innerText()).trim(),'NULL');for(const id of ['grid-undo','grid-redo','grid-discard','grid-preview'])assert.equal(await page.locator('#'+id+' svg').count(),1);
// The editor sits above the results and stays in view; sidebar footer stays visible with a long tree.
await page.evaluate(()=>window.scrollTo(0,0));{const r=await page.locator('#results').boundingBox(),c=await page.locator('#composer-home').boundingBox();assert(c.y+c.height<=r.y+1,'the editor sits above the results');}
await page.evaluate(()=>{const spacer=document.createElement('div');spacer.id='scroll-spacer';spacer.style.height='2000px';document.querySelector('#results').before(spacer);window.scrollTo(0,0);});
const inView=async sel=>{const b=await page.locator(sel).boundingBox(),h=page.viewportSize().height;return b&&b.y>=0&&b.y+b.height<=h+1;};
assert(await inView('#run-request'),'the run button stays in view');
await page.evaluate(()=>{const s=document.querySelector('#schema');const filler=document.createElement('div');filler.id='tree-filler';filler.style.height='3000px';s.append(filler);});
assert(await inView('#check-updates'),'update bar must stay visible with a long tree');
await page.evaluate(()=>{document.querySelector('#scroll-spacer').remove();document.querySelector('#tree-filler').remove();});
const copy=()=>page.locator('.result-grid').evaluate(el=>{const clipboardData=new DataTransfer();el.dispatchEvent(new ClipboardEvent('copy',{bubbles:true,clipboardData}));return {text:clipboardData.getData('text/plain'),typed:JSON.parse(clipboardData.getData('application/x-dbworkbench-cells'))};});
await page.locator('tbody .grid-row-header').nth(0).click();assert.deepEqual((await copy()).typed.rows,[rows[0]]);await page.locator('tbody .grid-row-header').nth(1).click({modifiers:['Shift']});assert.deepEqual((await copy()).typed.rows,rows.slice(0,2));
await page.locator('tbody .grid-row-header').nth(2).focus();await page.keyboard.press('Space');assert.deepEqual((await copy()).typed.rows,[rows[2]]);
await page.locator('thead .grid-row-header').click();assert.deepEqual((await copy()).typed.rows,rows);assert.equal(await page.locator('.grid-dirty').count(),0);
const handle=page.getByRole('separator',{name:'insert_sql 컬럼 너비 조절'}),before=await page.locator('thead th').nth(2).evaluate(el=>el.getBoundingClientRect().width),box=await handle.boundingBox();await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width/2+160,box.y+box.height/2,{steps:10});await page.mouse.up();const after=await page.locator('thead th').nth(2).evaluate(el=>el.getBoundingClientRect().width);assert(after>before+140);
await handle.focus();await page.keyboard.press('ArrowRight');const resized=Number(await handle.getAttribute('aria-valuenow'));assert.equal(resized,350);
const prior=executes;
// Main composer can show the existing export locally too.
await submit('텍스트로 뽑아줘');assert.equal(executes,prior);assert.equal(await page.locator('.export-text-output').last().textContent(),script);
await page.evaluate(()=>{window.originalRevision=activeResult().connectionRevision;activeResult().connectionRevision='stale-revision';syncConversation();});await page.fill('#conversation-input','텍스트로 뽑아줘');await page.click('#run-conversation');assert.equal(executes,prior);assert.equal(await page.locator('.export-text-output').count(),0);assert.match(await page.locator('#notice').innerText(),/대상이 변경/);
await page.evaluate(()=>{activeResult().connectionRevision=window.originalRevision;syncConversation();});
const cid=await C.active(page),pg=await C.idByName(page,'PostgreSQL');await C.pick(page,pg);await idle();assert.equal(await page.locator('.export-text-output').count(),0);await C.pick(page,cid);await idle();
// Multiple results associated with the same request require explicit selection.
await page.evaluate(()=>{const t=activeResult();state.resultTabs.push({...t,id:'ambiguous-export'});conversation.follow({contextRequestId:t.requestId,viewContext:null});syncConversation();});await page.fill('#conversation-input','텍스트로 뽑아줘');await page.click('#run-conversation');assert.equal(executes,prior);assert.match(await page.locator('#notice').innerText(),/참조할/);await page.evaluate(()=>{state.resultTabs=state.resultTabs.filter(t=>t.id!=='ambiguous-export');renderResultTabs();});
await page.click('#continue-result');await page.fill('#conversation-input','텍스트로 뽑아줘');await page.click('#run-conversation');assert.equal(executes,prior);assert.equal(await page.locator('.export-text-output').textContent(),script);await page.getByRole('button',{name:'전체 INSERT 복사'}).click();assert.equal(await page.evaluate(()=>window.copied.at(-1)),script);await page.screenshot({path:'/private/tmp/dbw-insert-presentation.png'});
await submit('SELECT * FROM main.orders WHERE id=1');await page.locator('#'+exportId).click();await idle();assert.equal(Number(await page.getByRole('separator',{name:'insert_sql 컬럼 너비 조절'}).getAttribute('aria-valuenow')),resized);assert((await page.locator('.result-grid tr').evaluateAll(rs=>rs.every(r=>Math.abs(r.getBoundingClientRect().height-32)<.5))));
// An anchored conversation must choose its export even while another result is active.
await page.locator('#result-tabs .result-tab-select').last().click();await idle();await page.fill('#conversation-input','텍스트로 보여줘');await page.click('#run-conversation');assert.equal(await page.locator('.export-text-output').last().textContent(),script);assert.equal(executes,prior+1);
await page.locator('#'+exportId).locator('..').locator('.close-result-tab').click();assert.equal(await page.locator('.export-text-output').count(),0);await page.fill('#conversation-input','텍스트로 뽑아줘');await page.click('#run-conversation');assert.match(await page.locator('#conversation-messages').innerText(),/참조할 INSERT 결과가 없거나/);assert.equal(executes,prior+1);
// Changing filters must use the ordinary executor.
await page.fill('#conversation-input','다른 도메인을 텍스트로 뽑아줘');await page.click('#run-conversation');await idle();assert.equal(executes,prior+2);
// NULL and embedded TSV delimiters survive row copy without row-number metadata.
await submit('SELECT id, NULL AS nil, customer AS quoted FROM main.orders WHERE id=1');await page.locator('tbody .grid-row-header').first().click();const copied=await copy();assert.deepEqual(copied.typed.rows,[['1',null,'\t\n"']]);assert.equal(copied.text,'1\t\t"\t\n"""');
// Migration request: DDL + INSERT file, labelled and named as a migration, never applied.
await submit('genai 52 도메인 마이그레이션 SQL 파일로 줘');
assert.match(await page.locator('#result-tabs [aria-selected="true"]').innerText(),/마이그레이션 SQL/);
assert.equal(await page.locator('#export-download').getAttribute('aria-label'),'마이그레이션 .sql 저장');assert.match(await page.locator('#result-edit-hint').innerText(),/^DDL \+ INSERT/);
const [download]=await Promise.all([page.waitForEvent('download'),page.click('#export-download')]);assert.equal(download.suggestedFilename(),'db-workbench-migration.sql');
// Script content is replaced by this file's /execute route; the unit test covers DDL ordering.
// Paging: next/previous 500 rows re-run the same SQL with an offset.
await submit('SELECT a.id AS a_id, b.id AS b_id FROM main.orders a, main.orders b ORDER BY a.id, b.id');
assert.equal(await page.locator('#result-pager').isVisible(),true);assert.match(await page.locator('#page-range').innerText(),/1–500행 · 다음 행 있음/);assert.equal(await page.locator('#page-prev').isDisabled(),true);
assert.equal(await page.locator('#result-meta').innerText(),'1–500행','the pager, not the status, points to the next rows');
// Every row number (1–500) is drawn whole: the rendered text fits its cell, so none is cut to "4…".
assert.deepEqual(await page.locator('tbody .grid-row-header .grid-cell-value').evaluateAll(spans=>spans.map((span,i)=>{const range=document.createRange();range.selectNodeContents(span);
  return span.textContent===String(i+1)&&range.getBoundingClientRect().width<=span.clientWidth&&span.scrollWidth<=span.clientWidth?null:span.textContent;}).filter(Boolean)),[]);
assert.equal(await page.locator('tbody .grid-row-header').count(),500);assert.equal(await page.locator('tbody .grid-row-header').first().evaluate(e=>getComputedStyle(e).fontVariantNumeric),'tabular-nums');
assert.equal(await page.getByRole('button',{name:'전체 행 수 세기',exact:true}).isVisible(),true,'row count offered for a truncated result');
const firstCell=await page.locator('#results tbody tr').first().locator('td').first().innerText();
await page.click('#page-next');await page.waitForFunction(()=>/501–1000행/.test(document.querySelector('#page-range').textContent));
assert.notEqual(await page.locator('#results tbody tr').first().locator('td').nth(1).innerText(),firstCell+'x');assert.match(await page.locator('#result-meta').innerText(),/501–1000행/);
await page.click('#page-prev');await page.waitForFunction(()=>/^1–500행/.test(document.querySelector('#page-range').textContent));
// Header sort re-queries the whole result server-side (asc → desc → original) and paging keeps the order.
const header=page.locator('thead th.grid-sortable').filter({hasText:'a_id'}),cell0=()=>page.locator('#results tbody tr').first().locator('td').first().innerText();
const sorted=async label=>{await header.click();await page.waitForFunction(l=>document.querySelector('thead th.grid-sortable')?.getAttribute('aria-sort')===l&&!state.busy,label);};
await sorted('ascending');assert.equal(await cell0(),'1');assert.match(await page.locator('#page-range').innerText(),/^1–500행/);
await sorted('descending');assert.equal(await cell0(),'150');assert.equal((await header.locator('.grid-sort-mark').innerText()).trim(),'▼');
await page.click('#page-next');await page.waitForFunction(()=>/501–1000행/.test(document.querySelector('#page-range').textContent));assert.equal(await cell0(),'147');assert.equal(await header.getAttribute('aria-sort'),'descending');
// Downloads save the loaded page; CSV starts with a BOM for Excel.
const [csvDownload]=await Promise.all([page.waitForEvent('download'),page.selectOption('#result-download','csv')]);assert.match(csvDownload.suggestedFilename(),/^db-workbench-result-\d{14}\.csv$/);
const csvLines=require('node:fs').readFileSync(await csvDownload.path(),'utf8').trimEnd().split('\r\n');assert.equal(csvLines[0],'\ufeffa_id,b_id');assert.equal(csvLines.length,501);assert.match(csvLines[1],/^147,/);assert.equal(await page.inputValue('#result-download'),'');
const [xlsxDownload]=await Promise.all([page.waitForEvent('download'),page.selectOption('#result-download','xlsx')]);assert.match(xlsxDownload.suggestedFilename(),/\.xlsx$/);assert.equal(require('node:fs').readFileSync(await xlsxDownload.path()).subarray(0,2).toString(),'PK');
await page.click('#page-prev');await page.waitForFunction(()=>/^1–500행/.test(document.querySelector('#page-range').textContent));
await sorted('none');assert.equal(await cell0(),'1');assert.equal(await header.locator('.grid-sort-mark').count(),0);
await header.focus();await page.keyboard.press('Enter');await page.waitForFunction(()=>document.querySelector('thead th.grid-sortable')?.getAttribute('aria-sort')==='ascending'&&!state.busy);
await submit('SELECT * FROM main.orders WHERE id=1');assert.equal(await page.locator('#result-pager').isVisible(),false,'no pager for small results');assert.equal(await page.locator('thead th.grid-sortable[aria-sort="ascending"]').count(),0,'a new run starts unsorted');

assert.deepEqual(errors,[]);await page.screenshot({path:'/private/tmp/dbw-grid-usability.png'});console.log('Grid usability passed: visible full viewer/copy, icon labels, row/TSV selection, resize restore, local INSERT presentation and unavailable target guards, 500-row paging');
}finally{if(browser)await browser.close();child.kill();}})().catch(e=>{console.error(e);process.exitCode=1;});
