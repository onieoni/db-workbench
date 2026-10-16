const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events');
const C=require('./connections.cjs');
const assert=require('node:assert/strict'),path=require('node:path');
(async()=>{
 const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);let browser;
 try{
 const [data]=await once(child.stdout,'data');browser=await chromium.launch({headless:true});const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
 let release;await page.route('**/execute',async route=>{await new Promise(resolve=>release=resolve);await route.continue();});
 await page.fill('#request-input','SELECT * FROM orders');await page.click('#run-request');await page.locator('#request-progress[data-state=pending]').waitFor();
 await page.waitForFunction(()=>document.querySelector('#request-progress-time').textContent!=='0초 경과');assert.match(await page.locator('#request-progress-label').innerText(),/기다리는 중/);release();await idle();assert.match(await page.locator('#request-progress-label').innerText(),/조회 결과/);
 assert.equal(await page.locator('#request-progress ol,#request-progress li').count(),0);
 const elapsed=await page.locator('#request-progress-time').innerText();await page.waitForTimeout(1100);assert.equal(await page.locator('#request-progress-time').innerText(),elapsed);
 let currentLabel='테이블별 추출 데이터 조회';
 await page.route('**/request-progress',route=>route.fulfill({contentType:'application/json',body:JSON.stringify({steps:[{label:'AI 응답 대기'},{label:currentLabel},{label:currentLabel}]})}));
 await page.fill('#request-input','SELECT 2');await page.click('#run-request');
 await page.waitForFunction(()=>document.querySelector('#request-progress-label').textContent==='테이블별 추출 데이터 조회');
 currentLabel='INSERT 문장 생성';await page.waitForFunction(()=>document.querySelector('#request-progress-label').textContent==='INSERT 문장 생성');
 await page.waitForTimeout(2100);assert.equal(await page.locator('#request-progress').isVisible(),true);
 assert.doesNotMatch(await page.locator('#request-progress').innerText(),/AI 응답 대기|테이블별 추출 데이터 조회/);
 release();await idle();await page.unroute('**/request-progress');
 await page.locator('#request-progress').waitFor({state:'hidden'});
 await page.unroute('**/execute');await page.route('**/execute',route=>route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({error:'합성 오류'})}));
 await page.fill('#request-input','SELECT 1');await page.click('#run-request');await idle();assert.equal(await page.locator('#request-progress').getAttribute('data-state'),'error');
 await C.pick(page,{index:2});await idle();assert.equal(await page.locator('#request-progress').isVisible(),false);assert.deepEqual(errors,[]);console.log('Request pending/elapsed/completion/error/reset checks passed');
 }finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
