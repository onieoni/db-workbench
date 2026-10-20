const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events');
const C=require('./connections.cjs');
const assert=require('node:assert/strict'),path=require('node:path');
(async()=>{
 const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);let browser;child.stderr.on('data',b=>process.stderr.write(b));
 try{
  const [data]=await once(child.stdout,'data');browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);
  const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
  await page.fill('#request-input','고객 조회 위치를 기억해줘');await page.click('#run-request');await idle();
  const answer=()=>page.locator('#conversation-messages').getByRole('button',{name:'질문에 답하기',exact:true}).first();
  // Knowledge tab: the answer conversation opens under the card; reads wait for approval.
  const mainContext=await page.evaluate(()=>conversation.context.contextRequestId);
  await page.click('[data-tab="analysis"]');const card=page.locator('#memory-candidates .memory-card').first();
  await card.getByRole('button',{name:'질문에 답하기',exact:true}).click();
  const thread=card.locator('.knowledge-thread');await thread.waitFor();
  assert.equal(await page.locator('#tab-query').isHidden(),true,'stays on the analysis screen');
  assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label')),'기억 확인 답변');
  assert.match(await thread.innerText(),/확인 질문: 고객 조회 위치는 항상 orders인가요\?/);
  assert.equal(await card.locator('.memory-details').evaluate(d=>d.open),false,'evidence is folded');
  const send=async text=>{await thread.getByRole('textbox',{name:'기억 확인 답변'}).fill(text);await thread.getByRole('button',{name:'보내기'}).click();await page.waitForFunction(()=>!document.querySelector('.knowledge-thread textarea')?.disabled);};
  const executes=[];page.on('request',r=>{if(/\/(query|knowledge-lookup)$/.test(r.url()))executes.push(r.url());});
  await send('도메인 확인 1');assert.match(await thread.innerText(),/제가 한번 찾아보겠습니다/);assert.match(await thread.locator('.knowledge-sql').last().innerText(),/main\.orders/);assert.deepEqual(executes,[],'no read before approval');
  await thread.getByRole('button',{name:'이번만 허용'}).click();await page.waitForFunction(()=>/조회 근거로 확인했습니다/.test(document.querySelector('.knowledge-thread').innerText));
  assert.match(await thread.locator('.knowledge-result').innerText(),/main\.orders · 1행/);
  await send('도메인 확인 2');await thread.getByRole('button',{name:'거절'}).click();await page.waitForFunction(()=>/조회하지 않았습니다/.test(document.querySelector('.knowledge-thread').innerText));
  await send('도메인 확인 3');await thread.getByRole('button',{name:'이 DB에서 항상 허용'}).click();await page.waitForFunction(()=>/자동 허용 중/.test(document.querySelector('.knowledge-permission').innerText));
  await send('도메인 확인 4');assert.match(await thread.locator('.knowledge-message').last().innerText(),/자동 조회로 확인했습니다/);assert.equal(await thread.getByRole('button',{name:'이번만 허용'}).count(),0);
  await thread.getByRole('button',{name:'허용 해제'}).click();await page.waitForFunction(()=>/허용 여부를 묻습니다/.test(document.querySelector('.knowledge-permission').innerText));
  assert.equal(await page.evaluate(()=>conversation.context.contextRequestId),mainContext,'main conversation context untouched');
  await page.click('[data-tab="query"]');
  await answer().click();await page.waitForFunction(m=>conversation.context.contextRequestId!==m&&document.activeElement?.id==='conversation-input',mainContext);
  await page.fill('#conversation-input','항상 orders에서 조회해');await page.click('#run-conversation');await idle();
  assert.match(await page.locator('#conversation-messages').innerText(),/확인 질문 문맥 연결됨/);
  // An old clarification response must not clear another DB's draft or anchor.
  let release;const gate=new Promise(resolve=>release=resolve);
  await require('./route_once.cjs')(page,'**/memory-question',async route=>{await gate;await route.continue();});
  await answer().click();await C.pick(page,{index:2});await idle();
  await page.fill('#request-input','다른 DB의 보내지 않은 질문');release();
  await page.waitForResponse(response=>response.url().endsWith('/memory-question'));
  assert.equal(await page.inputValue('#request-input'),'다른 DB의 보내지 않은 질문');
  assert.equal(await page.evaluate(()=>conversation.context.contextRequestId),null);
  assert.deepEqual(errors,[]);console.log('Memory review clarification and cross-DB race checks passed');
 }finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
