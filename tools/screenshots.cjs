// Design review captures: the main screens in light and dark at two window sizes, plus a contrast and text-size audit
// of everything visible. Synthetic local DB only (tests/workspace_fixture.py). Needs the built UI and Playwright.
//   node tools/screenshots.cjs [output folder, default build/screenshots]
// Writes <screen>-<theme>-<size>.png and audit.json (text below WCAG AA contrast, rendered font sizes).
const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events'),path=require('node:path'),fs=require('node:fs');
const root=path.resolve(__dirname,'..'),out=path.resolve(process.argv[2]||path.join(root,'build/screenshots'));
const SIZES=[[1440,900],[1280,800]],THEMES=['light','dark'];

// Each screen starts from a fresh page with the first DB selected, and leaves the state to capture.
const SCREENS={
  welcome:async page=>{},
  query:async page=>{await pick(page);await run(page,'SELECT * FROM main.orders');},
  'cell-edit':async page=>{await pick(page);await run(page,'SELECT * FROM main.orders');await page.locator('#results td[data-row="1"][data-column="customer"]').dblclick();},
  'write-preview':async page=>{await pick(page);await run(page,'UPDATE main.orders SET amount = 1111 WHERE id = 2');await page.locator('#preview-dialog').waitFor();},
  'connection-form':async page=>{await page.click('#add-connection');await page.locator('#connection-dialog').waitFor();},
  settings:async page=>{await page.click('#open-settings');await page.locator('#settings-dialog').waitFor();},
  analysis:async page=>{await pick(page);await page.click('[data-tab="analysis"]');},
  knowledge:async page=>{await pick(page);await page.click('[data-tab="knowledge"]');},
  history:async page=>{await pick(page);await run(page,'SELECT 1');await page.click('#rail-history');},
};

const idle=page=>page.waitForFunction(()=>!state.busy&&!state.loadingConnection);
async function pick(page){
  const id=await page.locator('#schema > .connection-branch').first().getAttribute('data-connection');
  const row=page.locator('#schema > .connection-branch[data-connection="'+id+'"] > summary');await row.hover();
  await row.locator('.connection-connect').click();await page.waitForFunction(id=>state.active===id&&!state.loadingConnection,id);
}
async function run(page,sql){await page.fill('#request-input',sql);await page.click('#run-request');await idle(page);}

// Text with its own characters: rendered size and contrast against the first opaque background behind it.
function audit(){
  const parse=c=>{const m=c.match(/[\d.]+/g);return m?m.map(Number):[0,0,0,0];};
  const lum=([r,g,b])=>[r,g,b].map(v=>{v/=255;return v<=.03928?v/12.92:((v+.055)/1.055)**2.4;}).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0);
  const blend=(fg,bg)=>{const a=fg[3]===undefined?1:fg[3];return [0,1,2].map(i=>fg[i]*a+bg[i]*(1-a));};
  const background=el=>{const layers=[];for(let e=el;e;e=e.parentElement){const c=parse(getComputedStyle(e).backgroundColor);if((c[3]??1)>0)layers.push(c);if((c[3]??1)>=1)break;}
    let bg=[255,255,255];for(const c of layers.reverse())bg=blend(c,bg);return bg;};
  const describe=el=>el.id?'#'+el.id:el.tagName.toLowerCase()+(el.className&&typeof el.className==='string'?'.'+el.className.trim().split(/\s+/).join('.'):'');
  const items=[];
  for(const el of document.querySelectorAll('body *')){
    if(![...el.childNodes].some(n=>n.nodeType===3&&n.textContent.trim()))continue;
    const box=el.getBoundingClientRect(),style=getComputedStyle(el);
    if(!box.width||!box.height||style.visibility==='hidden'||box.bottom<0||box.top>innerHeight||el.closest('[hidden],dialog:not([open])'))continue;
    const size=parseFloat(style.fontSize),bold=Number(style.fontWeight)>=700,bg=background(el),fg=blend(parse(style.color),bg);
    const ratio=(Math.max(lum(fg),lum(bg))+.05)/(Math.min(lum(fg),lum(bg))+.05),large=size>=24||(bold&&size>=18.66);
    items.push({el:describe(el)+(el.parentElement?' < '+describe(el.parentElement):''),size,ratio:Math.round(ratio*100)/100,low:ratio<(large?3:4.5),disabled:Boolean(el.closest(':disabled,[aria-disabled="true"]'))});
  }
  return items;
}

(async()=>{
  fs.mkdirSync(out,{recursive:true});
  const child=spawn(process.env.DBW_TEST_PYTHON||path.join(root,'.venv/bin/python'),[path.join(root,'tests/workspace_fixture.py')]);
  child.stderr.on('data',b=>process.stderr.write(b));let browser;
  try{
    const [data]=await once(child.stdout,'data'),url='http://127.0.0.1:'+Number(String(data).trim());browser=await chromium.launch({headless:true});
    const report={};
    for(const theme of THEMES)for(const [w,h] of SIZES)for(const [name,setup] of Object.entries(SCREENS)){
      const context=await browser.newContext({viewport:{width:w,height:h},colorScheme:theme}),page=await context.newPage();
      await page.goto(url);await page.waitForFunction(()=>document.documentElement.dataset.loaded==='true');
      await setup(page);await page.waitForTimeout(250);
      const file=name+'-'+theme+'-'+w+'x'+h+'.png';await page.screenshot({path:path.join(out,file)});
      if(w===SIZES[0][0]){const items=await page.evaluate(audit);report[name+'-'+theme]={
        texts:items.length,
        lowContrast:items.filter(i=>i.low&&!i.disabled).sort((a,b)=>a.ratio-b.ratio).slice(0,40),
        sizes:items.reduce((m,i)=>(m[i.size]=(m[i.size]||0)+1,m),{})};}
      await context.close();
    }
    const total=Object.values(report),low=total.reduce((s,r)=>s+r.lowContrast.length,0),small=total.reduce((s,r)=>s+Object.entries(r.sizes).filter(([k])=>Number(k)<12).reduce((t,[,n])=>t+n,0),0);
    fs.writeFileSync(path.join(out,'audit.json'),JSON.stringify(report,null,1));
    console.log('Captured '+fs.readdirSync(out).filter(f=>f.endsWith('.png')).length+' screenshots in '+out+' · below-AA texts (enabled, capped 40/screen): '+low+' · texts under 12px: '+small);
  }finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
