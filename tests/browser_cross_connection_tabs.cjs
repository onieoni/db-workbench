// TDD Phase 1 regression: result tabs must survive connection switches.
// First run reproduces the bug (fails). After fix: passes.
// Run: node tests/browser_cross_connection_tabs.cjs
'use strict';
const {chromium}=require('playwright');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const assert=require('node:assert/strict');
const path=require('node:path');
(async()=>{
  const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);
  child.stderr.on('data',b=>process.stderr.write(b));
  let browser;
  try{
    const [data]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(([code])=>{throw new Error('Fixture startup failed: '+code);})]);
    const port=Number(String(data).trim());assert(port>0,'fixture port valid');
    browser=await chromium.launch({headless:true});
    const page=await browser.newPage({viewport:{width:1440,height:1000}});
    const executions=[];page.on('request',r=>{if(/\/(browse|execute|cell-preview)$/.test(r.url()))executions.push(r.url());});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto('http://127.0.0.1:'+port);await require('./browser_start.cjs')(page);
    const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');
    await idle();

    const openScope=async scope=>{
      const branch=page.locator('#schema > .connection-branch.query-target .tree-branch[data-scope="'+scope+'"]');
      if(!await branch.evaluate(el=>el.open))await branch.locator(':scope > summary').click();
      const folder=branch.locator(':scope > .tables-branch');
      if(!await folder.evaluate(el=>el.open))await folder.locator(':scope > summary').click();
    };

    const mariadbId=await page.locator('#connection-select option').filter({hasText:'테스트 MariaDB'}).getAttribute('value');
    const postgresId=await page.locator('#connection-select option').filter({hasText:'테스트 PostgreSQL'}).getAttribute('value');

    // 1. Browse orders on MariaDB -> first tab
    await page.selectOption('#connection-select',mariadbId);await idle();
    await openScope('main');
    await page.locator('#schema > .connection-branch.query-target .table-select[data-schema="main"][data-table="orders"]').click();await idle();
    assert.equal(await page.locator('#result-tabs [role="tab"]').count(),1,'MariaDB orders tab created');
    assert.equal(await page.locator('#results tbody tr').count(),100,'MariaDB orders shows 100 rows');

    // 2. Switch to PostgreSQL -> MariaDB tab must survive
    await page.selectOption('#connection-select',postgresId);await idle();
    // === KEY REGRESSION: this fails before fix (tab is cleared on connection switch) ===
    assert.equal(await page.locator('#result-tabs [role="tab"]').count(),1,'MariaDB tab preserved after switching to PG');

    // 3. Browse orders on PG -> second tab opens, first tab survives
    await openScope('main');
    await page.locator('#schema > .connection-branch.query-target .table-select[data-schema="main"][data-table="orders"]').click();await idle();
    assert.equal(await page.locator('#result-tabs [role="tab"]').count(),2,'Both tabs present after PG browse');

    // 4. Connection name appears in tab context when tabs span connections
    const ctxTexts=await page.locator('.result-tab-context').allInnerTexts();
    const showsConnName=ctxTexts.some(t=>t.includes('MariaDB')||t.includes('PostgreSQL')||t.includes('테스트'));
    assert(showsConnName,'Connection name shown in tab context for cross-connection tabs');

    // 5. Refresh button is an icon (has aria-label/title, no visible text label)
    assert.equal(await page.locator('#refresh-table[aria-label]').count(),1,'Refresh button has aria-label');
    assert(await page.locator('#refresh-table').isVisible(),'Refresh button visible for table tab');

    // 6. Refresh refreshes active tab in-place (no new tab)
    const tabsBefore=await page.locator('#result-tabs [role="tab"]').count();
    await page.click('#refresh-table');await idle();
    assert.equal(await page.locator('#result-tabs [role="tab"]').count(),tabsBefore,'Refresh does not create a new tab');
    assert.equal(await page.locator('#results tbody tr').count(),100,'Refresh shows table data');
    assert(executions.at(-1).endsWith('/'+postgresId+'/browse'));
    assert.equal(await page.locator('#refresh-table svg').count(),1);
    await require('./route_once.cjs')(page,'**/api/connections/'+mariadbId,route=>route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({error:'switch failed'})}));
    await page.locator('#result-tabs [role="tab"]').first().click();await idle();
    assert.equal(await page.inputValue('#connection-select'),postgresId);
    assert.equal(await page.locator('#result-tabs [aria-selected="true"]').getAttribute('id'),'result-2');

    // 7. Click MariaDB tab -> should switch active connection to MariaDB
    await page.locator('#result-tabs [role="tab"]').first().click();await idle();
    assert.match(await page.locator('#connection-title').innerText(),/MariaDB/,'Clicking MariaDB tab switches connection to MariaDB');
    assert.equal(await page.locator('#results tbody tr').count(),100,'MariaDB orders data shown after tab click');

    await page.click('#refresh-table');await idle();
    assert(executions.at(-1).endsWith('/'+mariadbId+'/browse'));
    await page.locator('#result-tabs [role="tab"]').first().focus();

    // 8. Keyboard ArrowRight from MariaDB tab -> PG tab -> connection switches to PG
    await page.keyboard.press('ArrowRight');await idle();
    assert.match(await page.locator('#connection-title').innerText(),/PostgreSQL/,'ArrowRight navigates to PG tab and switches connection');
    assert.equal(await page.locator('#result-tabs [role="tab"]').count(),2,'Both tabs still present after keyboard nav');

    // 9. Close the active PG tab -> fallback to MariaDB tab -> connection switches to MariaDB
    await page.locator('.close-result-tab').last().click();await idle();
    assert.equal(await page.locator('#result-tabs [role="tab"]').count(),1,'One tab remaining after PG tab close');
    assert.match(await page.locator('#connection-title').innerText(),/MariaDB/,'After closing PG tab, connection falls back to MariaDB');

    // 10. New query on MariaDB creates another tab without cross-DB leakage
    await page.fill('#request-input','SELECT 99 AS cross_check');
    await page.click('#run-request');await idle();
    assert.equal(await page.locator('#result-tabs [role="tab"]').count(),2,'New query tab opens on MariaDB');
    assert.match(await page.locator('#connection-title').innerText(),/MariaDB/,'Query runs on active MariaDB connection');

    assert(executions.at(-1).endsWith('/'+mariadbId+'/execute'));
    assert.deepEqual(errors,[],'No JS console errors');
    console.log('Cross-connection tab preservation checks passed: survival, connection name in context, in-place refresh, click-to-switch, keyboard-to-switch, close-fallback-switch, no cross-DB leakage.');
  }finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
