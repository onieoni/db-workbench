const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events');
const assert=require('node:assert/strict'),path=require('node:path');
(async()=>{
 const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py'),'--lookups']);let browser;
 child.stderr.on('data',b=>process.stderr.write(b));
 try{
  const [data]=await once(child.stdout,'data');browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:'+Number(String(data).trim()));const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
  await page.fill('#request-input','at 도메인 genai 데이터를 INSERT 쿼리로 뽑아줘');await page.click('#run-request');await idle();
  assert.equal(await page.locator('.result-tab').count(),1);assert.match(await page.locator('#results').innerText(),/INSERT INTO genai.*52.*synthetic data/);
  assert.match(await page.locator('#request-progress-steps').innerText(),/대상 확인 조회/);assert.equal(await page.locator('#preview-dialog').isVisible(),false);assert.equal(await page.evaluate(()=>document.activeElement.id),'request-input');
  assert.match(await page.locator('#conversation-messages').innerText(),/도메인 52/);assert.doesNotMatch(await page.locator('#conversation-messages').innerText(),/aT_2026/);
  await page.click('#main-new-question');await page.fill('#request-input','도메인 후보들 확인해줘');await page.click('#run-request');await idle();
  assert.match(await page.locator('.lookup-choices').innerText(),/bT_2026/);assert.equal(await page.locator('.result-tab').count(),1);assert.equal(await page.evaluate(()=>document.activeElement.id),'conversation-input');
  await page.reload();await idle();assert.equal(await page.locator('.lookup-choices').count(),0);assert.doesNotMatch(await page.locator('#conversation-messages').innerText(),/bT_2026/);
  await page.screenshot({path:'/private/tmp/dbw-lookup-complete.png',fullPage:true});assert.deepEqual(errors,[]);console.log('Intermediate lookup -> INSERT text -> final-only result/focus browser checks passed');
 }finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
