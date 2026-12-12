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
let connected=false, pending=false, busy=false;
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
    $('sync').textContent=enabled?'Синхронизировать':'Подключить синхронизацию';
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
function networkControls() {
    const locked=searching||mode==='record'||mode==='play';
    for(const key of ['ip','routes','refresh']) $(key).disabled=locked;
    for(const key of ['play','record','append','sync','update']) $(key).disabled=searching;
}
function chooseRoute() {
    const ip=$('routes').value;
    $('ip').value=ip;
    $('networkInfo').textContent=!ip?'Выбери шлюз или введи адрес вручную.':
        [...$('routes').options].filter(o=>o.value===ip).length>1?
            'Одинаковый IP на нескольких адаптерах. Отключи лишнее подключение перед запуском.':
            'Проверь адрес подключённого роутера.';
}
function updateRoutes({routes,failed}) {
    searching=false;
    networkControls();
    const wired=routes.filter(g=>g.wired);
    const preferred=wired.length===1?wired[0]:routes.length===1?routes[0]:null;
    $('routes').replaceChildren(new Option('Выбери шлюз',''),...routes.map(g=>new Option(g.name+' · '+g.ip,g.ip)));
    show('routes',!!routes.length);
    if(!routes.length) {
        $('ip').value='';
        $('networkInfo').textContent=(failed?'Ошибка поиска шлюза.':'Шлюз не найден.')+' Проверь подключение или введи адрес вручную.';
        return;
    }
    $('routes').selectedIndex=preferred?routes.indexOf(preferred)+1:0;
    chooseRoute();
}
$('routes').onchange=chooseRoute;
$('ip').oninput=()=>{$('routes').selectedIndex=0;$('networkInfo').textContent='Адрес введён вручную.';};
$('refresh').onclick=()=>{
    searching=true;
    networkControls();
    $('networkInfo').textContent='Поиск шлюза…';
    send('refresh');
};
const selected = () => items.find(item=>item.id===id);
function status(text,style='') {
    $('status').textContent=text;
    $('status').className=style;
}
function screen(next) {
    mode=next;
    const home=mode==='home', editing=mode==='edit', recording=mode==='record';
    show('home',home);
    show('tools',home);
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
}
function home() {
    $('library').replaceChildren(...items.map(item=>new Option(item.name,item.id)));
    if (!selected()) id=items[0]?.id;
    $('library').value=id||'';
    $('params').replaceChildren();
    $('same').checked=false;
    show('shared',false);
    $('timing').replaceChildren();
    screen('home');
    status('Проверь адрес шлюза и выбери сценарий для подключённой модели.');
    const s=selected();
    if (!s) return;
    $('title').textContent=s.name+' · шагов '+s.steps.length;
    const keys=new Set(s.steps.filter(step=>step.action==='fill').map(step=>step.field));
    show('shared',keys.has('ADMIN_PASSWORD')&&keys.has('WIFI_PASSWORD'));
    for(const key of keys) {
        const group=element('div');
        group.className='row';
        group.dataset.field=key;
        const label=element('label',fields[key]||key);
        const input=element('input');
        input.type=key==='SSID'?'text':'password';
        input.autocomplete='new-password';
        input.dataset.key=key;
        label.append(input);
        group.append(label);
        $('params').append(group);
        if(key.includes('PASSWORD')) {
            const button=element('button','Сгенерировать');
            button.onclick=()=>{
                input.value=Array.from(crypto.getRandomValues(new Uint8Array(4)),n=>String(n%10).repeat(2)).join('');
                input.type='text';
            };
            group.append(button);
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
    $('timing').replaceChildren();
    screen('play');
    status('Открываем страницу роутера…');
    send('play',{ip:$('ip').value.trim(),id,values});
};
for(const action of ['resume','reopen']) $(action).onclick=()=>{
    show('resume',false);
    show('reopen',false);
    send('resume',{reopen:action==='reopen'});
};
for(const type of ['setup','wan']) $(type).onclick=()=>send(type);
function receive(m) {
    switch(m.type) {
        case 'available':
            if(m.finished) busyState(false);
            $('updates').textContent=m.offline?'Не удалось проверить обновление на Яндекс Диске.':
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
        case 'init': case 'saved':
            if(m.type==='init') {
                $('github').href='https://github.com/'+m.repository+'#readme';
                document.querySelector('header strong').textContent='Мастер роутеров · '+m.version;
                connection(m.connected);
            }
            pending=connected;
            items=m.items;
            id=m.id;
            home();
            if(m.skipped) status('Пропущено повреждённых сценариев: '+m.skipped,'error');
            if(m.type==='saved') status('Сценарий сохранён.','ok');
            break;
        case 'step':
            if(m.step.action==='fill' && !m.step.field) m.step.field='FIELD_'+(steps.length+1);
            steps.push(m.step);
            render();
            status('● Запись · шаг '+steps.length+' · '+describe(m.step));
            break;
        case 'progress':
            index=m.index;
            status('Шаг '+(index+1)+' из '+selected().steps.length+' · '+describe(selected().steps[index]));
            if(m.ms!==undefined) {
                elapsed+=m.ms;
                $('timing').append(element('p',(index+1)+'. '+describe(selected().steps[index])+' — '+m.ms+' мс'));
            }
            break;
        case 'manual':
            status('Выполни ручное действие или переподключись к Wi-Fi, затем нажми «Продолжить».');
            show('resume',true);
            show('reopen',true);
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
            break;
        }
    }
}
window.exchange=messages=>{messages.forEach(receive);return queue.shift()||null;};
send('reload');
