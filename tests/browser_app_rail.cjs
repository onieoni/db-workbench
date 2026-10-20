// Left menu: icon buttons switch 데이터 조회 / 스키마 분석 / 참조·노트 / 감사 기록, 설정 sits at the bottom; it stays when the explorer
// folds and becomes a top bar on narrow windows.
const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events'),assert=require('node:assert/strict'),path=require('node:path');
(async()=>{const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);let browser;child.stderr.on('data',b=>process.stderr.write(b));
try{const [data]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(([code])=>{throw new Error('Fixture exited before ready: '+code);})]);browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);
const rail=page.locator('#app-rail');
assert.deepEqual(await rail.locator('button').allInnerTexts(),['데이터 조회','스키마 분석','참조·노트','감사 기록','설정']);assert.equal(await page.locator('main .tabs').count(),0,'no top tabs');
const box=await rail.boundingBox();assert(box.x===0&&box.width<=64&&box.height===900,'fixed bar on the left: '+JSON.stringify(box));
await rail.getByRole('button',{name:'참조·노트'}).click();assert.equal(await page.locator('#tab-knowledge').isVisible(),true);assert.equal(await page.locator('#tab-query').isVisible(),false);
assert.equal(await rail.locator('[aria-current="page"]').innerText(),'참조·노트');
await rail.getByRole('button',{name:'감사 기록'}).click();assert.equal(await page.locator('#tab-history').isVisible(),true);
await rail.getByRole('button',{name:'데이터 조회'}).click();assert.equal(await page.locator('#tab-query').isVisible(),true);
// Explorer folded: the bar stays, nothing overlaps it.
await page.click('#explorer-collapse');assert.equal(await rail.isVisible(),true);
const side=await page.locator('.sidebar').boundingBox();assert(side.x>=box.width-1,'explorer starts right of the bar');
await rail.getByRole('button',{name:'설정'}).click();await page.locator('#settings-dialog').waitFor();await page.keyboard.press('Escape');
// Narrow window: a top bar, no sideways page scroll.
await page.setViewportSize({width:600,height:900});const top=await rail.boundingBox();assert(top.y===0&&top.width>=590&&top.height<70,JSON.stringify(top));
assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
assert.deepEqual(errors,[]);
console.log('App rail browser checks passed: icon menu switches screens with aria-current, settings at the bottom, stays when the explorer folds, top bar on narrow windows.');
}finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
