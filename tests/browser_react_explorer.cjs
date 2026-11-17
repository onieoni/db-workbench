// Explorer and connection management: tree, filter, selection, table menu, ordering, row tools, connection form and
// scope selection, in more detail than browser_explorer.cjs and browser_connection_tools.cjs.
// Synthetic local DB only. Needs `npm run build --prefix frontend` first.
const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events'),assert=require('node:assert/strict'),path=require('node:path');
const C=require('./connections.cjs');
(async()=>{const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);let browser;child.stderr.on('data',b=>process.stderr.write(b));
try{const [data]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(([code])=>{throw new Error('Fixture exited before ready: '+code);})]);
browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];
page.on('pageerror',e=>errors.push(e.message));// Responses the test makes fail on purpose are logged by the browser as resource errors.
page.on('console',m=>{if(m.type()==='error'&&!m.text().startsWith('Failed to load resource'))errors.push(m.text());});
const executions=[];page.on('request',r=>{if(/\/(browse|execute|replay|query)$/.test(new URL(r.url()).pathname))executions.push(r.url());});
await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);
const idle=()=>page.waitForFunction(()=>!state.loadingConnection&&!state.busy);
const root=id=>page.locator('#schema > .connection-branch[data-connection="'+id+'"]');
const maria=await C.active(page),pg=await C.idByName(page,'테스트 PostgreSQL');
assert.match(await page.locator('#connection-title').innerText(),/MariaDB/);assert.match(await page.locator('#connection-meta').innerText(),/localhost/);
assert.equal(await page.locator('#explorer-target').innerText(),'조회 대상 · 테스트 MariaDB');
// Groups and tree shape: MariaDB scopes are DB branches with a Tables folder, folded until opened.
assert.deepEqual(await page.locator('#schema > .explorer-group > button:first-child').allInnerTexts(),['▾ Kubernetes · 0','▾ 직접 연결 · 2']);
assert.equal(await page.locator('#schema > .connection-branch').count(),2);
const target='#schema > .connection-branch.query-target';
assert.equal(await page.locator(target+' .database-branch > .tables-branch .table-select').count(),2);assert.equal(await page.locator(target+' .schema-branch').count(),0);
assert.equal(await page.locator(target+' .tree-branch[data-scope="main"]').evaluate(e=>e.open),false);
async function expandTables(id){const scope=root(id).locator('[data-scope="main"]');if(!await scope.evaluate(e=>e.open))await scope.locator(':scope > summary').click();
  const folder=scope.locator(':scope > .tables-branch');if(!await folder.evaluate(e=>e.open))await folder.locator(':scope > summary').click();}
