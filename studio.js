'use strict';
const $ = id => document.getElementById(id);
const show = (id,visible) => { $(id).hidden = !visible; };
function element(tag,text) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    return el;
}
const queue = [];
const send = (type,params={}) => queue.push({type,...params});
const names = {click:'Нажать',toggle:'Переключатель',select:'Выбрать',fill:'Ввести',wait:'Проверить',manual:'Ручная пауза'};
const fields = {WIFI_PASSWORD:'Пароль Wi-Fi',ADMIN_PASSWORD:'Пароль администратора',SSID:'Имя сети'};
let items=[], steps=[], id, mode, index, elapsed;
let presets=[],personal='';
function renderPresets(box,input) {
    box.replaceChildren();
    for(const password of presets) {
        const button=element('button',password);
        button.type='button';
        button.onclick=()=>{
            input.value=password;
            input.dispatchEvent(new Event('input',{bubbles:true}));
            input.focus();
            input.setSelectionRange(password.length,password.length);
        };
        box.append(button);
    }
}
function setPresets(m) {
    presets=m.presets;
    personal=m.personal;
    renderPresets($('manualPresets'),$('manualPwd'));
    for(const box of $('params').querySelectorAll('.presets')) renderPresets(box,box.parentNode.querySelector('input'));
}
$('editPreset').onclick=()=>{
    $('personal').value=personal;
    show('clearPreset',!!personal);
    $('presetDialog').showModal();
    $('personal').select();
};
$('closePreset').onclick=()=>$('presetDialog').close();
$('presetDialog').onclose=()=>{$('personal').value='';};
function savePreset(password) {
    $('presetDialog').close();
    send('preset',{password});
}
$('clearPreset').onclick=()=>savePreset('');
$('presetForm').onsubmit=e=>{e.preventDefault();savePreset($('personal').value);};
let connected=false, pending=false, busy=false;
let backupText='',saving=false,request=0;
function fileStatus(message) {
    $('fileStatus').textContent=message;
}
function prepareBackup() {
    backupText='';
    $('saveBackup').disabled=true;
    $('backupSummary').textContent='Подготовка файла…';
    send('export',{request:++request,id:$('backupScope').value,log:$('includeLog').checked});
}
$('exportFile').onclick=()=>{
    const options=[new Option('Все сценарии ('+items.length+')','')];
    if(selected()) options.push(new Option('Только '+selected().name,id));
    $('backupScope').replaceChildren(...options);
    if(mode==='play'&&selected()) $('backupScope').value=id;
    $('includeLog').checked=true;
    $('backupDialog').showModal();
    prepareBackup();
};
$('backupScope').onchange=$('includeLog').onchange=prepareBackup;
$('closeBackup').onclick=()=>$('backupDialog').close();
$('backupDialog').onclose=()=>{backupText='';};
$('saveBackup').onclick=async()=>{
    if(!backupText||saving) return;
    saving=true;
    const text=backupText;
    const name='RouterMaster-'+new Date().toISOString().slice(0,19).replace(/:/g,'-')+'.json';
    try {
        let handle;
        if(typeof window.showSaveFilePicker==='function') {
            try {
                handle=await window.showSaveFilePicker({suggestedName:name,types:[
                    {description:'Копия Router Master',accept:{'application/json':['.json']}}]});
            } catch(e) {
                if(e.name!=='SecurityError'&&e.name!=='NotSupportedError') throw e;
            }
        }
        if(handle) {
            const stream=await handle.createWritable();
            await stream.write(text);
            await stream.close();
            fileStatus('Сохранено · '+handle.name);
        } else {
            const link=element('a');
            const url=URL.createObjectURL(new Blob([text],{type:'application/json'}));
            link.href=url;
            link.download=name;
            link.click();
            setTimeout(()=>URL.revokeObjectURL(url),30000);
            fileStatus('Проверь загрузки Chrome · '+name);
        }
        $('backupDialog').close();
    } catch(e) {
        if(e.name!=='AbortError') $('backupSummary').textContent='Не удалось сохранить файл. Выбери другую папку.';
    } finally {saving=false;}
};
$('importFile').onclick=()=>{ $('sourceFile').value=''; $('sourceFile').click(); };
$('sourceFile').onchange=async()=>{
    const file=$('sourceFile').files[0];
    if(!file) return;
    if(file.size>8*1024*1024) return fileStatus('Размер файла превышает 8 МБ.');
    busyState(true);
    fileStatus('Проверка файла…');
    try {send('preview',{text:await file.text()});}
    catch {busyState(false);fileStatus('Не удалось прочитать файл.');}
};
$('cancelRestore').onclick=()=>$('restoreDialog').close();
$('restoreDialog').onclose=()=>{if(!busy) send('cancelRestore');};
$('confirmRestore').onclick=()=>{
    busyState(true);
    $('restoreDialog').close();
    send('restore');
};
function busyState(value) {
    busy=value;
    document.querySelector('main').inert=value;
    document.querySelector('header').inert=value;
}
function sync(password) {
    if(mode!=='home'||busy||searching) {pending=true;return;}
    pending=false;
    busyState(true);
    $('cloud').textContent='Синхронизация с GitHub…';
    send('sync',{password});
}
function connection(enabled) {
    connected=enabled;
    show('disconnect',enabled);
    $('sync').textContent=enabled?'Синхронизировать с GitHub':'Подключить GitHub (необязательно)';
}
setInterval(()=>{if(connected) pending=true;},600000);
setInterval(()=>{if(connected&&pending&&mode==='home'&&!busy&&!searching&&!document.querySelector('dialog[open]')) sync();},1000);
$('sync').onclick=()=>connected?sync():$('connect').showModal();
$('closePair').onclick=()=>$('connect').close();
$('connect').onclose=()=>{$('secret').value='';};
$('pair').onsubmit=e=>{e.preventDefault();sync($('secret').value);$('connect').close();};
$('disconnect').onclick=()=>{busyState(true);send('disconnect');};
$('update').onclick=()=>$('install').showModal();
$('skipUpdate').onclick=()=>$('install').close();
$('getUpdate').onclick=()=>{
    $('install').close();
    busyState(true);
    $('updates').textContent='Проверка и загрузка с Яндекс Диска…';
    send('update');
};
let searching=true;
let pinned=false,manualMac='',pendingRoutes;
function resetManual() {
    show('manualPanel',false);
    $('manualPwd').value='';
    manualMac='';
}
function renderAdapters(adapters) {
    $('adapters').replaceChildren();
    for(const a of adapters) {
        const row=element('div');
        const up=a.status==='Up';
        const ready=up&&a.hostIp&&!a.hostIp.startsWith('169.254.');
        const label=a.status==='Disabled'?'Отключён в Windows':a.status==='Disconnected'?
            (a.wired?'LAN-кабель не подключён':'Нет подключения'):!up?'Инициализация':
            !a.hostIp?'Ожидание IPv4':!ready?'Автоадрес · нет DHCP':!a.ip?'Нет частного шлюза':'Подключено';
        row.className='adapter '+(ready?'online':up?'waiting':'disconnected');
        const part=(name,value)=>{
            const cell=element('span');
            cell.append(element('small',name),value);
            row.append(cell);
        };
        part(a.name,label);
        if(up) {
            part(a.dhcp?'IPv4 · DHCP':'IPv4 ноутбука',a.hostIp||'—');
            part('Скорость линии',a.speed>0?a.speed+' Мбит/с':'—');
            part('Шлюз',a.ip||'—');
            part('MAC шлюза',a.mac||'—');
            if(a.mac) {
                const brand=element('div');
                brand.className='brand';
                const path=icons[(a.vendor||'').toLowerCase().replace('-','')];
                if(path) {
                    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
                    const mark=document.createElementNS(svg.namespaceURI,'path');
                    svg.setAttribute('viewBox','0 0 24 24');
                    mark.setAttribute('d',path);
                    svg.append(mark);
                    brand.append(svg);
                }
                const text=element('span');
                text.append(element('small','По MAC'),a.vendor||'Неизвестно');
                brand.append(text);
                row.append(brand);
            }
        }
        $('adapters').append(row);
    }
}
function networkControls() {
    const locked=searching||mode==='record'||mode==='play';
    for(const key of ['ip','routes','refresh']) $(key).disabled=locked;
    $('manualOpen').disabled=locked;
    for(const key of ['play','record','append','sync','update']) $(key).disabled=searching;
}
function chooseRoute() {
    const ip=$('routes').value;
    if($('ip').value!==ip) resetManual();
    $('ip').value=ip;
    $('networkInfo').textContent=!ip?'Выбери шлюз или введи адрес вручную.':
        [...$('routes').options].filter(o=>o.value===ip).length>1?
            'Одинаковый IP на нескольких адаптерах. Отключи лишнее подключение перед запуском.':
            'Проверь адрес подключённого роутера.';
}
function updateRoutes({routes,failed,auto}) {
    renderAdapters(routes);
    if(auto&&(mode==='play'||mode==='record')) {pendingRoutes={routes,auto};return;}
    pendingRoutes=null;
    routes=routes.filter(a=>a.ip);
    if(manualMac&&!routes.some(a=>a.mac===manualMac&&a.ip===$('ip').value)) resetManual();
    searching=false;
    networkControls();
    const wired=routes.filter(g=>g.wired);
    const preferred=wired.length===1?wired[0]:routes.length===1?routes[0]:null;
    $('routes').replaceChildren(new Option('Выбери шлюз',''),...routes.map(g=>new Option(g.name+' · '+g.ip,g.ip)));
    show('routes',!!routes.length);
    if(auto&&pinned) {
        $('routes').value=$('ip').value;
        $('networkInfo').textContent='Адрес выбран вручную. Нажми «Обновить шлюз» для автовыбора.';
        return;
    }
    if(!routes.length) {
        $('ip').value='';
        $('networkInfo').textContent=(failed?'Ошибка поиска шлюза.':'Шлюз не найден.')+' Проверь подключение или введи адрес вручную.';
        return;
    }
    $('routes').selectedIndex=preferred?routes.indexOf(preferred)+1:0;
    chooseRoute();
}
$('routes').onchange=()=>{pinned=true;chooseRoute();};
$('ip').oninput=()=>{resetManual();pinned=true;$('routes').selectedIndex=0;$('networkInfo').textContent='Адрес введён вручную.';};
$('refresh').onclick=()=>{
    pinned=false;
    searching=true;
    networkControls();
    $('networkInfo').textContent='Поиск шлюза…';
    send('refresh');
};
$('manualOpen').onclick=()=>send('manualOpen',{ip:$('ip').value.trim()});
$('fillManual').onclick=()=>send('fillManual',{ip:$('ip').value.trim(),password:$('manualPwd').value,remember:$('rememberManual').checked});
$('forgetManual').onclick=()=>send('forget',{mac:manualMac});
$('forget').onclick=()=>send('forget',{id});
const selected = () => items.find(item=>item.id===id);
function status(text,style='') {
    show('suggestion',false);
    $('status').textContent=text;
    $('status').className=style;
}
function screen(next) {
    if(mode!==next) window.scrollTo(0,0);
    mode=next;
    document.body.dataset.mode=mode;
    const home=mode==='home', editing=mode==='edit', recording=mode==='record';
    show('home',home);
    show('manualOpen',home);
    if(!home) resetManual();
    if((home||editing)&&pendingRoutes) updateRoutes(pendingRoutes);
    show('tools',home);
    if(mode==='play') $('runActions').append($('exportFile'));
    else if($('exportFile').parentNode!==$('files')) $('files').prepend($('exportFile'));
    show('files',home||mode==='play');
    show('importFile',home);
    show('editPreset',home);
    show('tenda',home);
    show('runner',mode==='play'||(home && !!selected()));
    show('editor',editing||recording);
    show('empty',!items.length);
    show('library',!!items.length);
    show('remove',!!items.length);
    show('record',editing&&!steps.length);
    show('append',editing&&!!steps.length);
    show('save',editing&&!!steps.length);
    show('pause',!!steps.length||recording);
    show('back',editing);
    show('stop',recording);
    show('play',home);
    show('edit',home);
    show('cancel',mode==='play');
    show('resume',false);
    show('reopen',false);
    networkControls();
    $('name').disabled=recording;
    for(const input of $('params').querySelectorAll('input,button')) input.disabled=!home;
    $('same').disabled=!home;
    $('remember').disabled=!home;
    $('forget').disabled=!home;
}
function home() {
    $('library').replaceChildren(...items.map(item=>new Option(item.name,item.id)));
    if (!selected()) id=items[0]?.id;
    $('library').value=id||'';
    $('params').replaceChildren();
    $('same').checked=false;
    $('remember').checked=false;
    show('forget',false);
    show('shared',false);
    $('timing').replaceChildren();
    show('progress',false);
    screen('home');
    status('Проверь адрес шлюза и выбери сценарий для подключённой модели.');
    const s=selected();
    if (!s) return;
    $('title').textContent=s.name+' · шагов '+s.steps.length+
        (s.auth==='create'?' · Создание пароля':s.auth==='login'?' · Вход с готовым паролем':'');
    const keys=new Set(s.steps.filter(step=>step.action==='fill').map(step=>step.field));
    show('memory',keys.size>0);
    if(keys.size) send('recall',{id});
    show('shared',keys.has('ADMIN_PASSWORD')&&keys.has('WIFI_PASSWORD'));
    for(const key of keys) {
        const group=element('div');
        group.className='row';
        group.dataset.field=key;
        const label=element('label',fields[key]||key);
        const input=element('input');
        input.type='text';
        input.autocomplete='off';
        input.spellcheck=false;
        input.dataset.key=key;
        label.append(input);
        group.append(label);
        $('params').append(group);
        if(key.includes('PASSWORD')) {
            const button=element('button','Сгенерировать');
            button.onclick=()=>{
                input.value=Array.from(crypto.getRandomValues(new Uint8Array(4)),n=>String(n%10).repeat(2)).join('');
            };
            group.append(button);
        }
        if(key!=='SSID') {
            const box=element('div');
            box.className='presets';
            renderPresets(box,input);
            group.append(box);
        }
    }
}
$('same').onchange=()=>{
    $('params').querySelector('[data-field="ADMIN_PASSWORD"]').hidden=$('same').checked;
};
function describe(s) {
    const state=s.state===undefined?'':s.state?' · вкл.':' · выкл.';
    return [names[s.action],s.label||s.option||''].join(' ')+state;
}
function render() {
    screen(mode);
    const editable=mode==='edit';
    $('steps').replaceChildren();
    steps.forEach((s,i)=>{
        const row=element('div');
        row.className='step';
        const info=element('div');
        info.append(element('b',describe(s)));
        if(s.selector) info.append(element('small',s.selector));
        if(s.action==='fill') {
            const role=element('select');
            role.setAttribute('aria-label','Назначение поля на шаге '+(i+1));
            for(const [key,name] of Object.entries(fields)) role.add(new Option(name,key));
            role.add(new Option('Свой параметр',''));
            role.value=Object.hasOwn(fields,s.field)?s.field:'';
            role.disabled=!editable;
            const input=element('input');
            input.value=s.field;
            input.hidden=!!role.value;
            role.onchange=()=>{
                input.hidden=!!role.value;
                s.field=input.value=role.value||'FIELD_'+(i+1);
            };
            input.disabled=!editable;
            input.title='Имя параметра, например WIFI_PASSWORD, ADMIN_PASSWORD или SSID';
            input.oninput=()=>s.field=input.value=input.value.toUpperCase();
            info.append(role,input);
        }
        row.append(element('span',i+1),info);
        for(const key of ['delay','timeout']) {
            const label=element('label',key==='delay'?'Пауза, мс':'Лимит, мс');
            const input=element('input');
            input.type='number';
            input.min=key==='delay'?0:100;
            input.max=300000;
            input.value=s[key];
            input.disabled=!editable || (key==='timeout' && s.action==='manual');
            input.oninput=()=>s[key]=input.valueAsNumber;
            label.append(input);
            row.append(label);
        }
        const controls=element('div');
        for(const [offset,text,title] of [[-1,'↑','Вверх'],[1,'↓','Вниз'],[0,'×','Удалить']]) {
            const btn=element('button',text);
            btn.title=title;
            btn.disabled=!editable||i+offset<0||i+offset>=steps.length;
            btn.onclick=()=>{
                steps.splice(i,1);
                if(offset) steps.splice(i+offset,0,s);
                render();
            };
            controls.append(btn);
        }
        row.append(controls);
        $('steps').append(row);
    });
    $('hint').textContent=editable&&steps.length?
        'Для пароля и его подтверждения выбери одинаковое назначение. В «Свой параметр» вводи только имя (A–Z, 0–9, _), без пароля. Пауза действует перед шагом, лимит задаёт время ожидания.':
        'Настраивай роутер в отдельном окне. Alt + клик добавляет проверку без нажатия. После настройки вернись сюда. Изменения применяются на самом роутере.';
}
function edit(s) {
    steps=structuredClone(s?.steps||[]);
    $('name').value=s?.name||'';
    mode='edit';
    render();
    status('Для проверки результата добавь последним шагом Alt + клик по признаку успеха.');
}
$('library').onchange=()=>{id=$('library').value;home();};
$('remove').onclick=()=>{
    $('deleteText').textContent='Из списка будет удалён сценарий «'+selected().name+'» ('+selected().steps.length+' шагов).'+
        (connected?' Удаление распространится на остальные подключённые компьютеры.':'');
    $('deletion').showModal();
};
$('keep').onclick=()=>$('deletion').close();
$('confirmDelete').onclick=()=>{
    $('confirmDelete').disabled=true;
    send('delete',{id});
};
$('new').onclick=()=>{id=null;edit();$('name').focus();};
$('edit').onclick=()=>edit(selected());
$('back').onclick=()=>{if(!steps.length||confirm('Выйти без сохранения изменений?')) home();};
$('record').onclick=$('append').onclick=()=>{
    if(!$('name').value.trim()) return status('Введи название модели.','error');
    mode='record';
    render();
    status('● Запись · возвратись в это окно, чтобы завершить её.');
    send('record',{ip:$('ip').value.trim()});
};
$('pause').onclick=()=>{steps.push({action:'manual',delay:0,timeout:15000});render();};
$('stop').onclick=$('cancel').onclick=()=>send('stop');
$('save').onclick=()=>send('save',{id,data:{version:1,name:$('name').value,steps}});
$('play').onclick=()=>{
    const values={};
    for(const el of $('params').querySelectorAll('input')) {
        if($('same').checked && el.dataset.key==='ADMIN_PASSWORD') continue;
        if(!el.value) return status('Заполни поле «'+(fields[el.dataset.key]||el.dataset.key)+'»','error');
        values[el.dataset.key]=el.value;
    }
    if($('same').checked) values.ADMIN_PASSWORD=values.WIFI_PASSWORD;
    index=undefined;
    elapsed=0;
    $('timing').replaceChildren(...selected().steps.map((s,i)=>element('p',(i+1)+'. '+describe(s)+(s.field?' · '+(fields[s.field]||s.field):''))));
    $('progress').max=selected().steps.length;
    $('progress').value=0;
    show('progress',true);
    screen('play');
    status('Открываем страницу роутера…');
    show('forget',$('remember').checked);
    send('play',{ip:$('ip').value.trim(),id,values,remember:$('remember').checked,same:$('same').checked});
};
for(const action of ['resume','reopen']) $(action).onclick=()=>{
    show('resume',false);
    show('reopen',false);
    send('resume',{reopen:action==='reopen'});
};
for(const type of ['setup','wan']) $(type).onclick=()=>send(type);
function receive(m) {
    switch(m.type) {
        case 'backup': {
            if(!$('backupDialog').open||m.request!==request) break;
            backupText=m.text;
            const data=JSON.parse(m.text);
            $('backupSummary').textContent='Сценариев — '+data.scenarios.length+' · '+
                (data.events.length?'Строк журнала — '+data.events.length:$('includeLog').checked?'Журнал ещё не создан':'Без журнала');
            $('saveBackup').disabled=false;
            break;
        }
        case 'backupError':
            if(m.request&&(!$('backupDialog').open||m.request!==request)) break;
            busyState(false);
            if($('backupDialog').open) {
                $('saveBackup').disabled=true;
                $('backupSummary').textContent=m.message;
            } else fileStatus(m.message);
            break;
        case 'preview':
            busyState(false);
            fileStatus('');
            $('restoreSummary').textContent='Будет добавлено — '+m.names.length+'. Из них под новым именем — '+m.copies+'. Совпадений пропущено — '+m.duplicates+'.';
            $('restoreList').replaceChildren(...m.names.map(name=>element('li',name)));
            $('confirmRestore').disabled=!m.names.length;
            show('syncWarning',connected);
            $('restoreDialog').showModal();
            break;
        case 'restored':
            busyState(false);
            items=m.items;
            id=m.id;
            home();
            fileStatus('Добавлено сценариев — '+m.count+'.');
            break;
        case 'manualStatus':
            if(m.error) {status(m.message,'error');break;}
            if(m.opened) {
                manualMac=m.mac;
                show('manualPanel',true);
                $('rememberManual').disabled=!manualMac;
                $('manualNote').textContent=manualMac?'Сохранение только для '+manualMac:'Для запоминания нужен однозначный MAC шлюза. Обнови шлюз после входа.';
            }
            if(m.opened) $('manualPwd').value=m.password||'';
            $('rememberManual').checked=m.saved;
            show('forgetManual',m.saved);
            status(m.message,'ok');
            break;
        case 'forgotten':
            if(m.mac) resetManual();
            else if(m.id===id) home();
            status('Сохранённые параметры удалены с этого ПК.','ok');
            break;
        case 'recalled':
            if(id!==m.id||!m.data||mode!=='home') break;
            for(const input of $('params').querySelectorAll('input')) {
                if(!input.value) input.value=m.data.values[input.dataset.key]||'';
            }
            $('remember').checked=true;
            show('forget',true);
            if(!$('shared').hidden&&m.data.same) {
                $('same').checked=true;
                $('same').onchange();
            }
            break;
        case 'available':
            if(m.finished) busyState(false);
            $('updates').textContent=m.offline?'Яндекс Диск недоступен. Проверить обновления можно позже.':
                m.tag?'Доступно обновление '+m.tag:'Установлена актуальная версия.';
            break;
        case 'synced': {
            busyState(false);
            connection(m.connected);
            if(m.items && JSON.stringify(items)!==JSON.stringify(m.items)) {
                items=m.items;
                home();
            }
            $('cloud').textContent=m.error||(!connected?'Синхронизация отключена на этом ПК.':
                'GitHub · '+m.owner+' · '+new Date().toLocaleTimeString()+' · сценариев '+items.length+
                (m.conflicts?' · обнаружены конфликты, проверь копии.':''));
            break;
        }
        case 'gateways': updateRoutes(m); break;
        case 'deleted': case 'deleteFailed':
            $('confirmDelete').disabled=false;
            $('deletion').close();
            if(m.type==='deleteFailed') status('Не удалось удалить сценарий. Проверь доступ к файлу.','error');
            else {items=m.items;home();pending=connected;status('Сценарий удалён.','ok');}
            break;
        case 'preset':
            if(m.error) status(m.error,'error');
            else {
                setPresets(m);
                status(personal?'Личный вариант сохранён на этом ПК.':'Личный вариант удалён.','ok');
            }
            break;
        case 'init': case 'saved':
            if(m.type==='init') {
                setPresets(m);
                $('github').href='https://github.com/'+m.repository+'#readme';
                $('appVersion').textContent='v'+m.version;
                connection(m.connected);
            }
            pending=connected;
            items=m.items;
            id=m.id;
            home();
            if(m.skipped) status('Пропущено повреждённых сценариев: '+m.skipped,'error');
            if(m.readable===false) status('Windows не удалось расшифровать локальные параметры.','error');
            if(m.type==='saved') status('Сценарий сохранён.','ok');
            break;
        case 'step':
            if(m.step.action==='fill' && !m.step.field) m.step.field='FIELD_'+(steps.length+1);
            steps.push(m.step);
            render();
            status('● Запись · шаг '+steps.length+' · '+describe(m.step));
            break;
        case 'progress': {
            index=m.index;
            const step=selected().steps[index];
            const title=(index+1)+'. '+describe(step)+(step.field?' · '+(fields[step.field]||step.field):'');
            const row=$('timing').children[index];
            if(m.ms!==undefined) {
                elapsed+=m.ms;
                row.textContent='✓ '+title+' — '+m.ms+' мс';
                row.className='complete';
                $('progress').value=index+1;
            } else {
                const detail=m.message+' · '+(m.elapsed/1000).toFixed(1)+' с';
                status('Шаг '+(index+1)+' из '+selected().steps.length+' · '+describe(step)+'\n'+detail);
                row.textContent=title+' — '+detail;
                row.className='active';
                $('timing').scrollTop=row.offsetTop-65;
            }
            break;
        }
        case 'manual':
            status(m.message?m.message+' Проверь страницу и нажми «Проверить снова».'+
                (m.logging?' Журнал доступен в «Выгрузить в файл».':''):
                'Выполни ручное действие или переподключись к Wi-Fi, затем нажми «Продолжить».',m.message?'error':'');
            $('resume').textContent=m.message?'Проверить снова':'Продолжить';
            show('resume',true);
            show('reopen',!m.message);
            break;
        case 'done':
            screen('home');
            status('Шаги выполнены за '+(elapsed/1000).toFixed(1)+' с. '+(m.verified?'Финальная проверка пройдена.':'Проверь результат в окне роутера.'),'ok');
            break;
        case 'edit': case 'error': {
            const playing=mode==='play';
            if(playing) screen('home');
            else {mode='edit';render();}
            status((playing&&index!==undefined?'Шаг '+(index+1)+'. ':'')+(m.message|| (playing?'Остановлено.':'Запись завершена. Проверь шаги.')),m.type==='error'?'error':'');
            const candidate=items.find(s=>s.id===m.suggestion);
            if(playing&&candidate) {
                $('suggestion').textContent='Выбрать «'+candidate.name+'»';
                $('suggestion').onclick=()=>{id=candidate.id;home();};
                show('suggestion',true);
            }
            break;
        }
    }
}
window.exchange=messages=>{messages.forEach(receive);return queue.shift()||null;};
send('reload');

