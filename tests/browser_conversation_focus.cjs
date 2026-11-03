// Real HTTP/SQLite fixture. No company databases or live AI calls.
const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events');
const assert=require('node:assert/strict'),path=require('node:path');
(async()=>{
 const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);
 child.stderr.on('data',b=>process.stderr.write(b));let browser;
 try{
  const [data]=await once(child.stdout,'data');browser=await chromium.launch({headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[],requests=[];
  page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(r.url().endsWith('/execute'))requests.push(r.postDataJSON());});
  await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);
  const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
  const main=async text=>{await page.fill('#request-input',text);await page.click('#run-request');await idle();};
  const side=async text=>{await page.fill('#conversation-input',text);await page.click('#run-conversation');await idle();};
  // Execute only a dragged selection; SQL errors and timestamp previews must stay out of AI chat.
  const editor=page.locator('#request-input');
  const selected=async sql=>{const before='이 문장은 실행하지 않음\n\n',text=before+sql+'\n\nSELECT 999';await editor.fill(text);await editor.evaluate((el,range)=>{el.focus();el.setSelectionRange(...range);},[before.length,before.length+sql.length]);await page.keyboard.press('Meta+Enter');await idle();assert.equal(requests.at(-1).input,sql);};
  await selected('SELECT 7 AS selected');assert.equal(await page.locator('#results tbody td').first().innerText(),'7');
  for(const sql of ['-- comment\nUPDATE main.orders SET amount=ABS(3) WHERE id=1','WITH x AS (SELECT missing FROM main.orders) SELECT * FROM x','SELEC * FROM main.orders']){
    await selected(sql);assert.equal(await page.locator('#conversation-panel').isVisible(),false);
    assert.equal(await page.evaluate(()=>document.activeElement.id),'request-input');assert(await page.locator('#notice.error').isVisible());
    assert.equal(await page.locator('.conversation-message').count(),0,'SQL failures are not AI messages');
  }
  await selected('UPDATE main.orders SET customer=NOW(3) WHERE id IN (1,2) AND amount>0 AND customer IS NOT NULL');
  assert.equal(await page.locator('#preview-dialog').isVisible(),true);assert.match(await page.locator('#preview-sql').innerText(),/NOW\(3\)/);
  assert.equal(await page.locator('.conversation-message').count(),0);await page.locator('#preview-dialog [data-close]').first().click();
  await main('SELECT * FROM main.orders WHERE id=1');
  await page.click('#main-new-question');
  await main('clinkers 도메인 설명해줘');
  assert.equal(await page.locator('#composer-home #request-input').count(),1,'Main editor stays below results');
  assert.equal(await page.locator('#side-composer #request-input').count(),0);
  assert.equal(await page.locator('#conversation-input').isVisible(),true);
  assert.equal(await page.evaluate(()=>document.activeElement.id),'conversation-input');
  assert.equal(await page.locator('#query-composer').evaluate(e=>e.classList.contains('composer-muted')),true);
  assert.equal(requests.at(-1).viewContext,null);
  await page.screenshot({path:'/private/tmp/db-workbench-conversation-focus.png',fullPage:true,animations:'disabled'});
  await side('그 대상 조회해줘');
  assert(requests.at(-1).contextRequestId);
  assert.equal(await page.evaluate(()=>document.activeElement.id),'request-input');
  assert.equal(await page.locator('#query-composer').evaluate(e=>e.classList.contains('composer-muted')),false);
  await page.fill('#conversation-input','이전 주제의 보내지 않은 답변');
  await page.click('#main-new-question');
  await main('우선 유저정보 조회해줘');
  assert.equal(await page.inputValue('#conversation-input'),'','An old side draft must not be retargeted');
  assert.equal(requests.at(-1).contextRequestId,null);assert.equal(requests.at(-1).viewContext,null);
  await page.click('#continue-result');await side('이 결과 설명해줘');
  assert(requests.at(-1).viewContext.sql);assert(requests.at(-1).contextRequestId);
  await page.click('#request-input');
  assert.equal(await page.locator('#query-composer').evaluate(e=>e.classList.contains('composer-muted')),false);
  await main('그중 활성 사용자만');
  assert(requests.at(-1).viewContext.sql);assert.equal(requests.at(-1).contextRequestId,null);
  assert.match(await page.locator('#main-context-label').innerText(),/현재 결과 기준/);
  await page.click('#main-new-question');assert.match(await page.locator('#main-context-label').innerText(),/새 질문/);
  await page.click('#main-use-result');assert.match(await page.locator('#main-context-label').innerText(),/현재 결과 기준/);
  // Deliberate keyboard navigation during a pending request must win over auto focus.
  await page.fill('#request-input','SELECT * FROM main.orders');
  let release;const gate=new Promise(resolve=>release=resolve);
  await require('./route_once.cjs')(page,'**/execute',async route=>{await gate;await route.continue();});
  await page.click('#run-request');
  await page.locator('#side-history-tab').focus();await page.keyboard.press('ArrowLeft');
  const focused=await page.evaluate(()=>document.activeElement.id);
  release();await idle();
  assert.equal(await page.evaluate(()=>document.activeElement.id),focused,'Do not steal keyboard focus');
  await main('사용자 삭제해줘');await side('응 그 사용자만');
  assert.equal(await page.locator('#preview-dialog').isVisible(),true);
  await page.click('#confirm-write');await idle();
  assert.match(await page.locator('#conversation-messages').innerText(),/변경을 적용했습니다/);
  await main('SELECT * FROM main.empty_table');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'request-input');
  await main('없는 컬럼 조회해줘');
  assert.equal(await page.locator('#conversation-input').isVisible(),true);
  assert.match(await page.locator('#conversation-messages').innerText(),/no such column/);
  await page.setViewportSize({width:390,height:844});await page.emulateMedia({reducedMotion:'reduce'});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.screenshot({path:'/private/tmp/db-workbench-conversation-focus-mobile.png',fullPage:true,animations:'disabled'});
  assert.deepEqual(errors,[]);
  console.log('Conversation focus checks passed');
 }finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
