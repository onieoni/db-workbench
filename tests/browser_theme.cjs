// Themes: 설정 offers 시스템 설정 따름 / 라이트 / 다크; the choice applies at once, survives reloads (applied before the
// app loads, from local storage, and kept in the app preferences), and 시스템 follows the OS appearance.
const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events'),assert=require('node:assert/strict'),path=require('node:path');
(async()=>{const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);let browser;child.stderr.on('data',b=>process.stderr.write(b));
try{const [data]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(([code])=>{throw new Error('Fixture exited before ready: '+code);})]);browser=await chromium.launch({headless:true});
const context=await browser.newContext({viewport:{width:1440,height:900},colorScheme:'dark'}),page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
const url='http://127.0.0.1:'+Number(String(data).trim()),theme=()=>page.evaluate(()=>document.documentElement.dataset.theme),bg=()=>page.evaluate(()=>getComputedStyle(document.body).backgroundColor);
await page.goto(url);await page.waitForFunction(()=>document.documentElement.dataset.loaded==='true');
assert.equal(await theme(),'dark','default 시스템 설정 따름 with a dark OS');const darkBg=await bg();
await page.emulateMedia({colorScheme:'light'});await page.waitForFunction(()=>document.documentElement.dataset.theme==='light');
await page.emulateMedia({colorScheme:'dark'});
// 설정 → 라이트: applies at once; text stays readable (dark text on a light page).
await page.click('#open-settings');await page.locator('#settings-dialog').waitFor();assert.equal(await page.isChecked('[name="theme"][value="system"]'),true);
const saved=page.waitForRequest(r=>r.url().endsWith('/api/preferences')&&JSON.parse(r.postData()).theme==='light');
await page.check('[name="theme"][value="light"]');await saved;assert.equal(await theme(),'light');assert.notEqual(await bg(),darkBg);
const contrast=await page.evaluate(()=>{const lum=c=>{const [r,g,b]=c.match(/\d+/g).map(Number).map(v=>{v/=255;return v<=.03928?v/12.92:((v+.055)/1.055)**2.4;});return .2126*r+.7152*g+.0722*b;};
  const a=lum(getComputedStyle(document.body).color),b=lum(getComputedStyle(document.body).backgroundColor);return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);});
assert(contrast>7,'body text contrast in light theme: '+contrast.toFixed(1));
await page.keyboard.press('Escape');
// Reload: the light theme is already set while the page loads (no dark flash), and the OS being dark does not matter.
await page.reload({waitUntil:'commit'});await page.waitForFunction(()=>document.documentElement.dataset.theme!==undefined);assert.equal(await theme(),'light');
await page.waitForFunction(()=>document.documentElement.dataset.loaded==='true');assert.equal(await theme(),'light');
// The app preference wins over a stale local copy (e.g. another window chose differently).
await page.evaluate(()=>localStorage.setItem('dbw-theme','dark'));await page.reload();await page.waitForFunction(()=>document.documentElement.dataset.loaded==='true');assert.equal(await theme(),'light');
// 다크 explicitly, then back to 시스템.
await page.click('#open-settings');await page.check('[name="theme"][value="dark"]');assert.equal(await theme(),'dark');
await page.emulateMedia({colorScheme:'light'});await page.waitForTimeout(150);assert.equal(await theme(),'dark','an explicit choice ignores the OS');
await page.check('[name="theme"][value="system"]');assert.equal(await theme(),'light');
assert.deepEqual(errors,[]);
console.log('Theme browser checks passed: system default and live OS changes, light/dark from 설정, readable contrast, applied before load, preference wins on reload.');
}finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
