const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events');
const assert=require('node:assert/strict'),path=require('node:path');
(async()=>{
 const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);
 child.stderr.on('data',b=>process.stderr.write(b));let browser;
 try{
  const [data]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw Error('fixture exited');})]);
  browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000},acceptDownloads:true});
  const errors=[],queries=[];page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(/\/(execute|query|browse)$/.test(r.url()))queries.push(r.url());});
  let state={currentVersion:'0.1.0',latestVersion:'0.2.0',status:'available',notes:'새 기능 <script>window.injected=true</script>'};
  await page.route('**/api/updates/check',route=>route.fulfill({contentType:'application/json',body:JSON.stringify(state)}));
  await page.route('**/api/updates/download',route=>{assert.equal(route.request().postDataJSON().version,'0.2.0');return route.fulfill({contentType:'application/zip',body:Buffer.from('fixture archive')});});
  await page.goto('http://127.0.0.1:'+Number(String(data).trim()));
  await page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');
  await page.waitForFunction(()=>!document.querySelector('#update-notice').hidden);
  assert.equal(await page.locator('#update-dialog').isVisible(),false);
  await page.fill('#request-input','아직 작성 중인 질문');const count=queries.length;
  await page.click('#update-notice');assert.match(await page.locator('#update-notes').innerText(),/<script>/);
  assert.equal(await page.evaluate(()=>window.injected),undefined);
  const pending=page.waitForEvent('download');await page.click('#download-update');const download=await pending;
  assert.equal(download.suggestedFilename(),'db-workbench-0.2.0.zip');assert.equal(await download.failure(),null);
  await page.click('#close-update-dialog');assert.equal(await page.inputValue('#request-input'),'아직 작성 중인 질문');assert.equal(queries.length,count);
  await page.screenshot({path:'/tmp/db-workbench-updates.png',fullPage:true});
  state={currentVersion:'0.1.0',status:'unavailable',message:'로그인 또는 네트워크를 확인하세요.'};
  await page.click('#check-updates');await page.waitForFunction(()=>document.querySelector('#update-status').textContent.includes('로그인'));
  assert.equal(await page.locator('#download-update').isDisabled(),true);assert.equal(await page.locator('#update-notice').isVisible(),false);
  state={currentVersion:'0.1.0',latestVersion:'0.1.0',status:'current'};
  await page.click('#recheck-updates');await page.waitForFunction(()=>document.querySelector('#update-status').textContent.includes('더 최신'));
  await page.click('#close-update-dialog');await page.setViewportSize({width:390,height:844});
  assert.equal(await page.locator('#check-updates').isVisible(),true);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.deepEqual(errors,[]);console.log('Update browser checks passed: quiet notification, notes safety, download, editor preservation, offline/current and mobile.');
 }finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
