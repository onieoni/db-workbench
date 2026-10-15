const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events');
const assert=require('node:assert/strict'),path=require('node:path');
(async()=>{
 const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);let browser;child.stderr.on('data',b=>process.stderr.write(b));
 try{
  const [data]=await once(child.stdout,'data');browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);
  const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
  await page.fill('#request-input','고객 조회 위치를 기억해줘');await page.click('#run-request');await idle();
  const answer=()=>page.locator('#conversation-messages').getByRole('button',{name:'질문에 답하기',exact:true}).first();
  // The same button on the knowledge tab must visibly open the conversation instead of doing nothing.
  await page.click('[data-tab="knowledge"]');await page.locator('#memory-candidates').getByRole('button',{name:'질문에 답하기',exact:true}).first().click();await idle();
  await page.waitForFunction(()=>!document.querySelector('#tab-query').hidden&&document.querySelector('#conversation-messages').innerText.includes('확인 질문:')&&document.activeElement?.id==='conversation-input');
  await page.fill('#conversation-input','항상 orders에서 조회해');await page.click('#run-conversation');await idle();
  assert.match(await page.locator('#conversation-messages').innerText(),/확인 질문 문맥 연결됨/);
  // An old clarification response must not clear another DB's draft or anchor.
  let release;const gate=new Promise(resolve=>release=resolve);
  await page.route('**/memory-question',async route=>{await gate;await route.continue();},{times:1});
  await answer().click();await page.selectOption('#connection-select',{index:2});await idle();
  await page.fill('#request-input','다른 DB의 보내지 않은 질문');release();
  await page.waitForResponse(response=>response.url().endsWith('/memory-question'));
  assert.equal(await page.inputValue('#request-input'),'다른 DB의 보내지 않은 질문');
  assert.equal(await page.evaluate(()=>conversation.context.contextRequestId),null);
  assert.deepEqual(errors,[]);console.log('Memory review clarification and cross-DB race checks passed');
 }finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