await expandTables(maria);assert.equal(await root(maria).locator('.table-select').first().isVisible(),true);
// Filtering opens matching branches; clearing restores the saved folds.
await page.locator(target+' .tables-branch > summary').click();assert.equal(await page.locator(target+' .table-select').first().isVisible(),false);
await page.fill('#schema-filter','orders');assert.equal(await page.locator(target+' .table-select').count(),1);assert.equal(await page.locator(target+' .table-select').first().isVisible(),true);
await page.fill('#schema-filter','');assert.equal(await page.locator(target+' .table-select').first().isVisible(),false);
await page.locator(target+' .tables-branch > summary').click();
await root(maria).locator('.column-toggle').first().click();assert.match(await root(maria).locator('.table-columns').first().innerText(),/⚿ id\s+integer/);
// Expanding another connection selects it (nothing runs); folding does not switch back; both trees stay.
await root(pg).locator(':scope > summary').click();await idle();await expandTables(pg);
assert.equal(await C.active(page),pg);assert.equal(await root(pg).evaluate(e=>e.classList.contains('query-target')),true);
assert.equal(await root(pg).locator(':scope > summary .connection-target-badge').innerText(),'조회 대상');
await root(maria).locator(':scope > summary').click();assert.equal(await C.active(page),pg);await root(maria).locator(':scope > summary').click();await idle();
assert.equal(await C.active(page),maria,'expanding again selects it');
assert.equal(await root(maria).locator('.table-columns').first().isVisible(),true);assert.equal(await root(pg).locator('.table-select').first().isVisible(),true);
await page.fill('#schema-filter','does_not_exist');assert.equal(await page.locator('#schema > .connection-branch > summary').count(),2);
assert.match(await root(maria).innerText(),/일치하는 테이블이 없습니다/);
await C.pick(page,pg);assert.equal(await page.inputValue('#schema-filter'),'does_not_exist');await page.fill('#schema-filter','');await C.pick(page,maria);
// A table of another connection switches to it; a failed switch keeps the target.
await require('./route_once.cjs')(page,'**/api/connections/'+pg,route=>route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({error:'선택 실패'})}));
await root(pg).locator('.table-select[data-table="orders"]').click();await idle();assert.equal(await C.active(page),maria);
assert.match(await page.locator('#notice').innerText(),/선택 실패/);
await root(pg).locator('.table-select[data-table="orders"]').click();await idle();assert.equal(await C.active(page),pg);
// The connect button opens a folded connection.
await root(maria).locator(':scope > summary').click();assert.equal(await root(maria).evaluate(e=>e.open),false);
await C.pick(page,maria);assert.equal(await root(maria).evaluate(e=>e.open),true);
// Table menu: properties, name copy, DDL; keyboard opening and wrapping.
const ordersRow=root(maria).locator('.table-row').filter({has:page.locator('.table-select[data-table="orders"]')});
const menu=async item=>{await ordersRow.click({button:'right'});await page.getByRole('menuitem',{name:item,exact:true}).click();};
await page.evaluate(()=>{window.copied=[];navigator.clipboard.writeText=async text=>window.copied.push(text);});
await menu('이름 복사');await menu('전체 이름 복사');assert.deepEqual(await page.evaluate(()=>window.copied),['orders','`main`.`orders`']);
assert.match(await page.locator('#notice').innerText(),/전체 이름을 복사했습니다/);
await menu('DDL 보기 · 복사');await page.locator('#ddl-dialog').waitFor();assert.match(await page.locator('#ddl-body').innerText(),/^CREATE TABLE `orders`/);
assert.equal(await page.locator('#ddl-title').innerText(),'main.orders');await page.click('#ddl-copy');assert.match(await page.evaluate(()=>window.copied.at(-1)),/^CREATE TABLE/);
await page.locator('#ddl-dialog [data-close]').click();assert.equal(await page.locator('#ddl-dialog').isVisible(),false);
await ordersRow.locator('.table-select').focus();await page.keyboard.press('Shift+F10');assert.equal(await page.evaluate(()=>document.activeElement.textContent),'처음 500행 조회');
await page.keyboard.press('End');assert.equal(await page.evaluate(()=>document.activeElement.textContent),'DDL 보기 · 복사');
await page.keyboard.press('ArrowDown');assert.equal(await page.evaluate(()=>document.activeElement.textContent),'처음 500행 조회','arrow keys wrap');
await page.keyboard.press('Escape');assert.equal(await page.locator('[role="menu"]').count(),0);
await ordersRow.click({button:'right'});await page.click('#connection-title');assert.equal(await page.locator('[role="menu"]').count(),0,'a click elsewhere closes the menu');
await menu('속성 보기');await page.locator('#table-dialog').waitFor();assert.equal(await page.locator('#table-dialog-title').innerText(),'main.orders');
assert.deepEqual(await page.locator('#table-dialog-tabs [role=tab]').allInnerTexts(),['컬럼 3','인덱스 0','FK 0','참조됨 0']);
assert.deepEqual(await page.locator('#table-dialog-panel tbody tr').evaluateAll(r=>r.map(x=>x.children[1].textContent)),['⚿ id','customer','amount']);
assert.equal(await page.evaluate(()=>document.activeElement.id),'table-tab-0');await page.keyboard.press('ArrowRight');
assert.equal(await page.locator('#table-tab-1').getAttribute('aria-selected'),'true');assert.match(await page.locator('#table-dialog-panel').innerText(),/인덱스가 없습니다/);
await page.keyboard.press('End');assert.match(await page.locator('#table-dialog-panel').innerText(),/참조하는 FK가 없습니다/);
await page.click('#table-dialog-ddl');await page.locator('#ddl-dialog').waitFor();assert.equal(await page.locator('#table-dialog').isVisible(),false);await page.keyboard.press('Escape');
// Connection order: drag and Alt+arrow persist through the API and survive a reload.
const order=()=>page.locator('#schema > .connection-branch').evaluateAll(b=>b.map(x=>x.dataset.connection));
assert.deepEqual(await order(),[maria,pg]);
await root(pg).locator(':scope > summary').dragTo(root(maria).locator(':scope > summary'),{targetPosition:{x:20,y:3}});
await page.waitForFunction(m=>document.querySelector('#schema > .connection-branch').dataset.connection!==m,maria);assert.deepEqual(await order(),[pg,maria]);
await root(maria).locator(':scope > summary').focus();await page.keyboard.press('Alt+ArrowUp');
await page.waitForFunction(m=>document.querySelector('#schema > .connection-branch').dataset.connection===m,maria);
assert.equal(await page.evaluate(()=>document.activeElement.closest('.connection-branch')?.dataset.connection),maria,'focus stays on the moved row');
await root(pg).locator(':scope > summary').focus();await page.keyboard.press('Alt+ArrowDown');await page.waitForTimeout(150);assert.deepEqual(await order(),[maria,pg],'cannot move past the end');
await page.reload();await require('./browser_start.cjs')(page);assert.deepEqual(await order(),[maria,pg]);
// Row tools: disconnect closes the workspace; refresh collects the target's schema once; settings selects the row.
const tool=async(id,cls)=>{const row=root(id).locator(':scope > summary');await row.hover();return row.locator('.'+cls);};
assert.equal(await root(maria).locator('.connection-connect').count(),0);
await (await tool(maria,'connection-disconnect')).click();
assert.equal(await C.active(page),'');assert.equal(await page.locator('#workspace').isHidden(),true);assert.equal(await page.locator('#welcome-pick').isVisible(),true);
assert.match(await page.locator('#notice').innerText(),/연결을 해제했습니다/);assert.equal(await page.locator('#connection-title').innerText(),'데이터와 대화를 시작하세요');
await C.pick(page,maria);
let schemaCalls=0;page.on('request',r=>{if(new URL(r.url()).pathname.endsWith('/schema'))schemaCalls++;});
await (await tool(maria,'connection-refresh')).click();await idle();assert.equal(schemaCalls,1);assert.match(await page.locator('#notice').innerText(),/스키마를 갱신했습니다/);
await (await tool(pg,'connection-settings')).click();await page.locator('#connection-dialog').waitFor();
assert.equal(await C.active(page),pg);assert.equal(await page.locator('#form-title').innerText(),'연결 설정');assert.match(await page.inputValue('[name="name"]'),/PostgreSQL/);
assert.equal(await page.locator('#delete-connection').isVisible(),true);await page.keyboard.press('Escape');
await root(maria).locator(':scope > summary').click({button:'right'});await page.getByRole('menuitem',{name:'연결 복제'}).click();
await page.locator('#connection-dialog').waitFor();assert.equal(await page.locator('#form-title').innerText(),'연결 복제');
assert.equal(await page.inputValue('[name="name"]'),'테스트 MariaDB (복사본)');assert.equal(await page.inputValue('[name="id"]'),'');
assert.equal(await page.inputValue('[name="host"]'),'localhost');assert.equal(await page.locator('[name="savePassword"]').isChecked(),false);
assert.equal(await page.locator('#delete-connection').isVisible(),false);await page.keyboard.press('Escape');
// Connection form: a test does not save; engine sets the port and whether a database is required.
await C.pick(page,maria);await C.settings(page);
await page.fill('[name="host"]','draft.example');await page.fill('[name="user"]','tester');await page.fill('[name="password"]','draft-secret');await page.check('[name="savePassword"]');
await page.click('#test-connection');await page.waitForFunction(()=>document.querySelector('#form-test-status').textContent.includes('연결 성공'));
assert.match(await page.locator('#form-test-status').innerText(),/draft.example/);
await page.fill('[name="company"]','x');assert.equal(await page.locator('#form-test-status').innerText(),'','an edit clears the test result');
await page.locator('#connection-dialog [data-close]').first().click();assert.match(await page.locator('#connection-meta').innerText(),/localhost/);
await C.settings(page);assert.equal(await page.inputValue('[name="host"]'),'localhost','a new opening starts from the saved settings');await page.keyboard.press('Escape');
await page.click('#add-connection');assert.equal(await page.locator('#form-title').innerText(),'새 연결');assert.equal(await page.inputValue('[name="port"]'),'3306');
assert.equal(await page.locator('[name="database"]').evaluate(e=>e.required),false);
await page.selectOption('[name="engine"]','postgres');assert.equal(await page.inputValue('[name="port"]'),'5432');
assert.equal(await page.locator('[name="database"]').evaluate(e=>e.required),true);assert.equal(await page.locator('#database-label').innerText(),'데이터베이스 (필수)');
await page.selectOption('[name="engine"]','mariadb');assert.equal(await page.locator('[name="database"]').evaluate(e=>e.required),false);await page.keyboard.press('Escape');
await page.locator('#schema > .explorer-group button[title="Kubernetes 연결 추가"]').click();assert.equal(await page.locator('#form-title').innerText(),'새 Kubernetes 연결');
assert.equal(await page.locator('[name="k8sEnabled"]').isChecked(),true);assert.equal(await page.locator('#k8s-settings').evaluate(e=>e.open),true);
assert.equal(await page.locator('#port-label').innerText(),'서비스 포트');assert.equal(await page.locator('[name="host"]').evaluate(e=>e.required),false);
assert.equal(await page.locator('[name="host"]').isVisible(),false,'the service replaces the host');assert.equal(await page.locator('#connection-form summary',{hasText:'SSH 터널'}).isVisible(),false,'SSH does not apply');
await page.uncheck('[name="k8sEnabled"]');assert.equal(await page.locator('[name="host"]').isVisible(),true);assert.equal(await page.locator('#port-label').innerText(),'포트');await page.keyboard.press('Escape');
// Saving a new connection without a default DB selects it and asks for its scopes; listing errors show in the window.
await page.click('#add-connection');await page.fill('[name="name"]','기본 DB 없는 MariaDB');await page.fill('[name="host"]','localhost');await page.fill('[name="user"]','tester');
await page.locator('#connection-form button[type="submit"]').click();await page.waitForFunction(()=>!document.querySelector('#connection-dialog').open);await idle();
assert.match(await page.locator('#connection-meta').innerText(),/기본 DB 미지정/);assert.match(await page.evaluate(()=>state.detail.connection.name),/기본 DB 없는 MariaDB/);
assert.equal(await page.locator(target+' .table-select').count(),0);
await require('./route_once.cjs')(page,'**/discover-scopes',route=>route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({error:'테스트 목록 조회 실패'})}));
await page.click('#onboard-scopes');await idle();assert.match(await page.locator('#scope-error').innerText(),/목록 조회 실패/);
await page.locator('#scope-dialog [data-close]').first().click();
await page.click('#onboard-scopes');await idle();assert.equal(await page.locator('#scope-options input').count(),2);assert.equal(await page.locator('#scope-options input:checked').count(),0);
await page.check('#scope-options input[value="main"]');await page.click('#apply-scopes');await idle();
assert.equal(await page.locator('#scope-dialog').isVisible(),false);
assert.equal(await page.locator(target+' .database-branch[data-scope="main"] > .tables-branch .table-select').count(),2);
assert.equal(await page.locator(target+' .database-branch[data-scope="main"]').evaluate(e=>e.open),false,'a newly added scope starts folded');
await page.click('#select-scopes');assert.equal(await page.locator('#scope-title').innerText(),'DB 선택');await page.check('#scope-options input[value="archive"]');
await page.click('#apply-scopes');await idle();assert.equal(await page.locator(target+' .database-branch[data-scope="archive"]').count(),1);
// Opening the picker again (here from the connection menu) refreshes the server's list: a DB created since shows up.
await require('./route_once.cjs')(page,'**/discover-scopes',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({schemas:['archive','main','reports'],collectedAt:'2026-11-17T00:00:00Z'})}));
await page.locator(target+' > summary').click({button:'right'});await page.getByRole('menuitem',{name:'DB 선택…'}).click();await idle();
assert.deepEqual(await page.locator('#scope-options input').evaluateAll(xs=>xs.map(x=>x.value+(x.checked?'+':''))),['archive+','main+','reports']);
await page.locator('#scope-dialog [data-close]').first().click();
// Deleting asks first, closes the workspace and removes the row.
await C.settings(page);page.once('dialog',d=>d.accept());await page.click('#delete-connection');await idle();
assert.equal(await page.locator('#connection-dialog').isVisible(),false);assert.equal(await C.active(page),'');assert.equal(await page.locator('#schema > .connection-branch').count(),2);
assert.match(await page.locator('#notice').innerText(),/연결을 삭제했습니다/);
// Groups fold.
await page.locator('#schema > .explorer-group button:first-child').nth(1).click();assert.equal(await root(maria).isHidden(),true);
assert.equal(await page.locator('#schema > .explorer-group button:first-child').nth(1).innerText(),'▸ 직접 연결 · 2');
assert.equal(executions.length,1,'only the table click ran a query (its first 500 rows)');
assert.deepEqual(errors,[],JSON.stringify(errors));
console.log('React explorer checks passed: groups and tree, filter, expand selects, failed switch, table menu (copy, DDL, properties, keyboard), reorder and reload, row tools, connection form (test, engine, Kubernetes, save, delete), scope onboarding and apply.');
}finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
