const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events');
const assert=require('node:assert/strict'),path=require('node:path');
(async()=>{
 const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);let browser;child.stderr.on('data',b=>process.stderr.write(b));
 try{
  const [data]=await once(child.stdout,'data');browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:'+Number(String(data).trim()));
  const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
  await page.fill('#request-input','고객 정보는 orders에서 조회해');await page.click('#run-request');await idle();
  const card=page.locator('#conversation-messages .memory-card');
  await page.fill('#conversation-input','아직 보내지 않은 질문');await page.locator('#conversation-input').focus();
  await page.evaluate(()=>memoryPanel.refresh());
  assert.equal(await page.inputValue('#conversation-input'),'아직 보내지 않은 질문');assert.equal(await page.evaluate(()=>document.activeElement.id),'conversation-input');
  await page.screenshot({path:'/private/tmp/db-workbench-memory-card.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.screenshot({path:'/private/tmp/db-workbench-memory-mobile.png',fullPage:true});await page.setViewportSize({width:1440,height:1000});
  await card.getByRole('button',{name:'직접 검토',exact:true}).click();
  await card.getByRole('button',{name:'수정',exact:true}).click();
  await page.getByLabel('기억 내용', {exact:true}).fill('고객 정보는 main.orders의 customer 컬럼에서 조회한다.');
  await page.getByRole('button',{name:'수정 내용 검토',exact:true}).click();
  await card.getByRole('button',{name:'기억하기',exact:true}).click();await page.waitForFunction(()=>document.querySelector('#conversation-messages .memory-card')?.innerText.includes('기억함'));
  await page.click('[data-tab="knowledge"]');await page.locator('#memory-list button').click();
  assert.match(await page.locator('dialog[open]').innerText(),/customer 컬럼/);await page.getByRole('button',{name:'닫기',exact:true}).click();
  await page.screenshot({path:'/private/tmp/db-workbench-memory.png',fullPage:true});
  await page.selectOption('#connection-select',{index:2});await idle();assert.equal(await page.locator('#memory-list button').count(),0,'No cross-DB memory');
  assert.deepEqual(errors,[]);
  // Controlled transport: reversed version responses cannot change what is approved.
  const race=await browser.newPage();await race.setContent('<div id="memory-list"></div><div id="memory-candidates"></div>');
  await race.addScriptTag({path:path.resolve(__dirname,'../dbworkbench/static/memory.js')});
  await race.evaluate(()=>{
    window.pendingVersions={};window.restores=[];
    const document={title:'규칙',body:'version 3',evidence:[{quote:'사용자 설명'}]};
    window.panel=MemoryPanel.attach({isBlocked:()=>false,onNotice:()=>{},api:async(url,data)=>{
      if(url.endsWith('memory-document')){if(!data.version)return document;return new Promise(resolve=>pendingVersions[data.version]=()=>resolve({...document,body:'version '+data.version}));}
      if(url.endsWith('memory-revert'))restores.push(data.restoreVersion);
      return {candidates:[],memories:[]};
    }});
    panel.update({id:'db',revision:'r'},{candidates:[],memories:[{memoryId:'m',version:3,title:'규칙',versions:[1,2,3],tables:[]}]});
  });
  await race.locator('#memory-list button').click();await race.getByLabel('기억 버전').selectOption('1');await race.getByLabel('기억 버전').selectOption('2');
  assert.equal(await race.getByRole('button',{name:'선택 버전으로 되돌리기'}).isDisabled(),true);
  await race.evaluate(()=>pendingVersions[2]());await race.waitForFunction(()=>!document.querySelector('dialog button').disabled);await race.evaluate(()=>pendingVersions[1]());
  assert.match(await race.locator('dialog pre').innerText(),/version 2/);await race.getByRole('button',{name:'선택 버전으로 되돌리기'}).click();
  assert.deepEqual(await race.evaluate(()=>restores),[2]);await race.close();
  console.log('Memory approval and version-race browser checks passed');
 }finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
