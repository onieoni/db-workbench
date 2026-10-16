const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events');
const C=require('./connections.cjs');
const assert=require('node:assert/strict'),path=require('node:path');
(async()=>{
 const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);let browser;child.stderr.on('data',b=>process.stderr.write(b));
 try{
 const [data]=await once(child.stdout,'data');browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
 await page.click('[data-tab="knowledge"]');await page.click('#import-document');
 await page.getByLabel('Markdown 파일').setInputFiles({name:'주문.md',mimeType:'text/markdown',buffer:Buffer.from('# 주문\norders.amount 금액은 원 단위입니다.')});await page.waitForFunction(()=>document.querySelector('[aria-label="문서 제목"]').value==='주문');
 await page.getByLabel('관련 테이블').selectOption({label:'main.orders'});
 await page.getByRole('button',{name:'기존 지식과 대조',exact:true}).click();await page.getByRole('heading',{name:'검토할 문서'}).waitFor();
 const save=page.getByRole('button',{name:'확인한 문서 사용'});assert.equal(await save.isDisabled(),true);
 await page.getByLabel('기존 지식과 대조했고 내용을 확인했습니다.').check();assert.equal(await save.isEnabled(),true);
 await page.getByLabel('문서 내용',{exact:true}).fill('# 주문\norders.amount 금액은 원 단위입니다. 취소 주문 제외.');assert.equal(await save.isDisabled(),true);
 await page.getByRole('button',{name:'기존 지식과 대조',exact:true}).click();await page.getByRole('heading',{name:'검토할 문서'}).waitFor();await page.getByLabel('기존 지식과 대조했고 내용을 확인했습니다.').check();await save.click();await page.waitForFunction(()=>!document.querySelector('dialog[aria-label="스키마 문서 검토"]').open);
 assert.match(await page.locator('#documents-list').innerText(),/주문.*사용 중/s);
 await page.reload();await require('./browser_start.cjs')(page);await idle();await page.click('[data-tab="knowledge"]');await page.getByRole('button',{name:'내용 보기 / Markdown 저장'}).click();assert.match(await page.locator('dialog[open] pre').innerText(),/취소 주문 제외/);
 const download=page.waitForEvent('download');await page.getByRole('button',{name:'Markdown 저장',exact:true}).click();assert.equal((await download).suggestedFilename(),'schema-knowledge.md');await page.locator('dialog[open]').getByRole('button',{name:'닫기'}).click();
 await page.screenshot({path:'/private/tmp/dbw-documents.png',fullPage:true});
 await page.getByRole('button',{name:'사용 중지',exact:true}).click();await page.waitForFunction(()=>!document.querySelector('#documents-list button:last-child').textContent.includes('사용 중지'));
 await C.pick(page,{index:2});await idle();assert.equal(await page.locator('#documents-list article').count(),0);assert.deepEqual(errors,[]);console.log('Document import/review/approval/download/disable/scope browser checks passed');
 }finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
