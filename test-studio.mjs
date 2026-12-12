import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm,readFile,readdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {run,planRestore,exportBackup} from './studio.mjs';
import {connect,vendorFor} from './chrome.mjs';
assert.equal(vendorFor('D4:9C:53:01:02:03'),'Netcraze');
assert.equal(vendorFor('00:0C:42:AB:CD:EF'),'MikroTik');
assert.equal(vendorFor('02:0C:42:AB:CD:EF'),'');
import {authMode,validate,play,pageAction} from './scenario.mjs';
import {version} from './cloud.mjs';

const step={action:'click',page:47,kind:'button:submit',selector:'#save',label:'OK',delay:0,timeout:150};
const data={version:1,name:'Demo',steps:[step]};
const backup=await exportBackup([data],null);
assert.deepEqual(planRestore(backup,[]).additions,[data]);
assert.equal(planRestore(backup,[data]).duplicates,1);
const alt={...data,steps:[{...step,delay:200}]};
const conflict=planRestore(backup,[alt]);
assert.equal(conflict.copies,1);
assert.equal(planRestore(backup,[alt,...conflict.additions]).duplicates,1);
assert.equal(planRestore(JSON.stringify(data),[]).additions.length,1);
assert.throws(()=>planRestore('{',[]));
assert.throws(()=>planRestore(JSON.stringify({...JSON.parse(backup),scenarios:[data,{}]}),[]));
assert.throws(()=>validate({...data,steps:[{...step,action:'script'}]}));
assert.throws(()=>validate({...data,steps:[{...step,delay:-1}]}));
const controller=new AbortController();
const absent={call:async()=>({result:{value:false}})};
await assert.rejects(play(absent,'',data,{},controller.signal,()=>{}),/не готов/);
controller.abort();
await assert.rejects(play(absent,'',data,{},controller.signal,()=>{}),{name:'AbortError'});

