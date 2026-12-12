import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { synchronize, markDeletion, update, version, repository } from './cloud.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
import { connect, findChrome, until, validGateway } from './chrome.mjs';
import { pageAction, play, validate } from './scenario.mjs';

const dashboard = new URL('./studio.html',import.meta.url).href;
const library = new Map();

export async function readGateways() {
    const script = `
        $ErrorActionPreference='Stop'
        [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
        $list = @(foreach ($c in Get-NetIPConfiguration) {
            if ($c.NetAdapter.Status -ne 'Up') { continue }
            $wired = [int]$c.NetAdapter.InterfaceType -eq 6 -and [int]$c.NetAdapter.NdisPhysicalMedium -notin @(1,9)
            foreach ($route in $c.IPv4DefaultGateway) {
                [pscustomobject]@{ip=$route.NextHop; name=$c.InterfaceAlias; wired=$wired}
            }
        })
        ConvertTo-Json -InputObject $list -Compress`;
    const {stdout} = await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],
        {windowsHide:true,timeout:15000});
    return JSON.parse(stdout.trim()).filter(g=>validGateway(g.ip));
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

export async function run({folder,fixture,ready,gateways=readGateways}={}) {
    folder ??= join(process.env.LOCALAPPDATA,'RouterMaster','scenarios');
    const skipped = await load(folder);
    const config=join(folder,'sync.config');
    const connected=()=>existsSync(config);
    const chrome = findChrome();
    const profile = await mkdtemp(join(tmpdir(),'router-studio-'));
    const browser = spawn(chrome,[...(fixture?['--headless=new']:[]),'--user-data-dir='+profile,'--remote-debugging-port=0',
        '--remote-debugging-address=127.0.0.1','--no-first-run','--disable-sync',
        '--no-default-browser-check','--window-size=1040,840','--app='+dashboard],{stdio:'ignore'});
    let ui, session, control, context, closed = false;
    browser.once('exit',()=>{ closed = true; });
    browser.once('error',()=>{ closed = true; });
    function stop() {
        session?.controller.abort();
        session?.resume?.();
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
        async function refresh() {
            try { send('gateways',{routes:await gateways()}); }
            catch { send('gateways',{routes:[],failed:true}); }
        }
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
            const page = await client.call('Page.navigate',{url:origin+'/'});
            if (page.errorText) throw Error('Шлюз недоступен. Проверь подключение.');
            if (recording) return;
            const report = (index,ms) => send('progress',{index,ms});
            const manual = () => new Promise(resolve=>{
                send('manual');
                current.resume = resolve;
            });
            play(client,origin,scenario,values,current.controller.signal,report,manual)
                .then(()=>{
                    if (session !== current) return;
                    stop();
                    send('done',{verified:scenario.steps.at(-1).action==='wait'});
                }).catch(error=>{
                    if (session !== current) return;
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
                            send('init',{items:list(),skipped,version,repository,connected:connected()});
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
                        case 'delete': {
                            if (session || !library.has(command.id)) {
                                send('deleteFailed');
                                break;
                            }
                            try {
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
