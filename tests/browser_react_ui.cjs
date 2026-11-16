// React UI (docs/superpowers/plans/2026-11-16-react-ui.md): the built page must load under the app's CSP with no
// script or console errors and reach the local API. Needs `npm run build --prefix frontend` first.
// To run any other browser test against the React UI: DB_WORKBENCH_UI=react node tests/<test>.cjs
const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events'),assert=require('node:assert/strict'),path=require('node:path');
(async()=>{const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')],{env:{...process.env,DB_WORKBENCH_UI:'react'}});let browser;child.stderr.on('data',b=>process.stderr.write(b));
try{const [data]=await once(child.stdout,'data');browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];
page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
const response=await page.goto('http://127.0.0.1:'+Number(String(data).trim()));
assert.match(response.headers()['content-security-policy'],/script-src 'self'; style-src 'self'/,'the React page keeps the strict CSP');
await page.waitForFunction(()=>document.documentElement.dataset.loaded==='true');
assert.match(await page.locator('#react-root-status').innerText(),/연결 \d+개/,'the page rendered and read /api/state');
assert.deepEqual(errors,[]);console.log('React UI browser checks passed: built page loads under the CSP and reads the API');
}finally{if(browser)await browser.close();child.kill();}})().catch(e=>{console.error(e);process.exitCode=1;});
