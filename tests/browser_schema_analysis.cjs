// 스키마 분석 screen: run history, Markdown document view, relationship diagram, Markdown export and a free schema
// conversation that never executes SQL.
const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
(async()=>{const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);let browser;child.stderr.on('data',b=>process.stderr.write(b));
try{const [data]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(([code])=>{throw new Error('Fixture exited before ready: '+code);})]);browser=await chromium.launch({headless:true});
const page=await browser.newPage({viewport:{width:1440,height:960},acceptDownloads:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);
const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
const queries=[];page.on('request',r=>{if(/\/(query|knowledge-lookup)$/.test(r.url()))queries.push(r.url());});
await page.locator('#app-rail').getByRole('button',{name:'스키마 분석'}).click();assert.equal(await page.locator('#tab-analysis').isVisible(),true);
assert.match(await page.locator('#analysis-runs').innerText(),/아직 분석한 기록이 없습니다/);
await page.click('#start-analysis');await page.waitForFunction(()=>document.querySelector('#analysis-progress').textContent==='분석 문서를 생성했습니다.');
await page.waitForFunction(()=>document.querySelectorAll('#analysis-runs .analysis-run-item').length===1);assert.match(await page.locator('#analysis-runs').innerText(),/완료 · main/);
// Document: rendered Markdown (headings, not raw '#').
await page.locator('#analysis-documents button').filter({hasText:'main.orders'}).click();await idle();
assert.equal(await page.locator('#analysis-doc-empty').isVisible(),false);assert(await page.locator('#analysis-document-body h3, #analysis-document-body h4').count()>0,'Markdown headings rendered');
assert.equal((await page.locator('#analysis-document-body').innerText()).includes('## '),false);
// Diagram view.
await page.getByRole('tab',{name:'관계 다이어그램'}).click();assert.equal(await page.locator('#analysis-doc-view').isVisible(),false);
await page.locator('#analysis-er .er-table').first().waitFor();assert(await page.locator('#analysis-er .er-table[data-key="main.orders"]').count()===1);
await page.getByRole('tab',{name:'정리 문서'}).click();assert.equal(await page.locator('#analysis-document-body').isVisible(),true);
// Export: analysis documents joined into one Markdown file.
const [download]=await Promise.all([page.waitForEvent('download'),page.click('#export-schema-doc')]);assert.match(download.suggestedFilename(),/-schema\.md$/);
assert.match(fs.readFileSync(await download.path(),'utf8'),/main\.orders/);
// Free schema conversation: a new thread on this screen, no SQL executed.
await page.fill('#schema-question','orders.status 코드 값의 의미는?');await page.click('#schema-question-send');
const thread=page.locator('#schema-thread .knowledge-thread');await thread.waitFor();await page.waitForFunction(()=>/orders\.status 코드 값/.test(document.querySelector('#schema-thread').innerText)&&!/기다리는 중/.test(document.querySelector('#schema-thread').innerText));
assert.equal(await page.inputValue('#schema-question'),'');assert.match(await page.locator('#schema-threads .schema-thread-item.active').innerText(),/orders\.status 코드 값의 의미는\?/);
assert.deepEqual(queries,[]);assert.equal(await page.locator('#tab-analysis').isVisible(),true);
await page.evaluate(()=>{document.querySelector('#tab-analysis').scrollTop=0;});await page.screenshot({path:'/private/tmp/dbw-schema-analysis.png',fullPage:true,animations:'disabled'});
// Narrow window: columns stack without sideways scroll.
await page.setViewportSize({width:800,height:900});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
assert.deepEqual(errors,[]);console.log('Schema analysis screen browser checks passed: run history, Markdown document, diagram view, export, schema conversation without SQL, narrow layout.');
}finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
