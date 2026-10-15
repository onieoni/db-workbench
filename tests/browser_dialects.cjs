// Initial schema collection must also refresh runtime compatibility for completion.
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
  const [data]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(([code])=>{throw new Error('Fixture exited: '+code);})]);
  browser=await chromium.launch({headless:true});const page=await browser.newPage();
  let details=0;
  await page.route(/\/api\/connections\/[^/]+$/,async route=>{
   const response=await route.fetch();const detail=await response.json();details++;
   if(details===1)detail.schema={tables:[]};
   else detail.dialect={...detail.dialect,runtime:{sqlMode:'ANSI_QUOTES'},runtimeStatus:'collected',blockingReason:'SQL 모드 호환 확인 필요'};
   await route.fulfill({response,json:detail});
  });
  await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);
  await page.waitForFunction(()=>!document.querySelector('#workspace').hidden&&document.querySelector('#workspace').getAttribute('aria-busy')==='false');
  assert.match(await page.locator('#completion-status').innerText(),/자동완성 중지/);
  await page.fill('#request-input','SELECT * FROM main.or');await page.keyboard.press('Control+Space');
  assert.equal(await page.locator('#sql-completion').isVisible(),false);
  console.log('Initial dialect refresh browser regression passed.');
 }finally{if(browser)await browser.close();child.kill();await once(child,'exit');}
})().catch(error=>{console.error(error);process.exitCode=1;});
