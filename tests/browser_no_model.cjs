// With no AI connected: SQL still runs, natural-language features explain why they are unavailable.
const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events'),assert=require('node:assert/strict'),path=require('node:path');
(async()=>{const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py'),'--no-model']);let browser;child.stderr.on('data',b=>process.stderr.write(b));
try{const [data]=await once(child.stdout,'data');browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);
const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');
assert.equal(await page.inputValue('#provider'),'');assert.match(await page.locator('#provider option:checked').innerText(),/모델 없음 · SQL만/);
assert.equal(await page.locator('#compose-model-note').isVisible(),true);assert.match(await page.locator('#request-input').getAttribute('placeholder'),/자연어 요청은 처리할 수 없습니다/);
assert.equal(await page.locator('#run-conversation').isDisabled(),true);assert.equal(await page.locator('#side-provider').inputValue(),'');
await page.fill('#request-input','SELECT * FROM main.orders WHERE id=1');await page.click('#run-request');await idle();assert.match(await page.locator('#results').innerText(),/고객 1/,'SQL still runs');
await page.fill('#request-input','주문 목록 보여줘');await page.click('#run-request');await idle();
assert.match(await page.locator('#notice').innerText()+await page.locator('#results').innerText(),/AI 모델이 연결되지 않아/);
await page.click('[data-tab="knowledge"]');assert.equal(await page.locator('#start-analysis').isDisabled(),true);
assert.deepEqual(errors,[]);console.log('No-model browser checks passed: SQL-only picker, guidance, disabled AI features, SQL execution');
}finally{if(browser)await browser.close();child.kill();}})().catch(e=>{console.error(e);process.exitCode=1;});
