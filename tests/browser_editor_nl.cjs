// Natural-language blocks in the editor: the final SQL is written under the question (now or after the conversation),
// running the same question again reuses it without the AI (as edited), "AI에 새로 질문" replaces it.
const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events'),assert=require('node:assert/strict'),path=require('node:path');
(async()=>{const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);let browser;child.stderr.on('data',b=>process.stderr.write(b));
try{const [data]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(([code])=>{throw new Error('Fixture exited before ready: '+code);})]);browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);
const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
const sent=[];page.on('request',r=>{if(new URL(r.url()).pathname.endsWith('/execute'))sent.push(JSON.parse(r.postData()));});
const editor=page.locator('#request-input'),value=()=>editor.inputValue(),caret=pos=>editor.evaluate((e,p)=>{e.focus();e.setSelectionRange(p,p);},pos);
const blocks=async()=>(await value()).split('\n').filter(l=>l.startsWith('-- ↳ AI SQL')).length;
// 1. A question that the AI answers right away: its SQL goes under the question as a marked block.
await editor.fill('최근 주문 보여줘');await page.keyboard.press('ControlOrMeta+Enter');await idle();
let text=await value();assert.match(text,/^최근 주문 보여줘\n\n-- ↳ AI SQL · .* · 바로 생성 · q:[0-9a-f]{8}\nSELECT\n  (\d+) AS generation\nLIMIT 501$/,text);
const first=text.match(/  (\d+) AS generation/)[1];assert.equal(sent.at(-1).inputType,'auto');
assert.match(await page.locator('#editor-run-info').innerText(),/질문 아래에 적었습니다/);
// 2. Running the same question again runs the saved SQL: no AI call, same result.
const asked=sent.length;await caret(3);await page.keyboard.press('ControlOrMeta+Enter');await idle();
assert.equal(sent.length,asked+1);assert.equal(sent.at(-1).inputType,'sql');assert.match(sent.at(-1).input,/^-- ↳ AI SQL/);
assert.equal(await page.locator('#results tbody td').first().innerText(),first);assert.match(await page.locator('#editor-run-info').innerText(),/저장된 AI SQL 실행 · AI 호출 없음/);
// 3. The block is ordinary text: an edit is what runs next time.
await editor.fill((await value()).replace(first+' AS generation','777 AS generation'));await caret(3);await page.keyboard.press('ControlOrMeta+Enter');await idle();
assert.equal(await page.locator('#results tbody td').first().innerText(),'777');
// 4. "AI에 새로 질문" asks again and replaces the block (still one block under the question).
await page.locator('.editor-run-action',{hasText:'AI에 새로 질문'}).click();await idle();
assert.equal(sent.at(-1).inputType,'natural');assert.equal(await blocks(),1);assert.doesNotMatch(await value(),/777/);
// 5. A question that needs more information: the conversation asks back, nothing is written yet; the reply's SQL is
//    written under that question in its own tab, even after switching to another tab, before the next block.
const before=await value();
await editor.fill(before+'\n\n매출 상위 고객 보여줘\n\nSELECT 9 AS tail');await caret((await value()).indexOf('매출'));
await page.keyboard.press('ControlOrMeta+Enter');await idle();
assert.equal(await page.locator('#conversation-panel').isVisible(),true);assert.match(await page.locator('#conversation-messages').innerText(),/기간은 어떻게 할까요/);
assert.equal(await blocks(),1,'no SQL yet');
await page.click('.worksheet-add');await editor.fill('다른 탭 메모');
await page.fill('#conversation-input','전체 기간으로');await page.click('#run-conversation');await idle();
assert.equal(await value(),'다른 탭 메모','the active tab is untouched');
await page.locator('.worksheet-label',{hasText:'SQL 1'}).click();text=await value();
assert.match(text,/매출 상위 고객 보여줘\n\n-- ↳ AI SQL · .* · 대화 2회 · q:[0-9a-f]{8}\nSELECT\n  customer,\n  amount\nFROM main\.orders\nORDER BY\n  amount DESC\nLIMIT 3\n\nSELECT 9 AS tail$/,text);
// …and running that question later reuses the conversation's final SQL directly.
const n=sent.length;await caret(text.indexOf('매출'));await page.keyboard.press('ControlOrMeta+Enter');await idle();
assert.equal(sent.length,n+1);assert.equal(sent.at(-1).inputType,'sql');assert.match(await page.locator('#results').innerText(),/고객 150/);
assert.deepEqual(errors,[]);
console.log('Editor NL browser checks passed: immediate write-back, reuse without AI, edited block runs, fresh ask replaces, conversation write-back into its own tab before the next block, later reuse.');
}finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
