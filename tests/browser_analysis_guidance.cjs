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
  await page.waitForFunction(()=>document.querySelector('#analysis-interviews .interview-group'));
  assert.equal(await page.locator('#analysis-guidance').isVisible(),false);
  // Interview questions open as conversations on the 스키마 분석 screen (not the query panel).
  const thread=page.locator('#schema-thread .knowledge-thread'),threadText=()=>thread.innerText();
  // Questions are grouped per table; each open question offers 답하기 and 건너뛰기.
  // Tables are folded one-line rows; opening one shows its questions with 답하기 / 건너뛰기.
  const group=name=>page.locator('#analysis-interviews .interview-group').filter({has:page.locator('summary[title="'+name+'"]')});
  const openGroup=async name=>{if(!await group(name).evaluate(d=>d.open))await group(name).locator('summary').click();};
  assert.equal(await page.locator('#analysis-interviews .interview-group').count(),2);assert.equal(await page.locator('#analysis-interviews .interview-group[open]').count(),0);
  await openGroup('main.orders');await group('main.orders').getByRole('button',{name:'답하기',exact:true}).first().click();await thread.waitFor();
  assert.equal(await page.locator('#tab-analysis').isVisible(),true);assert.match(await threadText(),/금액 단위와 업무상 예외/);assert.match(await threadText(),/main.orders/);
  await openGroup('main.empty_table');assert.equal(await page.locator('#analysis-interviews .interview-group[open]').count(),1);
  await group('main.empty_table').getByRole('button',{name:'답하기',exact:true}).first().click();await page.waitForFunction(()=>/main.empty_table/.test(document.querySelector('#schema-thread').innerText));
    await page.locator('#schema-threads .schema-thread-item').filter({hasText:'main.orders'}).click();await page.waitForFunction(()=>/main.orders/.test(document.querySelector('#schema-thread').innerText));
  assert.equal(await page.locator('#schema-threads .schema-thread-item').count(),2);assert.equal(await page.locator('#schema-threads .schema-thread-item.active').count(),1);
  const queries=[];page.on('request',r=>{if(r.url().endsWith('/query'))queries.push(r.url());});
  await thread.getByRole('textbox',{name:'기억 확인 답변'}).fill('금액은 원 단위이고 예외는 없습니다.');await thread.getByRole('button',{name:'보내기'}).click();
  await page.waitForFunction(()=>/SQL을 실행하지 않습니다/.test(document.querySelector('#schema-thread').innerText));assert.equal(queries.length,0);
  const card=page.locator('#memory-candidates .memory-card').first();await card.getByRole('button',{name:'직접 검토',exact:true}).click();await card.getByRole('button',{name:'기억하기',exact:true}).click();
  await page.waitForFunction(()=>/주문 금액 단위/.test(document.querySelector('#memory-list').innerText));await page.getByRole('button',{name:/완료한 테이블 1개 보기/}).click();await openGroup('main.orders');assert.match(await group('main.orders').textContent(),/답변함/);
  // 건너뛰기 folds the question under its table; 다시 표시 brings it back. Nothing is sent to the AI.
  await openGroup('main.empty_table');await group('main.empty_table').getByRole('button',{name:'건너뛰기'}).first().click();
  await page.waitForFunction(()=>/건너뜀/.test(document.querySelector('#analysis-interviews').textContent));assert.match(await group('main.empty_table').locator('summary').textContent(),/완료/);
  assert.match(await page.locator('#analysis-interview-count').textContent(),/모두 확인함/);
  await group('main.empty_table').getByRole('button',{name:'다시 표시'}).click();
  await page.waitForFunction(()=>!/건너뜀/.test(document.querySelector('#analysis-interviews').textContent));
  await page.screenshot({path:'/private/tmp/dbw-analysis-interview.png',fullPage:true,animations:'disabled'});
  await C.pick(page,{index:2});await idle();assert.equal(await page.locator('#analysis-guidance').isVisible(),true);assert.equal(await page.locator('#analysis-interviews button').count(),0);
  assert.deepEqual(errors,[]);console.log('Analysis guidance/interview/approved-memory browser checks passed');
 }finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
