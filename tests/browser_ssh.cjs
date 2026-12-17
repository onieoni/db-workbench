// The fixture uses a synthetic SSH public key, a temporary known_hosts and SQLite.
const {chromium}=require('playwright'), {spawn}=require('node:child_process'), {once}=require('node:events');
const assert=require('node:assert/strict'), path=require('node:path'), C=require('./connections.cjs');

(async()=>{
  const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);
  child.stderr.pipe(process.stderr);
  let browser;
  try {
    const [port]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw new Error('Fixture exited');})]);
    browser=await chromium.launch({headless:true});
    const page=await browser.newPage(), errors=[], checks=[];
    let tests=0, schemas=0;
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{
      const url=new URL(r.url()).pathname;
      if(url==='/api/ssh/host-key') checks.push(r.postDataJSON());
      if(url==='/api/connections/test') tests++;
      if(url.endsWith('/schema')) schemas++;
    });
    await page.goto('http://127.0.0.1:'+Number(String(port).trim()));
    await require('./browser_start.cjs')(page);
    assert.equal(checks.length,0);
    const idle=()=>page.waitForFunction(()=>!state.busy&&!state.loadingConnection);
    const dialog=page.locator('#ssh-host-key-dialog'), form=page.locator('#connection-dialog');
    const approve=()=>dialog.getByRole('button',{name:'등록하고 연결'}).click();
    await page.click('#add-connection');
    for(const [name,value] of Object.entries({name:'SSH fixture',host:'db.example',database:'main',user:'tester',password:'draft-secret'}))
      await form.locator('[name="'+name+'"]').fill(value);
    await form.locator('summary',{hasText:'SSH 터널'}).click();
    await form.locator('[name="sshEnabled"]').check();
    for(const [name,value] of Object.entries({sshHost:'jump.example',sshPort:'2224',sshUser:'user',sshKeyFile:'/fixture/id'}))
      await form.locator('[name="'+name+'"]').fill(value);
    await page.click('#test-connection');
    await dialog.waitFor();
    assert.deepEqual(checks,[{host:'jump.example',port:2224}]);
    assert.match(await dialog.innerText(),/jump\.example:2224[\s\S]*ssh-ed25519[\s\S]*SHA256:\S{43}[\s\S]*known_hosts/);
    assert.notEqual(await page.evaluate(()=>document.activeElement.innerText),'등록하고 연결');
    await page.keyboard.press('Escape');
    await idle();
    assert.equal(await form.isVisible(),true);
    assert.match(await page.innerText('#form-test-status'),/취소/);
    assert.equal(tests,0);
    assert.equal(checks.length,1);

    await page.click('#test-connection');
    await approve();
    await idle();
    assert.deepEqual(Object.keys(checks[2]).sort(),['host','port','token']);
    assert.equal(tests,1);
    assert.match(await page.innerText('#form-test-status'),/연결 성공/);
    assert.equal((await C.ids(page)).length,2,'a test does not save a connection');
    await page.click('#test-connection');
    await idle();
    assert.equal(tests,2,'already trusted host opens without a prompt');
    assert.equal(checks.length,4);

    // A different port needs separate approval. A saved connection must prompt before auto-collecting its schema.
    await form.locator('[name="sshPort"]').fill('22');
    await form.locator('button[type="submit"]').click();
    await dialog.waitFor();
    assert.match(await dialog.innerText(),/jump\.example:22\b/);
    assert.equal(schemas,0);
    await dialog.getByRole('button',{name:'취소'}).click();
    await idle();
    assert.equal(schemas,0);
    const id=await C.idByName(page,'SSH fixture');
    await C.pick(page,id,{wait:false});
    await approve();
    await idle();
    assert.equal(await C.active(page),id);
    assert.equal(schemas,1);
    // After editing an active connection, declining trust must not leave the old target on screen.
    await C.settings(page);
    await form.locator('summary',{hasText:'SSH 터널'}).click();
    await form.locator('[name="sshHost"]').fill('another.example');
    await form.locator('button[type="submit"]').click();
    await dialog.waitFor();
    await page.keyboard.press('Escape');
    await idle();
    assert.equal(schemas,1);
    assert.equal(await page.evaluate(()=>state.detail.connection.ssh.host),'another.example');
    assert.match(await page.innerText('#notice'),/저장.*취소/);
    assert.deepEqual(errors,[]);
    console.log('SSH host key checks passed: cancel, explicit trust, reuse, port isolation and saved connection.');
  } finally {
    if(browser) await browser.close();
    child.kill();
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
