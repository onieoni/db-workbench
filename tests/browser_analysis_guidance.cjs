const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events');
const C=require('./connections.cjs');
const assert=require('node:assert/strict'),path=require('node:path');
(async()=>{
 const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);let browser;child.stderr.on('data',b=>process.stderr.write(b));
 try{
  const [data]=await once(child.stdout,'data');browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);
  const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
  assert.equal(await page.locator('#analysis-guidance').isVisible(),true);
  await page.click('#defer-analysis');await idle();await page.reload();await require('./browser_start.cjs')(page);await idle();assert.equal(await page.locator('#analysis-guidance').isVisible(),false);
  await page.click('#open-analysis');await page.click('#start-analysis');await idle();
  await page.waitForFunction(()=>document.querySelector('#analysis-interviews button'));
  assert.equal(await page.locator('#analysis-guidance').isVisible(),false);
  await page.locator('#analysis-interviews button').first().click();await idle();
  assert.match(await page.locator('#conversation-messages').innerText(),/금액 단위와 업무상 예외/);
  assert.match(await page.locator('#conversation-context').innerText(),/main.orders/);
  await page.click('[data-tab="knowledge"]');await page.locator('#analysis-interviews button').nth(1).click();await idle();
  assert.match(await page.locator('#conversation-context').innerText(),/main.empty_table/);
  await page.click('[data-tab="knowledge"]');await page.locator('#analysis-interviews button').first().click();await idle();
  assert.match(await page.locator('#conversation-context').innerText(),/main.orders/);
  assert.match(await page.locator('.conversation-anchor').innerText(),/main.orders/);
  assert.equal(await page.locator('.conversation-anchor').evaluate(el=>{const log=document.getElementById('conversation-messages');return el.getBoundingClientRect().top>=log.getBoundingClientRect().top-1&&el.getBoundingClientRect().top<log.getBoundingClientRect().bottom;}),true);
  const queries=[];page.on('request',r=>{if(r.url().endsWith('/query'))queries.push(r.url());});
  await page.fill('#conversation-input','금액은 원 단위이고 예외는 없습니다.');await page.click('#run-conversation');await idle();
  assert.equal(queries.length,0);assert.match(await page.locator('#conversation-messages').innerText(),/SQL을 실행하지 않습니다/);
  const card=page.locator('#conversation-messages .memory-card').first();await card.getByRole('button',{name:'직접 검토',exact:true}).click();await card.getByRole('button',{name:'기억하기',exact:true}).click();
  await page.click('[data-tab="knowledge"]');assert.match(await page.locator('#memory-list').innerText(),/주문 금액 단위/);assert.match(await page.locator('#analysis-interviews').innerText(),/답변 있음/);
  await page.screenshot({path:'/private/tmp/dbw-analysis-interview.png',fullPage:true,animations:'disabled'});
  await C.pick(page,{index:2});await idle();assert.equal(await page.locator('#analysis-guidance').isVisible(),true);assert.equal(await page.locator('#analysis-interviews button').count(),0);
  assert.deepEqual(errors,[]);console.log('Analysis guidance/interview/approved-memory browser checks passed');
 }finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
