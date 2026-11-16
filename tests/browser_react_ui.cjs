// React UI (docs/superpowers/plans/2026-11-16-react-ui.md): the built page loads under the app's CSP, keeps every
// element id of the current page (the stylesheet and the browser tests rely on them), and the parts that work without
// a selected DB behave: left menu, 설정, explorer folding. Needs `npm run build --prefix frontend` first.
// To run any other browser test against the React UI: DB_WORKBENCH_UI=react node tests/<test>.cjs
const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
(async()=>{const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')],{env:{...process.env,DB_WORKBENCH_UI:'react'}});let browser;child.stderr.on('data',b=>process.stderr.write(b));
try{const [data]=await once(child.stdout,'data');browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[];
page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
const response=await page.goto('http://127.0.0.1:'+Number(String(data).trim()));
assert.match(response.headers()['content-security-policy'],/script-src 'self'; style-src 'self'/,'the React page keeps the strict CSP');
await page.waitForFunction(()=>document.documentElement.dataset.loaded==='true');
const legacy=[...fs.readFileSync(path.join(__dirname,'../dbworkbench/static/index.html'),'utf8').matchAll(/ id="([^"]+)"/g)].map(m=>m[1]);
const missing=await page.evaluate(ids=>ids.filter(id=>!document.getElementById(id)),legacy);
assert(legacy.length>200);assert.deepEqual(missing,[],'every id of the current page exists in the React page');
assert.equal(await page.evaluate(()=>getComputedStyle(document.getElementById('app-rail')).position),'fixed','the shared stylesheet applies');
// Started with DBs registered but none selected.
assert.equal(await page.evaluate(()=>state.connections.length>0&&state.active===null),true);
assert.equal(await page.locator('#welcome-pick').isVisible(),true);assert.equal(await page.locator('#welcome-first').isVisible(),false);assert.equal(await page.locator('#workspace').isHidden(),true);
// Left menu marks the current screen.
const rail=page.locator('#app-rail');assert.deepEqual(await rail.locator('button').allInnerTexts(),['데이터 조회','스키마 분석','참조·노트','감사 기록','설정']);
await rail.getByRole('button',{name:'참조·노트'}).click();assert.equal(await rail.locator('[aria-current="page"]').innerText(),'참조·노트');assert.equal(await rail.locator('.active').count(),1);
assert.equal(await page.locator('#tab-knowledge').getAttribute('hidden'),null);assert.notEqual(await page.locator('#tab-query').getAttribute('hidden'),null);
await rail.getByRole('button',{name:'데이터 조회'}).click();assert.equal(await page.locator('#tab-query').getAttribute('hidden'),null);
// 설정 opens as a modal, lists the models and closes with Escape and with its button.
await page.click('#open-settings');await page.locator('#settings-dialog').waitFor();assert((await page.locator('#default-provider option').count())>0);
await page.keyboard.press('Escape');await page.locator('#settings-dialog').waitFor({state:'hidden'});await page.waitForFunction(()=>state.settingsOpen===false);
await page.click('#open-settings');await page.click('#settings-dialog .primary');await page.locator('#settings-dialog').waitFor({state:'hidden'});
// Explorer folding: button and ⌘/Ctrl+B; the choice is saved and survives a reload. (With no DB selected the
// stylesheet keeps the folded explorer visible, so the focus move is covered by browser_panels.cjs with a DB.)
const saved=page.waitForRequest(r=>r.url().endsWith('/api/preferences')&&JSON.parse(r.postData()).explorerCollapsed===true);
await page.click('#explorer-collapse');await saved;assert.equal(await page.locator('.shell').getAttribute('class'),'shell explorer-collapsed');
assert.equal(await page.getAttribute('#explorer-expand','aria-expanded'),'false');
await page.keyboard.press('ControlOrMeta+b');assert.equal(await page.locator('.shell').getAttribute('class'),'shell');
await page.keyboard.press('ControlOrMeta+b');await page.reload();await page.waitForFunction(()=>document.documentElement.dataset.loaded==='true');
assert.equal(await page.locator('.shell').getAttribute('class'),'shell explorer-collapsed');
// Explorer width by keyboard, saved as a preference.
await page.keyboard.press('ControlOrMeta+b');const before=Number(await page.getAttribute('#sidebar-resize','aria-valuenow'));
await page.focus('#sidebar-resize');await page.keyboard.press('ArrowRight');assert.equal(Number(await page.getAttribute('#sidebar-resize','aria-valuenow')),before+16);
assert.equal(await page.evaluate(()=>state.preferences.sidebarWidth),before+16);
assert.deepEqual(errors,[]);console.log('React UI browser checks passed: CSP, all ids kept, stylesheet applied, left menu, 설정, explorer folding and width.');
}finally{if(browser)await browser.close();child.kill();}})().catch(e=>{console.error(e);process.exitCode=1;});
