import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { existsSync, appendFileSync, writeFileSync } from 'node:fs';
import { synchronize, markDeletion, update, version, repository, protect } from './cloud.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
import { connect, findChrome, until, validGateway, vendorFor } from './chrome.mjs';
import { pageAction, play, validate } from './scenario.mjs';

const dashboard = new URL('./studio.html',import.meta.url).href;
const library = new Map();

export function networkReader() {
    const script = `
        $ErrorActionPreference='Stop'
        [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
        while ($null -ne [Console]::ReadLine()) {
        $adapters = Get-NetAdapter -Physical
        $ips = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue
        $routes = Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue
        $neighbors = Get-NetNeighbor -AddressFamily IPv4 -ErrorAction SilentlyContinue
        $list = @(foreach ($c in $adapters) {
            $idx = $c.ifIndex
            $up = $c.Status -eq 'Up'
            $wired = [int]$c.InterfaceType -eq 6 -and [int]$c.NdisPhysicalMedium -notin @(1,9)
            $addr = $ips | Where-Object { $_.InterfaceIndex -eq $idx -and $_.AddressState -eq 'Preferred' } |
                Sort-Object { $_.IPAddress -like '169.254.*' } | Select-Object -First 1
            $hops = @($routes | Where-Object { $up -and $_.InterfaceIndex -eq $idx } | Select-Object -ExpandProperty NextHop -Unique)
            if (!$hops.Count) { $hops = @('') }
            foreach ($hop in $hops) {
                $neighbor = $neighbors | Where-Object { $hop -and $_.InterfaceIndex -eq $idx -and $_.IPAddress -eq $hop -and
                    $_.State -notin @('Unreachable','Incomplete') } | Select-Object -First 1
                [pscustomobject]@{ip=$hop; name=$c.Name; wired=$wired; index=$idx; status=[string]$c.Status
                    hostIp=$(if($up){[string]$addr.IPAddress}else{''}); speed=$(if($up){[math]::Round($c.ReceiveLinkSpeed/1000000,1)}else{0})
                    mac=$neighbor.LinkLayerAddress; dhcp=($addr.PrefixOrigin -eq 'Dhcp')}
            }
        })
        [Console]::WriteLine((ConvertTo-Json -InputObject $list -Compress))
        }`;
    let worker;
    function close() {
        worker?.proc.kill();
        worker=null;
    }
    async function read() {
        if(!worker) {
            const proc=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],
                {windowsHide:true,stdio:['pipe','pipe','ignore']});
            proc.on('error',()=>{});
            proc.stdin.on('error',()=>{});
            const lines=createInterface({input:proc.stdout,crlfDelay:Infinity});
            worker={proc,iterator:lines[Symbol.asyncIterator]()};
        }
        const timeout=setTimeout(close,15000);
        try {
            worker.proc.stdin.write('read\n');
            const {value}=await worker.iterator.next();
            return parseAdapters(JSON.parse(value));
        } catch(e) {
            close();
            throw e;
        } finally {clearTimeout(timeout);}
    }
    return {read,close};
}
function parseAdapters(list) {
    return list.map(g=>{
        const mac=/^([0-9A-F]{2}-){5}[0-9A-F]{2}$/i.test(g.mac)&&!['00-00-00-00-00-00','FF-FF-FF-FF-FF-FF'].includes(g.mac)?
            g.mac.toUpperCase().replaceAll('-',':'):'';
        return {...g,ip:validGateway(g.ip)?g.ip:'',mac,vendor:vendorFor(mac)};
    });
}

async function load(folder) {
    await mkdir(folder,{recursive:true});
    let skipped = 0;
    for (const file of await readdir(folder)) {
        if (!/^[a-f0-9-]{36}\.json$/.test(file)) continue;
        try {
            library.set(file.slice(0,-5),validate(JSON.parse(await readFile(join(folder,file),'utf8'))));
        } catch { skipped++; }
    }
    return skipped;
}

