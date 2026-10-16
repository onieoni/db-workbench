// Shared browser-test start: the app must open with no DB selected, then the test picks the first registered DB.
const assert=require('node:assert/strict');
module.exports=async page=>{
  await page.waitForFunction(()=>document.documentElement.dataset.loaded==='true');
  assert.equal(await page.inputValue('#connection-select'),'','no DB may be auto-selected at startup');
  assert.equal(await page.locator('#workspace').isHidden(),true,'workspace stays closed until a DB is selected');
  if(await page.locator('#connection-select optgroup option').count()===0)return;
  assert.equal(await page.locator('#welcome-pick').isVisible(),true);
  await page.selectOption('#connection-select',{index:1});
  await page.waitForFunction(()=>document.querySelector('#workspace').hidden===false&&document.querySelector('#workspace').getAttribute('aria-busy')==='false');
  // The side panel starts closed for users; most tests drive history/conversation, so open it as before
  // (browser_panels.cjs covers the closed default and the rails).
  if(await page.locator('#rail-history').isVisible()&&await page.locator('#rail-history').getAttribute('aria-pressed')!=='true'&&await page.locator('#rail-conversation').getAttribute('aria-pressed')!=='true')await page.click('#rail-history');
};
