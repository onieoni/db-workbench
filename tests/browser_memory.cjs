const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events');
const C=require('./connections.cjs');
const assert=require('node:assert/strict'),path=require('node:path');
(async()=>{
 const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);let browser;child.stderr.on('data',b=>process.stderr.write(b));
 try{
  const [data]=await once(child.stdout,'data');browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);
  const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
  await page.fill('#request-input','고객 정보는 orders에서 조회해');await page.click('#run-request');await idle();
  const card=page.locator('#conversation-messages .memory-card');
  await page.fill('#conversation-input','아직 보내지 않은 질문');await page.locator('#conversation-input').focus();
  await page.evaluate(()=>memoryPanel.refresh());
  assert.equal(await page.inputValue('#conversation-input'),'아직 보내지 않은 질문');assert.equal(await page.evaluate(()=>document.activeElement.id),'conversation-input');
  await page.screenshot({path:'/private/tmp/db-workbench-memory-card.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.screenshot({path:'/private/tmp/db-workbench-memory-mobile.png',fullPage:true});await page.setViewportSize({width:1440,height:1000});
  await page.getByRole('button',{name:'답변·기억 개선 피드백',exact:true}).click();
  await page.getByLabel('기대했던 동작',{exact:true}).fill('후보가 없는 답변도 검토할 수 있어야 합니다.');
  await page.getByRole('button',{name:'피드백 저장',exact:true}).click();
  await card.getByRole('button',{name:'기억 제안 피드백',exact:true}).click();
  await page.getByLabel('피드백 유형',{exact:true}).selectOption('unnecessary');
  await page.getByLabel('기대했던 동작',{exact:true}).fill('이 조건은 이번 조회에만 사용해야 합니다.');
  await page.getByRole('button',{name:'피드백 저장',exact:true}).click();
  await card.getByRole('button',{name:'직접 검토',exact:true}).click();
  await card.getByRole('button',{name:'기억 수정하기',exact:true}).click();
  await page.getByLabel('기억 내용', {exact:true}).fill('고객 정보는 main.orders의 customer 컬럼에서 조회한다.');
  await page.getByRole('button',{name:'수정 내용 검토',exact:true}).click();
  await card.getByRole('button',{name:'기억하기',exact:true}).click();await page.waitForFunction(()=>document.querySelector('#conversation-messages .memory-card')?.innerText.includes('기억함'));
  await page.click('[data-tab="knowledge"]');
  assert.equal(await page.locator('#memory-feedback-list .memory-card').count(),2);
  await page.locator('#memory-feedback-list').getByRole('button',{name:'처리 상태 기록'}).first().click();
  await page.getByLabel('피드백 처리 상태',{exact:true}).selectOption('resolved');
  await page.getByLabel('처리 내용',{exact:true}).fill('일시 조건 사례로 확인했습니다.');
  await page.getByRole('button',{name:'처리 기록 저장',exact:true}).click();
  await page.reload();await require('./browser_start.cjs')(page);await idle();await page.click('[data-tab="knowledge"]');
  assert.match(await page.locator('#memory-feedback-list').innerText(),/해결/);
  await page.locator('#memory-list button').click();
  assert.match(await page.locator('dialog[open]').innerText(),/customer 컬럼/);await page.getByRole('button',{name:'닫기',exact:true}).click();
  await page.screenshot({path:'/private/tmp/db-workbench-memory.png',fullPage:true});
  await C.pick(page,{index:2});await idle();assert.equal(await page.locator('#memory-list button').count(),0,'No cross-DB memory');assert.equal(await page.locator('#memory-feedback-list .memory-card').count(),0,'No cross-DB feedback');
  assert.deepEqual(errors,[]);
  // Controlled transport: reversed version responses cannot change what is approved.
  const race=await browser.newPage();await race.setContent('<div id="memory-list"></div><div id="memory-candidates"></div>');
  await race.addScriptTag({path:path.resolve(__dirname,'../dbworkbench/static/memory.js')});
  await race.evaluate(()=>{
    window.pendingVersions={};window.restores=[];window.feedbackVersions=[];
    const document={title:'규칙',body:'version 3',evidence:[{quote:'사용자 설명'}]};
    window.panel=MemoryPanel.attach({isBlocked:()=>false,onNotice:()=>{},api:async(url,data)=>{
      if(url.endsWith('memory-document')){if(!data.version||data.version===3)return document;return new Promise(resolve=>pendingVersions[data.version]=()=>resolve({...document,body:'version '+data.version}));}
      if(url.endsWith('memory-revert'))restores.push(data.restoreVersion);
      if(url.endsWith('memory-feedback'))feedbackVersions.push(data.version);
      return {candidates:[],memories:[]};
    }});
    panel.update({id:'db',revision:'r'},{candidates:[],memories:[{memoryId:'m',version:3,title:'규칙',versions:[1,2,3],tables:[]}]});
  });
  await race.locator('#memory-list button').click();await race.getByLabel('기억 버전').selectOption('1');await race.getByLabel('기억 버전').selectOption('2');
  assert.equal(await race.getByRole('button',{name:'선택 버전으로 되돌리기'}).isDisabled(),true);
  await race.evaluate(()=>pendingVersions[2]());await race.waitForFunction(()=>!document.querySelector('dialog button').disabled);await race.evaluate(()=>pendingVersions[1]());
  assert.match(await race.locator('dialog pre').innerText(),/version 2/);
  await race.getByRole('button',{name:'이 기억 피드백',exact:true}).click();
  assert.match(await race.locator('dialog pre').innerText(),/version 2/);
  await race.getByLabel('기대했던 동작',{exact:true}).fill('이전 버전의 규칙을 확인해야 합니다.');
  await race.getByRole('button',{name:'피드백 저장',exact:true}).click();
  assert.deepEqual(await race.evaluate(()=>feedbackVersions),[2]);
  await race.evaluate(()=>panel.update({id:'db',revision:'r'},{candidates:[],memories:[{memoryId:'m',version:3,title:'규칙',versions:[1,2,3],tables:[]}]}));
  await race.locator('#memory-list button').click();await race.getByLabel('기억 버전').selectOption('2');await race.evaluate(()=>pendingVersions[2]());
  await race.getByRole('button',{name:'선택 버전으로 되돌리기'}).click();
  assert.deepEqual(await race.evaluate(()=>restores),[2]);await race.close();
  console.log('Memory approval and version-race browser checks passed');
 }finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