// Vector paths from Simple Icons (https://simpleicons.org).
const icons={
    "keenetic": "M15.718 10.188 24 2.376h-6.588L9.788 9.812H4.33V2.376H0v19.248h4.33V14.14h7.623c3.2 0 5.412.706 6.588 2.07.706.8 1.035 1.883 1.035 3.248v2.165h4.33v-2.165c0-2.353-.706-4.424-2.07-6.024-1.46-1.647-3.483-2.776-6.118-3.247",
    "xiaomi": "M12 0C8.016 0 4.756.255 2.493 2.516.23 4.776 0 8.033 0 12.012c0 3.98.23 7.235 2.494 9.497C4.757 23.77 8.017 24 12 24c3.983 0 7.243-.23 9.506-2.491C23.77 19.247 24 15.99 24 12.012c0-3.984-.233-7.243-2.502-9.504C19.234.252 15.978 0 12 0zM4.906 7.405h5.624c1.47 0 3.007.068 3.764.827.746.746.827 2.233.83 3.676v4.54a.15.15 0 0 1-.152.147h-1.947a.15.15 0 0 1-.152-.148V11.83c-.002-.806-.048-1.634-.464-2.051-.358-.36-1.026-.441-1.72-.458H7.158a.15.15 0 0 0-.151.147v6.98a.15.15 0 0 1-.152.148H4.906a.15.15 0 0 1-.15-.148V7.554a.15.15 0 0 1 .15-.149zm12.131 0h1.949a.15.15 0 0 1 .15.15v8.892a.15.15 0 0 1-.15.148h-1.949a.15.15 0 0 1-.151-.148V7.554a.15.15 0 0 1 .151-.149zM8.92 10.948h2.046c.083 0 .15.066.15.147v5.352a.15.15 0 0 1-.15.148H8.92a.15.15 0 0 1-.152-.148v-5.352a.15.15 0 0 1 .152-.147Z",
    "tplink": "M15.185 0C10.218 0 6.25 3.984 6.25 8.903V10.8h4.99V8.903c0-2.135 1.736-3.863 3.946-3.863 2.187 0 3.708 1.536 3.708 3.815 0 2.257-1.64 3.912-3.827 3.912h-1.878v5.039h1.878c4.874 0 8.819-4.007 8.819-8.952C23.885 3.72 20.2 0 15.185 0zM.115 12.6v4.103c0 .624.523 1.248 1.236 1.248h4.753v4.801c0 .624.523 1.248 1.236 1.248h4.065V12.6Z",
    "mikrotik": "M23.041 6.188a1.404 1.404 0 0 0-.218-.36c-.24-.296-.634-.586-1.14-.864l-4.052-2.22L13.576.519C13.074.243 12.61.065 12.22.013A1.772 1.772 0 0 0 12 0c-.432 0-.974.192-1.576.52L6.37 2.74 2.317 4.96c-.504.279-.9.569-1.14.867a1.59 1.59 0 0 0-.122.17 1.654 1.654 0 0 0-.096.19c-.15.348-.22.816-.22 1.368v8.887c0 .66.1 1.2.316 1.558.216.356.66.706 1.262 1.036l4.054 2.22 4.053 2.223c.504.276.966.456 1.36.506.145.02.291.02.436 0 .39-.05.852-.228 1.356-.506l8.107-4.443c.6-.33 1.046-.68 1.262-1.036.036-.06.068-.123.096-.188.15-.348.22-.818.22-1.37V7.556c0-.552-.07-1.02-.22-1.368zM7.233 16.618c0 .2-.218.33-.396.233l-1.45-.796a1.066 1.066 0 0 1-.552-.934v-4.296c0-.2.216-.33.394-.235l1.728.947a.53.53 0 0 1 .276.468v4.612zm11.934-1.497c0 .39-.213.748-.554.936l-1.45.794a.266.266 0 0 1-.394-.234v-5.692c0-.2-.217-.33-.395-.232l-2.62 1.434c-.34.187-.552.545-.552.934v5.646a.532.532 0 0 1-.278.468l-.41.224c-.32.176-.707.176-1.026 0l-.408-.224a.532.532 0 0 1-.278-.468v-5.646c0-.389-.212-.747-.552-.934L4.835 9.16v-.28c0-.388.212-.746.552-.934l.6-.328a1.064 1.064 0 0 1 1.022 0l4.48 2.452c.318.176.704.176 1.021 0l2.07-1.134a.266.266 0 0 0 0-.468L9.932 5.922a.266.266 0 0 1 0-.468l1.556-.852c.32-.176.707-.176 1.026 0l6.1 3.34c.342.188.554.547.553.936v6.243z",
    "huawei": "M3.67 6.14S1.82 7.91 1.72 9.78v.35c.08 1.51 1.22 2.4 1.22 2.4 1.83 1.79 6.26 4.04 7.3 4.55 0 0 .06.03.1-.01l.02-.04v-.04C7.52 10.8 3.67 6.14 3.67 6.14zM9.65 18.6c-.02-.08-.1-.08-.1-.08l-7.38.26c.8 1.43 2.15 2.53 3.56 2.2.96-.25 3.16-1.78 3.88-2.3.06-.05.04-.09.04-.09zm.08-.78C6.49 15.63.21 12.28.21 12.28c-.15.46-.2.9-.21 1.3v.07c0 1.07.4 1.82.4 1.82.8 1.69 2.34 2.2 2.34 2.2.7.3 1.4.31 1.4.31.12.02 4.4 0 5.54 0 .05 0 .08-.05.08-.05v-.06c0-.03-.03-.05-.03-.05zM9.06 3.19a3.42 3.42 0 00-2.57 3.15v.41c.03.6.16 1.05.16 1.05.66 2.9 3.86 7.65 4.55 8.65.05.05.1.03.1.03a.1.1 0 00.06-.1c1.06-10.6-1.11-13.42-1.11-13.42-.32.02-1.19.23-1.19.23zm8.299 2.27s-.49-1.8-2.44-2.28c0 0-.57-.14-1.17-.22 0 0-2.18 2.81-1.12 13.43.01.07.06.08.06.08.07.03.1-.03.1-.03.72-1.03 3.9-5.76 4.55-8.64 0 0 .36-1.4.02-2.34zm-2.92 13.07s-.07 0-.09.05c0 0-.01.07.03.1.7.51 2.85 2 3.88 2.3 0 0 .16.05.43.06h.14c.69-.02 1.9-.37 3-2.26l-7.4-.25zm7.83-8.41c.14-2.06-1.94-3.97-1.94-3.98 0 0-3.85 4.66-6.67 10.8 0 0-.03.08.02.13l.04.01h.06c1.06-.53 5.46-2.77 7.28-4.54 0 0 1.15-.93 1.21-2.42zm1.52 2.14s-6.28 3.37-9.52 5.55c0 0-.05.04-.03.11 0 0 .03.06.07.06 1.16 0 5.56 0 5.67-.02 0 0 .57-.02 1.27-.29 0 0 1.56-.5 2.37-2.27 0 0 .73-1.45.17-3.14z",
    "asus": "M23.904 10.788V9.522h-4.656c-.972 0-1.41.6-1.482 1.182v.018-1.2h-1.368v1.266h1.362zm-6.144.456l-1.368-.078v1.458c0 .456-.228.594-1.02.594H14.28c-.654 0-.93-.186-.93-.594v-1.596l-1.386-.102v1.812h-.03c-.078-.528-.276-1.14-1.596-1.23L6 11.22c0 .666.474 1.062 1.218 1.14l3.024.306c.24.018.414.09.414.288 0 .216-.18.24-.456.24H5.946V11.22l-1.386-.09v3.348h5.646c1.26 0 1.662-.654 1.722-1.2h.03c.156.864.912 1.2 2.19 1.2h1.41c1.494 0 2.202-.456 2.202-1.524zm4.398.258l-4.338-.258c0 .666.438 1.11 1.182 1.17l3.09.24c.24.018.384.078.384.276 0 .186-.168.258-.516.258h-4.212v1.29h4.302c1.356 0 1.95-.474 1.95-1.554 0-.972-.534-1.338-1.842-1.422zm-10.194-1.98h1.386v1.266h-1.386zM3.798 11.07l-1.506-.15L0 14.478h1.686zm7.914-1.548h-4.23c-.984 0-1.416.612-1.518 1.2v-1.2H3.618c-.33 0-.486.102-.642.33l-.648.936h9.384Z"
};
