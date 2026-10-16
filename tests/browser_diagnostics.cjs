const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events');
const C=require('./connections.cjs');
const assert=require('node:assert/strict'),path=require('node:path');
(async()=>{
 const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);let browser;child.stderr.on('data',b=>process.stderr.write(b));
 try{
  const [data]=await once(child.stdout,'data');browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);
  const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
  await page.click('[data-tab="knowledge"]');await page.fill('#note-title','주문 <img src=x onerror=alert(1)>');await page.fill('#note-body','orders customer: BODY_NOT_IN_DIAGNOSTICS');await page.click('#note-form button[type="submit"]');await idle();
  await page.click('[data-tab="query"]');await page.fill('#request-input','그 대상 조회해줘');await page.click('#run-request');await idle();
  await page.click('#side-history-tab');const trace=page.locator('#request-history .request-diagnostics').first();
  assert.equal(await trace.getAttribute('open'),null);await trace.locator('summary').click();
  assert.match(await trace.innerText(),/AI 호출 1회/);assert.match(await trace.innerText(),/개인 노트 · 주문/);assert.match(await trace.innerText(),/main.orders/);
  assert.doesNotMatch(await trace.innerText(),/BODY_NOT_IN_DIAGNOSTICS/);assert.equal(await trace.locator('img').count(),0);
  await page.screenshot({path:'/private/tmp/db-workbench-diagnostics.png',fullPage:true});
  await page.click('#side-conversation-tab');await page.getByRole('button',{name:'답변·기억 개선 피드백',exact:true}).click();
  await page.getByLabel('피드백 유형',{exact:true}).selectOption('wrong_query');await page.getByLabel('기대했던 동작',{exact:true}).fill('주문 이력은 제외되어야 합니다.');await page.getByRole('button',{name:'피드백 저장',exact:true}).click();
  await page.click('[data-tab="knowledge"]');await page.locator('#memory-feedback-list').getByRole('button',{name:'처리 상태 기록'}).click();
  const feedbackTrace=page.locator('dialog[open] .request-diagnostics');await feedbackTrace.locator('summary').click();assert.match(await feedbackTrace.innerText(),/개인 노트 · 주문/);
  await page.getByLabel('개선 원인',{exact:true}).selectOption('knowledge');await page.getByLabel('처리 내용',{exact:true}).fill('당시 문서에 이력 제외 기준이 없었음');await page.getByRole('button',{name:'처리 기록 저장',exact:true}).click();
  await page.reload();await require('./browser_start.cjs')(page);await idle();await page.click('[data-tab="knowledge"]');await page.locator('#memory-feedback-list').getByRole('button',{name:'처리 상태 기록'}).click();
  assert.equal(await page.getByLabel('개선 원인',{exact:true}).inputValue(),'knowledge');assert.match(await page.locator('dialog[open]').innerText(),/이력 제외 기준이 없었음/);
  await page.getByRole('button',{name:'닫기',exact:true}).click();await C.pick(page,{index:2});await idle();
  assert.equal(await page.locator('#request-history .request-diagnostics').count(),0);assert.equal(await page.locator('#memory-feedback-list .memory-card').count(),0);assert.deepEqual(errors,[]);
  console.log('Request diagnostics, safe metadata, feedback snapshot/cause and connection isolation passed');
 }finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