const folder=await mkdtemp(join(tmpdir(),'rm-test-'));
let visits=0;
const server=createServer((req,res)=>{
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.end(req.url==='/finish'?'<b id="done">Готово</b>':`
        <input id="pwd" type="password"><input id="repeatPwd" type="password">
        <input id="wifiPwd" type="password"><input id="switcher" type="checkbox">
        <select id="mode"><option>A</option><option>B</option></select>
        <button id="save" disabled>Далее</button>
        <script>
        const replay=${req.url==='/' && ++visits>1};
        if(localStorage.getItem('once')) throw Error('Reused browser context');
        if(replay) switcher.checked=true;
        if(${visits===2}) pwd.disabled=true;
        switcher.onchange=()=>{if(replay) document.title="changed"};
        setTimeout(()=>save.disabled=false,450);
        save.onclick=()=>{
            if(pwd.value===(replay?(${visits===3}?'wifi-test':'new-secret'):'test-secret') && repeatPwd.value===pwd.value &&
                wifiPwd.value==='wifi-test' && switcher.checked &&
                mode.selectedIndex===1 && document.title!=='changed') {
                localStorage.setItem('once','yes');
                location.href='/finish';
            }
        }
        </script>`);
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const fixture='http://127.0.0.1:'+server.address().port;
async function wait(fn) {
    for(let i=0;i<80;i++) {
        const result=await fn();
        if(result) return result;
        await sleep(100);
    }
    throw Error('Test timed out: '+fn);
}
async function evaluate(client,expression) {
    const result=await client.call('Runtime.evaluate',{expression,returnByValue:true});
    if(result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || expression);
    return result.result.value;
}
async function testRecovery(page) {
    const button={...step,selector:'#next',kind:'button:button',label:'Далее',timeout:4500};
    const done={...step,action:'wait',selector:'#result',kind:'b:',label:'Готово',timeout:4000};
    const runSteps=(steps,report=()=>{},recover)=>play(page,fixture,{steps},{FIELD:'test'},
        new AbortController().signal,report,()=>{},recover);
    await evaluate(page,`
        document.body.innerHTML='<input id="unstable"><button id="next" type="button">Далее</button>';
        window.fills=0; window.clicks=0;
        unstable.oninput=()=>{if(++fills===1) setTimeout(()=>unstable.value='',40)};
        document.querySelector('#next').onclick=()=>{
            if(++clicks===2) document.body.innerHTML='<b id="result">Готово</b>';
        };`);
    const events=[];
    await runSteps([{...step,action:'fill',selector:'#unstable',label:'',kind:'input:text',field:'FIELD',timeout:1500},
        button,done],(i,ms,d)=>events.push(d?.reason));
    assert(events.includes('refill') && events.includes('repeat'));
    assert.deepEqual(await evaluate(page,'[fills,clicks]'),[2,2]);
    await evaluate(page,`
        document.body.innerHTML='<button type="button" id="next">Сохранить</button>';
        window.clicks=0;
        document.querySelector('#next').onclick=()=>{clicks++};`);
    let paused=0;
    await runSteps([{...button,label:'Сохранить'},{...done,timeout:2800}],()=>{},async message=>{
        assert.match(message,/Шаг 2/);
        if(++paused>1) throw Error('Repeated recovery');
        await evaluate(page,`document.body.innerHTML='<b id="result">Готово</b>'`);
    });
    assert.equal(paused,1);
    assert.equal(await evaluate(page,'clicks'),1);
    await evaluate(page,`
        document.body.innerHTML='<h1>Первый</h1><button type="button" id="next">Далее</button>';
        window.clicks=0;window.early=false;
        document.querySelector('#next').onclick=()=>{
            if(++clicks===1) setTimeout(()=>document.querySelector('h1').textContent='Второй',550);
            else {
                early=document.querySelector('h1').textContent!=='Второй';
                document.body.innerHTML='<b id="result">Готово</b>';
            }
        };`);
    await runSteps([button,button,done]);
    assert.deepEqual(await evaluate(page,'[clicks,early]'),[2,false]);
    console.log('Повтор «Далее», сброс ввода, однократное сохранение, продолжение и два экрана с одинаковой кнопкой — OK');
}
async function testMenus(page) {
    const oldLink={...step,page:1047199809,kind:'a:',selector:'body:nth-child(2)>nav:nth-child(1)>a:nth-child(3)',label:'Общие настройки'};
    const path=process.env.ROUTER_TEST_BACKUP;
    const samples=path?JSON.parse(await readFile(path,'utf8')).scenarios.map(validate):[
        {steps:[{...step,action:'fill',field:'ADMIN_PASSWORD',selector:'#pwd',kind:'input:text',label:'',page:oldLink.page},null,null,
            oldLink,{...oldLink,label:'Wi-Fi'}]}];
    await evaluate(page,`history.replaceState({},'', '/cgi-bin/luci/');
        document.body.innerHTML='<input id="pwd" type="password"><input id="luci_password2" type="password"><nav><a>Система</a><a>Общие настройки</a><a>Диагностика</a><a>Wi‑Fi</a></nav>';
        window.pressed=[];
        document.addEventListener('click',event=>pressed.push(event.target.innerText));`);
    const invoke=(s,probe=false)=>evaluate(page,'('+pageAction+')(...'+JSON.stringify([fixture,s,'demo',{probe}])+')');
    for(const {steps} of samples) {
        assert.equal((await invoke(steps[0],true)).reason,'ready');
        const menu=steps[3];
        const wifi={...steps[4],page:menu.page};
        assert.equal((await invoke(menu)).byLabel,true);
        assert.equal((await invoke(wifi)).byLabel,true);
        assert.deepEqual(await evaluate(page,'pressed.splice(0)'),['Общие настройки','Wi‑Fi']);
        await evaluate(page,"document.querySelector('nav').insertAdjacentHTML('beforeend','<a>Общие настройки</a>')");
        assert.equal((await invoke(menu)).reason,'ambiguous');
        assert.equal((await invoke({...menu,page:0})).reason,'page');
        assert.equal(await evaluate(page,'pressed.length'),0);
        await evaluate(page,"document.querySelector('nav').lastElementChild.remove()");
    }
    console.log('Проверка меню LuCI, смены типа пароля и неоднозначных ссылок — OK',samples.length);
    const authSteps=(mode,label)=>{
        const sample=samples.find(s=>authMode(s)===mode);
        return sample?sample.steps.slice(0,2):[
            {...step,action:'fill',field:'ADMIN_PASSWORD',selector:'#luci_password2',kind:'input:password',label:'',page:oldLink.page},
            {...step,selector:'#missing',label,page:oldLink.page}];
    };
    const create=authSteps('create','Подтвердить');
    const login=authSteps('login','Войти');
    const attempt=steps=>play(page,fixture,{steps:steps.map(s=>({...s,timeout:2000}))},
        {ADMIN_PASSWORD:'demoPass'},new AbortController().signal,()=>{});
    for(const [label,correct,wrong,mode] of [['Подтвердить',create,login,'create'],['Войти',login,create,'login']]) {
        await evaluate(page,`window.pressed=[]; document.body.innerHTML='<form><input id="luci_password2" type="password"><button id="changed" type="button" disabled>${label}</button></form><button>${label}</button>';
            luci_password2.oninput=()=>setTimeout(()=>changed.disabled=false,180);
            window.clicked=''; changed.onclick=()=>window.clicked='correct';`);
        await assert.rejects(attempt(wrong),e=>e.requiredMode===mode);
        assert.equal(await evaluate(page,"luci_password2.value"),'');
        await attempt(correct);
        assert.equal(await evaluate(page,"window.clicked"),'correct');
        assert.deepEqual(await evaluate(page,"pressed"),[label]);
    }
    console.log('Cudy: проверка формы до ввода, смена ID, ожидание активации и единственное нажатие — OK');
}
async function test(ui,targets) {
    const exec=expr=>evaluate(ui,expr);
    const size=(width,height)=>ui.call('Emulation.setDeviceMetricsOverride',{width,height,mobile:false,deviceScaleFactor:1});
    async function layout(button,name) {
        for(const [width,height] of [[1366,680],[1010,685],[1184,630]]) {
            await size(width,height);
            if(process.env.ROUTER_SHOTS && width===1010) {
                const shot=await ui.call('Page.captureScreenshot',{format:'png'});
                await writeFile(join(process.env.ROUTER_SHOTS,name+'.png'),Buffer.from(shot.data,'base64'));
            }
            assert(await exec("document.documentElement.scrollWidth<=innerWidth && $('"+button+"').getBoundingClientRect().bottom<=innerHeight"),name+' '+width);
        }
    }
    let page;
    try {
        await wait(()=>exec("!!window.exchange && !$('refresh').disabled"));
        assert.equal(await exec("$('appVersion').textContent"),'v'+version);
        await exec("$('editPreset').click(); $('personal').value='test-secret'; $('presetForm').requestSubmit()");
        await wait(()=>exec("presets.length===4"));
        assert(!(await readFile(join(folder,'password-preset.bin'),'utf8')).includes('test-secret'));
        assert.deepEqual(await exec('presets'),['admin','admin1','admin1234','test-secret']);
        assert.equal(await exec("$('ip').value"),'192.168.1.1');
        await exec("$('refresh').click()");
        await wait(()=>exec("!$('refresh').disabled"));
        assert.equal(await exec("$('ip').value"),'192.168.10.1');
        assert(await exec("$('adapters').textContent.includes('2500 Мбит/с') && $('adapters').textContent.includes('LAN-кабель не подключён') && !!document.querySelector('.brand svg')"));
        await exec("$('new').click(); $('name').value='Demo'; $('record').click()");
        const tab=await wait(async()=> (await targets()).find(t=>t.url===fixture+'/'));
        page=await connect(tab.webSocketDebuggerUrl);
        const click=async(selector,modifiers=0)=>{
            const point=await evaluate(page,`(()=>{const r=document.querySelector('${selector}').getBoundingClientRect();return {x:r.x+5,y:r.y+5}})()`);
            for(const type of ['mousePressed','mouseReleased'])
                await page.call('Input.dispatchMouseEvent',{...point,type,button:'left',clickCount:1,modifiers});
        };
        await click('#pwd');
        const presetPoint=await evaluate(page,"(()=>{const r=document.documentElement.lastElementChild.getBoundingClientRect();return {x:r.right-30,y:r.bottom-24}})()");
        for(const type of ['mousePressed','mouseReleased'])
            await page.call('Input.dispatchMouseEvent',{...presetPoint,type,button:'left',clickCount:1});
        assert.equal(await evaluate(page,'pwd.value'),'test-secret');
        await wait(()=>exec("steps.length===1 && steps[0].action==='fill'"));
        await click('#repeatPwd');
        await page.call('Input.insertText',{text:'test-secret'});
        await click('#wifiPwd');
        await page.call('Input.insertText',{text:'wifi-test'});
        await click('#switcher');
        await evaluate(page,'mode.focus()');
        for(const type of ['keyDown','keyUp'])
            await page.call('Input.dispatchKeyEvent',{type,key:'ArrowDown',code:'ArrowDown',windowsVirtualKeyCode:40});
        await wait(()=>evaluate(page,'!save.disabled'));
        await click('#save');
        await wait(()=>evaluate(page,'!!document.getElementById("done")'));
        await click('#done',1);
        await wait(()=>exec('steps.length===7'));
        await exec("$('stop').click()");
        await wait(()=>exec("mode==='edit'"));
        assert.deepEqual(await exec('steps.slice(0,3).map(s=>s.field)'),['ADMIN_PASSWORD','ADMIN_PASSWORD','WIFI_PASSWORD']);
        await exec("const role=document.querySelector('#steps select');role.value='WIFI_PASSWORD';role.onchange()");
        assert.equal(await exec('steps[0].field'),'WIFI_PASSWORD');
        await exec("role.value='ADMIN_PASSWORD';role.onchange()");
        await exec("steps[0].delay=50; steps[0].timeout=800; $('pause').click(); steps.unshift(steps.pop()); $('save').click()");
        await wait(()=>exec("mode==='home'"));
        const raw=await readFile(join(folder,(await readdir(folder))[0]),'utf8');
        assert(!raw.includes('test-secret')&&!raw.includes('wifi-test'));
        assert.deepEqual(JSON.parse(raw).steps.map(s=>s.action),['manual','fill','fill','fill','toggle','select','click','wait']);
        assert.equal(await exec("document.querySelectorAll('#params input').length"),2);
        await exec("receive({type:'available',offline:true})");
        await layout('play','home');
        assert(await exec("[...document.querySelectorAll('#params input,#manualPwd,#secret')].every(i=>i.type==='text')"));
        await exec("document.querySelector('#params .presets button').click()");
        assert.equal(await exec("$('params').querySelector('input').value"),'admin');
        await exec("$('same').click()");
        assert(await exec("$('params').firstChild.hidden"));
        await exec("$('same').click(); $('params').querySelector('input').value='new-secret'; $('params').querySelectorAll('input')[1].value='wifi-test'; $('remember').click(); $('play').click()");
        await wait(()=>exec("!$('resume').hidden"));
        await exec("$('resume').click()");
        await wait(()=>exec("!$('resume').hidden && $('resume').textContent==='Проверить снова'"));
        assert(await exec("$('status').textContent.includes('не активен') && $('progress').value===1"));
        await layout('resume','paused');
        await exec("$('exportFile').click()");
        await wait(()=>exec("!!backupText"));
        assert(await exec("JSON.parse(backupText).events.some(line=>line.endsWith('timeout'))"));
        await exec("$('closeBackup').click()");
        const stalled=(await targets()).find(t=>t.url===fixture+'/');
        const blocked=await connect(stalled.webSocketDebuggerUrl);
        assert(await evaluate(blocked,"document.getElementById('router-master-progress').textContent.includes('Шаг 2')"));
        await evaluate(blocked,'pwd.disabled=false');
        blocked.close();
        await exec("$('resume').click()");
        await wait(()=>exec("$('status').textContent.includes('проверка пройдена')"));
        assert.equal(await exec("$('timing').children.length"),8);
        await exec("home()");
        await wait(()=>exec("$('remember').checked && $('params').querySelector('input').value==='new-secret'"));
        assert(!(await readFile(join(folder,'local-settings.bin'),'utf8')).includes('new-secret'));
        await exec("$('same').click(); $('play').click()");
        await wait(()=>exec("!$('resume').hidden"));
        await exec("$('resume').click()");
        await wait(()=>exec("$('status').textContent.includes('проверка пройдена')"));
        await ui.call('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:join(folder,'downloads')});
        await exec("window.showSaveFilePicker=undefined; $('exportFile').click()");
        await wait(()=>exec("!!backupText"));
        await exec("$('saveBackup').click()");
        const output=await wait(async()=> (await readdir(join(folder,'downloads')).catch(()=>[])).find(f=>f.endsWith('.json')));
        const saved=await readFile(join(folder,'downloads',output),'utf8');
        assert.equal(JSON.parse(saved).lastRunScenario,'Demo');
        assert(!/test-secret|new-secret|wifi-test|sync.config|local-settings/.test(saved));
        assert.deepEqual(JSON.parse(saved).scenarios,[JSON.parse(raw)]);
        assert(JSON.parse(saved).events.at(-1).endsWith('finished'));
        await exec("$('remove').click(); $('keep').click()");
        assert.equal((await readdir(folder)).filter(f=>f.endsWith('.json')).length,1);
        await exec("$('remove').click(); $('confirmDelete').click()");
        await wait(()=>exec("items.length===0 && $('remove').hidden"));
        assert.equal((await readdir(folder)).filter(f=>f.endsWith('.json')).length,0);
        const {root}=await ui.call('DOM.getDocument');
        const {nodeId}=await ui.call('DOM.querySelector',{nodeId:root.nodeId,selector:'#sourceFile'});
        await ui.call('DOM.setFileInputFiles',{nodeId,files:[join(folder,'downloads',output)]});
        await wait(()=>exec("$('restoreDialog').open"));
        assert.equal(await exec("items.length"),0);
        await exec("$('confirmRestore').click()");
        await wait(()=>exec("items.length===1 && !busy"));
        assert.equal(await exec("selected().name"),'Demo');
        assert.equal(await exec("selected().steps.length"),8);
        assert.equal(await exec("$('params').querySelector('input').value"),'');
        console.log('JSON: выгрузка на паузе, скачивание, восстановление без паролей — OK');
        await exec("$('manualOpen').click()");
        await wait(()=>exec("!$('manualPanel').hidden"));
        await exec("$('manualPresets').children[2].click()");
        assert.equal(await exec("$('manualPwd').value"),'admin1234');
        const manualTab=await wait(async()=> (await targets()).find(t=>t.url===fixture+'/'));
        page=await connect(manualTab.webSocketDebuggerUrl);
        await evaluate(page,'repeatPwd.hidden=true;wifiPwd.hidden=true');
        await exec("$('manualPwd').value='manual-test';$('rememberManual').click();$('fillManual').click()");
        await wait(()=>exec("!$('forgetManual').hidden"));
        assert(await evaluate(page,"pwd.value==='manual-test'"));
        await evaluate(page,"pwd.value=''");
        await exec("$('fillManual').click()");
        await wait(()=>evaluate(page,"pwd.value==='manual-test'"));
        await exec("$('forgetManual').click()");
        await wait(()=>exec("$('manualPanel').hidden"));
        await testRecovery(page);
        await testMenus(page);
        console.log('Адаптеры, MAC, ручной вход, DPAPI и восстановление параметров — OK');
        console.log('Chrome: смена шлюза, запись, раздельные и общие пароли, подтверждение и отмена удаления — OK');
    } catch(e) {
        console.error(await exec("[$('status').textContent,mode,steps.map(s=>s.action)]").catch(()=>null));
        throw e;
    } finally {
        page?.close();
        await exec("send('setup')").catch(()=>{});
    }
}
try {
    let result;
    const routes=[{ip:'192.168.1.1',name:'Wi-Fi',wired:false}];
    let scans=0;
    const gateways=()=>++scans===1?routes:[...routes,{ip:'192.168.10.1',name:'Ethernet',wired:true,
        speed:2500,hostIp:'192.168.10.10',mac:'50:FF:20:01:02:03',vendor:'Keenetic',status:'Up'},
        {name:'LAN',wired:true,status:'Disconnected',ip:''}];
    await run({fixture,folder,gateways,ready:(ui,targets)=>{result=test(ui,targets).catch(e=>e);}});
    process.exitCode=0;
    const failure=await result;
    if(failure) throw failure;
    assert(result);
} finally {
    server.close();
    await rm(folder,{recursive:true,force:true});
}