async function save(folder, id, data) {
    const scenario = validate(data);
    if (!library.has(id)) id = randomUUID();
    const temp = join(folder,randomUUID()+'.tmp');
    await writeFile(temp,JSON.stringify(scenario,null,2),{flag:'wx'});
    await rename(temp,join(folder,id+'.json'));
    library.set(id,scenario);
    return id;
}

export async function run({folder,fixture,ready,gateways}={}) {
    const network=networkReader();
    gateways??=network.read;
    folder ??= join(process.env.LOCALAPPDATA,'RouterMaster','scenarios');
    const skipped = await load(folder);
    const config=join(folder,'sync.config');
    const connected=()=>existsSync(config);
    const chrome = findChrome();
    const profile = await mkdtemp(join(tmpdir(),'router-studio-'));
    const browser = spawn(chrome,[...(fixture?['--headless=new']:[]),'--user-data-dir='+profile,'--remote-debugging-port=0',
        '--remote-debugging-address=127.0.0.1','--no-first-run','--disable-sync',
        '--no-default-browser-check','--window-size=1040,840','--app='+dashboard],{stdio:'ignore'});
    let ui, session, control, context, manual, poll, closed = false;
    browser.once('exit',()=>{ closed = true; });
    browser.once('error',()=>{ closed = true; });
    function stop() {
        session?.controller.abort();
        session?.resume?.();
        if(session?.badge) session.badge('Остановлено');
        session?.client?.close();
        session = null;
    }
    try {
        const endpoint = await until(async () => {
            try {
                const port = (await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0].trim();
                if (/^\d+$/.test(port)) return 'http://127.0.0.1:'+port;
            } catch {}
        },'Chrome не запустился.');
        const targets = async () => (await fetch(endpoint+'/json/list',{signal:AbortSignal.timeout(3000)})).json();
        const version = await (await fetch(endpoint+'/json/version')).json();
        control = await connect(version.webSocketDebuggerUrl);
        const tab = await until(async () => (await targets()).find(t=>t.url===dashboard),'Не найдено окно мастера.');
        ui = await connect(tab.webSocketDebuggerUrl);
        ui.onClose(()=>{ closed = true; });
        const evaluate = async code => {
            const response = await ui.call('Runtime.evaluate',{
                expression:'location.href === '+JSON.stringify(dashboard)+' && ('+code+')',returnByValue:true});
            if (response.exceptionDetails) throw Error('Ошибка окна мастера.');
            return response.result.value;
        };
        const messages = [];
        function send(type,data={}) {
            messages.push({type,...data});
            if (['manual','error','done'].includes(type)) ui.call('Page.bringToFront').catch(()=>{});
        }
        const list = () => [...library].map(([id,s])=>({id,...s}));
        let adapters=[],scan;
        async function refresh(auto=false) {
            try {
                scan??=Promise.resolve().then(gateways).finally(()=>{scan=null;});
                const routes=await scan;
                if(!auto||JSON.stringify(routes)!==JSON.stringify(adapters)) send('gateways',{routes,auto});
                adapters=routes;
            } catch {
                if(!auto||adapters.length) send('gateways',{routes:[],failed:true,auto});
                adapters=[];
            }
        }
        const prefs=join(folder,'local-settings.bin');
        let remembered={};
        let readable=true;
        if(existsSync(prefs)) {
            try {remembered=JSON.parse(await protect(await readFile(prefs,'utf8'),true));}
            catch { readable=false; }
        }
        async function remember(key,data) {
            if(!readable&&!data) return;
            if(!readable) throw Error('Windows не удалось открыть сохранённые параметры.');
            const next={...remembered};
            if(data) next[key]=data;
            else if(Object.hasOwn(next,key)) delete next[key];
            else return;
            const temp=prefs+'.tmp';
            await writeFile(temp,await protect(JSON.stringify(next)));
            await rename(temp,prefs);
            remembered=next;
        }
        async function manualWindow(command) {
            if(!validGateway(command.ip)) throw Error('Проверь адрес шлюза.');
            const origin=fixture||'http://'+command.ip;
            const matches=adapters.filter(a=>a.ip===command.ip);
            const mac=matches.length===1?matches[0].mac:'';
            const key=mac?'router-'+mac:'';
            if(command.type==='fillManual') {
                if(!manual||manual.origin!==origin||manual.key!==key) throw Error('Открой ручные настройки заново для текущего шлюза.');
                const password=command.password||remembered[key];
                if(!password) throw Error('Введи пароль администратора.');
                const result=await manual.client.call('Runtime.evaluate',{returnByValue:true,expression:
                    '('+function fill(host,value) {
                        if(location.origin!==host) return false;
                        const fields=Array.from(document.querySelectorAll('input[type=password]')).filter(el=>
                            !el.disabled&&!el.readOnly&&el.getClientRects().length&&getComputedStyle(el).visibility==='visible');
                        if(fields.length!==1) return false;
                        const el=fields[0];
                        el.focus();
                        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,value);
                        for(const type of ['input','change']) el.dispatchEvent(new Event(type,{bubbles:true}));
                        return true;
                    }+')('+JSON.stringify(origin)+','+JSON.stringify(password)+')'});
                if(!result.result.value) throw Error('На странице шлюза нужно одно видимое поле пароля. Введи пароль вручную.');
                if(key) await remember(key,command.remember?password:null);
                send('manualStatus',{saved:!!remembered[key],message:'Пароль подставлен. Подтверди вход в окне роутера.'});
            } else {
                if(manual?.origin!==origin||manual?.key!==key) {
                    if(manual) await control.call('Target.disposeBrowserContext',{browserContextId:manual.context}).catch(()=>{});
                    const {browserContextId}=await control.call('Target.createBrowserContext',{disposeOnDetach:true});
                    const {targetId}=await control.call('Target.createTarget',{url:origin+'/',newWindow:true,browserContextId});
                    const target=await until(async ()=>(await targets()).find(t=>t.id===targetId),'Окно недоступно.');
                    const client=await connect(target.webSocketDebuggerUrl);
                    manual={origin,key,targetId,client,context:browserContextId};
                    client.onClose(()=>{if(manual?.client===client) manual=null;});
                }
                send('manualStatus',{opened:true,mac,saved:!!remembered[key],message:'Ручные настройки открыты. При необходимости подставь пароль из мастера.'});
            }
            if(manual) await control.call('Target.activateTarget',{targetId:manual.targetId});
        }
        if(!fixture) poll=setInterval(()=>{if(!scan) refresh(true);},2000);
        ready?.(ui,targets);
        async function open(command) {
            if (!validGateway(command.ip)) throw Error('Укажи частный IPv4-адрес без порта.');
            const origin = fixture || 'http://'+command.ip;
            const recording = command.type === 'record';
            const scenario = recording ? null : library.get(command.id);
            if (!recording && !scenario) throw Error('Сначала сохрани сценарий.');
            const values = command.values || {};
            if (scenario?.steps.some(s=>s.action==='fill' && typeof values[s.field] !== 'string'))
                throw Error('Заполни параметры сценария.');
            if (session) throw Error('Сначала заверши текущий сеанс.');
            if(!recording) await remember(command.id,command.remember?{values,same:command.same}:null);
            const current = session = {recording,origin,controller:new AbortController()};
            if (context) await control.call('Target.disposeBrowserContext',{browserContextId:context}).catch(()=>{});
            context = (await control.call('Target.createBrowserContext',{disposeOnDetach:true})).browserContextId;
            const {targetId} = await control.call('Target.createTarget',{url:'about:blank',newWindow:true,browserContextId:context});
            const target = await until(async () => (await targets()).find(t=>t.id===targetId),'Окно роутера недоступно.');
            const client = current.client = await connect(target.webSocketDebuggerUrl);
            client.onClose(()=>{
                if (session !== current) return;
                stop();
                send(recording?'edit':'error',{message:'Окно роутера закрыто.'});
            });
            if (recording) {
                let count = 0;
                client.listen(event=>{
                    if (session !== current || event.method !== 'Runtime.bindingCalled' ||
                        event.params.name !== 'routerStep') return;
                    const step = JSON.parse(event.params.payload);
                    if (++count > 500) {
                        stop();
                        send('error',{message:'Достигнут предел в 500 шагов.'});
                        return;
                    }
                    send('step',{step});
                });
                await client.call('Runtime.enable');
                await client.call('Page.enable');
                await client.call('Runtime.addBinding',{name:'routerStep',executionContextName:'RouterRecorder'});
                await client.call('Page.addScriptToEvaluateOnNewDocument',{
                    worldName:'RouterRecorder',source:'('+pageAction+')('+JSON.stringify(origin)+')'});
            }
            const pending=new Set();
            if(!recording) {
                client.listen(({method,params})=>{
                    if(method==='Network.requestWillBeSent' && ['Document','XHR','Fetch'].includes(params.type))
                        pending.add(params.requestId);
                    if(method==='Network.loadingFinished'||method==='Network.loadingFailed') pending.delete(params.requestId);
                });
                await client.call('Network.enable');
            }
            const page = await client.call('Page.navigate',{url:origin+'/'});
            if (page.errorText) throw Error('Шлюз недоступен. Проверь подключение.');
            if (recording) return;
            const log=join(folder,'..','last-run.log');
            let logging=!fixture;
            if(logging) {
                try {writeFileSync(log,'Router Master '+version+' · '+new Date().toISOString()+'\n');}
                catch {logging=false;}
            }
            const trace=text=>{
                if(!logging) return;
                try {appendFileSync(log,new Date().toISOString()+' '+text+'\n');}
                catch {logging=false;}
            };
            function badge(text) {
                const expression='('+function display(host,message) {
                    if(location.origin!==host||!document.documentElement) return;
                    let box=document.getElementById('router-master-progress');
                    if(!box) {
                        box=document.createElement('div');
                        box.id='router-master-progress';
                        box.style.cssText='position:fixed;z-index:2147483647;left:10px;bottom:8px;max-width:80vw;pointer-events:none;background:#102b46;color:#fff;padding:7px 12px;border-radius:8px;font:13px/1.4 Segoe UI,sans-serif';
                        document.documentElement.append(box);
                    }
                    box.textContent=message;
                }+')('+JSON.stringify(origin)+','+JSON.stringify(text)+')';
                client.call('Runtime.evaluate',{expression}).catch(()=>{});
            }
            current.badge=badge;
            let reason,position=0;
            const report = (index,ms,detail={}) => {
                if(session!==current) return;
                position=index+1;
                const prefix=position+'/'+scenario.steps.length+' '+scenario.steps[index].action;
                if(ms!==undefined) trace(prefix+' ok '+ms+' ms');
                else {
                    if(reason!==detail.reason) trace(prefix+' '+detail.reason+' pageMatch='+detail.pageMatch);
                    reason=detail.reason;
                    const action={click:'Нажатие',fill:'Ввод',toggle:'Переключатель',select:'Выбор',wait:'Проверка',manual:'Пауза'};
                    badge('Шаг '+position+' из '+scenario.steps.length+' · '+action[scenario.steps[index].action]+' · '+detail.message+' · '+(detail.elapsed/1000).toFixed(1)+' с');
                }
                send('progress',{index,ms,...detail});
            };
            const manual = message => new Promise(resolve=>{
                if(session!==current) {resolve();return;}
                trace(position+' '+(message?'timeout':'pause'));
                badge('Шаг '+position+' · Ожидаю продолжения в мастере');
                send('manual',{message,logging});
                current.resume = resolve;
            });
            play(client,origin,scenario,values,current.controller.signal,report,manual,manual,()=>pending.size>0)
                .then(()=>{
                    if (session !== current) return;
                    trace('finished');
                    badge('Шаги выполнены · Проверь результат');
                    current.badge=null;
                    stop();
                    send('done',{verified:scenario.steps.at(-1).action==='wait'});
                }).catch(error=>{
                    if (session !== current) return;
                    trace(position+' error');
                    stop();
                    send('error',{message:error.message});
                });
        }
        while (!closed) {
            const batch = messages.splice(0);
            const command = await evaluate('window.exchange ? window.exchange('+JSON.stringify(batch)+') : "loading"');
            if (command === false) break;
            if (command === 'loading') messages.unshift(...batch);
            else if (command) {
                try {
                    switch(command.type) {
                        case 'reload':
                            stop();
                            send('init',{items:list(),skipped,version,repository,connected:connected(),readable});
                            if(!fixture) update(null).then(tag=>send('available',{tag})).catch(()=>send('available',{offline:true}));
                            await refresh();
                            break;
                        case 'update':
                            try {
                                const tag=await update(fileURLToPath(new URL('.',import.meta.url)));
                                if(tag) {process.exitCode=12;return;}
                                send('available',{tag,finished:true});
                            } catch {send('available',{offline:true,finished:true});}
                            break;
                        case 'sync': case 'disconnect':
                            try {
                                if(command.type==='disconnect') {
                                    await rm(config,{force:true});
                                    send('synced',{connected:false});
                                    break;
                                }
                                if(skipped) throw Error('В папке есть повреждённые сценарии. Проверь их перед синхронизацией.');
                                if(!connected() && !(command.password?.length>=8)) throw Error('Введи пароль длиной от 8 символов.');
                                const result=await synchronize(folder,library,command.password);
                                send('synced',{connected:true,items:list(),...result});
                            } catch(e) {
                                send('synced',{connected:connected(),error:e.code?'Проверь доступ к локальным файлам.':e.message});
                            }
                            break;
                        case 'refresh': await refresh(); break;
                        case 'manualOpen': case 'fillManual':
                            try {await manualWindow(command);}
                            catch(e) {send('manualStatus',{error:true,message:e.message});}
                            break;
                        case 'recall':
                            if(library.has(command.id)) send('recalled',{id:command.id,data:remembered[command.id]});
                            break;
                        case 'forget':
                            try {
                                if(command.mac && /^([A-F0-9]{2}:){5}[A-F0-9]{2}$/.test(command.mac)) await remember('router-'+command.mac,null);
                                else if(library.has(command.id)) await remember(command.id,null);
                                send('forgotten',{id:command.id,mac:command.mac});
                            } catch(e) {send('manualStatus',{error:true,message:e.message});}
                            break;
                        case 'delete': {
                            if (session || !library.has(command.id)) {
                                send('deleteFailed');
                                break;
                            }
                            try {
                                await remember(command.id,null);
                                if(connected()) await markDeletion(folder,command.id);
                                await rm(join(folder,command.id+'.json'));
                                library.delete(command.id);
                                send('deleted',{items:list()});
                            } catch { send('deleteFailed'); }
                            break;
                        }
                        case 'save': {
                            const id = await save(folder,command.id,command.data);
                            send('saved',{items:list(),id});
                            break;
                        }
                        case 'record': case 'play': await open(command); break;
                        case 'stop': stop(); send('edit'); break;
                        case 'resume':
                            if (session?.resume) {
                                const current = session;
                                if (command.reopen) {
                                    const page = await current.client.call('Page.navigate',{url:current.origin+'/'});
                                    if (page.errorText) throw Error('Не удалось заново открыть шлюз.');
                                }
                                current.resume();
                                current.resume = null;
                            }
                            break;
                        case 'setup': case 'wan':
                            process.exitCode = command.type==='setup' ? 10 : 11;
                            return;
                    }
                } catch(error) {
                    stop();
                    send('error',{message:error.code ? 'Ошибка доступа к данным мастера.' : error.message});
                }
            }
            await sleep(100);
        }
    } catch(error) {
        if (!closed || !ui) throw error;
    } finally {
        clearInterval(poll);
        network.close();
        manual?.client.close();
        stop();
        await control?.call('Browser.close').catch(()=>{});
        control?.close();
        ui?.close();
        for (let i=0; i<20 && browser.exitCode===null; i++) await sleep(100);
        if (browser.exitCode===null && !browser.killed) browser.kill();
        await rm(profile,{recursive:true,force:true,maxRetries:6,retryDelay:300});
    }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url)
    run().catch(error=>{console.error(error.message); process.exitCode=1;});
