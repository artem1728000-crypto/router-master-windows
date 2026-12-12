import { setTimeout as sleep } from 'node:timers/promises';

// Older Cudy recordings share the same URL and password selector on two different forms.
export function authMode({steps}) {
    const [field,button]=steps;
    if(field?.action!=='fill'||field.selector!=='#luci_password2'||button?.action!=='click'||
        button.page!==field.page||!button.kind.startsWith('button:')) return null;
    if(button.label==='Подтвердить') return 'create';
    if(button.label==='Войти') return 'login';
    return null;
}

// Runs in Chrome. Keep this function self-contained for CDP serialization.
export function pageAction(origin, step, value, options={}) {
    if (location.origin !== origin || window !== top) return step?{reason:'origin'}:false;
    const visible = el => el.getClientRects().length && getComputedStyle(el).visibility === 'visible';
    // Avoid persisting URLs, which may contain session IDs.
    let page = 0;
    for (const char of location.pathname) page = (31 * page + char.charCodeAt(0)) | 0;
    const path = el => {
        const parts = [];
        while (el && el !== document.documentElement) {
            if (el.id && document.querySelectorAll('#' + CSS.escape(el.id)).length === 1) {
                parts.unshift('#' + CSS.escape(el.id));
                break;
            }
            parts.unshift(el.localName + ':nth-child(' + (Array.from(el.parentNode.children).indexOf(el) + 1) + ')');
            el = el.parentElement;
        }
        return parts.join('>');
    };
    const kind = el => el.localName + ':' + (el.type || el.getAttribute('role') || '');
    const normalize = text => text.trim().replace(/\s+/g,' ').replace(/[\u2010\u2011]/g,'-');
    const caption = el => normalize(el.innerText || '');
    const checked = el => el.matches('input[type=checkbox],input[type=radio]') ? el.checked :
        el.hasAttribute('aria-checked') ? el.getAttribute('aria-checked') === 'true' : undefined;
    if (!step) {
        let last;
        function add(el, action, extra = {}) {
            const selector = path(el);
            if (action === 'fill' && last === selector) return;
            last = action === 'fill' ? selector : null;
            const label = ['click','wait'].includes(action) && !el.matches('input,textarea,select') &&
                !el.querySelector('input,textarea,select') ? caption(el) : '';
            window.routerStep(JSON.stringify({
                action, page, selector, kind: kind(el), label: label.length <= 64 ? label : '',
                delay: 0, timeout: 15000, ...extra
            }));
        }
        function recordInput(el) {
            if (!el.matches('input,textarea') || el.matches('[type=checkbox],[type=radio],[type=file],[type=hidden]')) return;
            const hint = [el.type,el.id,el.name,el.autocomplete,el.placeholder,el.getAttribute('aria-label'),
                ...Array.from(el.labels||[],caption)].join(' ');
            const password = /pass|pwd|psk|key|парол/i.test(hint);
            const wifi = /wi[ -]?fi|wlan|wireless|psk|ssid|беспровод/i;
            const field = !password ? (/ssid|имя сети/i.test(hint) ? 'SSID' : '') :
                /admin|login|админ|вход/i.test(hint) ? 'ADMIN_PASSWORD' :
                wifi.test(hint) || Array.from(document.querySelectorAll('input')).some(input=>
                    visible(input) && /ssid/i.test(input.id+' '+input.name)) ? 'WIFI_PASSWORD' :
                'ADMIN_PASSWORD';
            add(el,'fill',{field});
        }
        window.routerPresetInput=recordInput;
        window.addEventListener('input', e => {if(e.isTrusted) recordInput(e.target);},true);
        window.addEventListener('change', e => {
            const el = e.target;
            if (!e.isTrusted) return;
            if (el.matches('select')) add(el,'select',{option:el.selectedOptions[0]?.text || ''});
            if (el.matches('input[type=checkbox],input[type=radio]')) add(el,'toggle',{state:el.checked});
        }, true);
        window.addEventListener('click', e => {
            if (!e.isTrusted || e.target===window.routerPresetHost) return;
            const el = e.target.closest('button,a,[role=button],[aria-checked],input,label') || e.target;
            if (e.altKey) {
                e.preventDefault();
                e.stopImmediatePropagation();
                add(el,'wait',{state:checked(el)});
                return;
            }
            if ((el.matches('label') && el.control) || el.matches('textarea,select,option,input:not([type=button],[type=submit])')) return;
            if (el.hasAttribute('aria-checked')) add(el,'toggle',{state:!checked(el)});
            else add(el,'click');
        }, true);
        return true;
    }
    // Keep document identity and a structural screen signature only for this run.
    // No input values, raw URLs or screen text leave the page.
    const controls=[...document.querySelectorAll('input,select,textarea,button,[role=button],h1,h2,h3,[role=heading]')].filter(visible);
    let signature=0;
    const shape=location.pathname+location.hash+controls.map(el=>
        [kind(el),el.id,el.name,el.matches('button,h1,h2,h3,[role=heading],[role=button]')?caption(el).slice(0,100):''].join('|')).join('\n');
    for(const char of shape) signature=(31*signature+char.charCodeAt(0))|0;
    const screen=performance.timeOrigin+'-'+signature;
    let byLabel=false;
    const result=(reason,extra={})=>({reason,screen,page,byLabel,...extra});
    if(page!==step.page) return result('page');
    if(document.readyState==='loading') return result('loading');
    if(options.expected && options.expected!==screen) return result('moving');
    if([...document.querySelectorAll('[aria-busy=true],[role=progressbar],.loading-mask,.el-loading-mask,.ant-spin-spinning')].some(visible))
        return result('busy');
    let matches = [...document.querySelectorAll(step.selector)].filter(el=>visible(el) ||
        (step.action==='toggle' || step.state!==undefined) && [...(el.labels||[])].some(visible));
    const label=normalize(step.label);
    let authButtons;
    if(options.auth && location.pathname.startsWith('/cgi-bin/luci')) {
        const fields=[...document.querySelectorAll('#luci_password2')].filter(visible);
        if(fields.length===1) {
            const field=fields[0];
            const container=field.closest('form')||field.closest('#cbi-modal-auth,.modal-content,[role=dialog]');
            const buttons=container?[...container.querySelectorAll('button')].filter(visible):[];
            const create=buttons.filter(b=>caption(b)==='Подтвердить');
            const login=buttons.filter(b=>caption(b)==='Войти');
            const createTitle=/создать пароль администратора/i.test(caption(field.closest('.modal-content,#cbi-modal-auth,[role=dialog]')||container||document.body));
            if(options.auth==='login' && (createTitle||create.length) && !login.length) return result('needsCreate');
            if(options.auth==='create' && login.length && !create.length && !createTitle) return result('needsLogin');
            if(step.action==='click') authButtons=options.auth==='create'?create:login;
        }
    }
    const sameKind=el=>kind(el)===step.kind || (step.action==='fill' && /PASSWORD/.test(step.field) &&
        /^input:(password|text)$/.test(step.kind) && /^input:(password|text)$/.test(kind(el))) ||
        (authButtons?.includes(el) && ['submit','button'].includes(el.type));
    const sameTarget=el=>sameKind(el)&&(!label||caption(el)===label);
    // LuCI can rearrange its menus. Keep form buttons scoped to the original container.
    if(step.action==='click' && label && matches.length<=1 && !matches.some(sameTarget)) {
        let candidates=[];
        if(authButtons?.length) candidates=authButtons;
        else if(step.kind.startsWith('a:')) candidates=[...document.querySelectorAll('a')];
        else if(/^(далее|next)$/i.test(label)) candidates=controls;
        else if(step.kind.startsWith('button:') && /^#[\w-]+>/.test(step.selector)) {
            const scope=step.selector.split('>')[0];
            candidates=[...document.querySelectorAll(scope+' button')];
        }
        const alternatives=candidates.filter(el=>visible(el)&&sameTarget(el));
        if(alternatives.length) {
            byLabel=true;
            matches=alternatives;
        }
    }
    if (matches.length!==1) return result(matches.length?'ambiguous':'missing');
    const el = matches[0];
    if (!sameTarget(el)) return result('different');
    if (step.action === 'wait') return result(step.state === undefined || checked(el) === step.state?'ready':'state');
    if (el.matches(':disabled,[aria-disabled=true]') || el.closest('[inert],[aria-busy=true]')) return result('disabled');
    if(options.after===screen) return result('unchanged');
    if(options.verify) {
        const ok=step.action==='fill'?el.value===value:el.selectedOptions?.[0]?.text===step.option;
        return result(ok?'ready':'reset');
    }
    if (el.readOnly && step.action==='fill') return result('disabled');
    if (step.action === 'click') {
        el.scrollIntoView({block:'center',behavior:'instant'});
        const rect = el.getBoundingClientRect();
        if (!el.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2))) return result('covered');
    }
    const retryable=step.action==='click' && /^(далее|next)$/i.test(step.label) &&
        el.matches('button,[role=button]') && !el.form && !el.closest('form') &&
        !document.querySelector('input:invalid') &&
        ![...document.querySelectorAll('[role=alert],[aria-invalid=true],.error,.invalid-feedback')].some(visible);
    if(options.probe) return result('ready',{retryable});
    if(options.retry && !retryable) return result('unsafe');
    if (step.action === 'click') {
        el.click();
    }
    else if (step.action === 'toggle') {
        if (checked(el) === undefined) return result('different');
        if (checked(el) !== step.state) el.click();
    } else {
        el.focus();
        if (step.action === 'select') {
            const options = [...el.options].filter(o => o.text === step.option && !o.disabled);
            if (options.length !== 1) return result('option');
            el.selectedIndex = options[0].index;
        } else {
            const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value')?.set;
            if (!setter) return result('different');
            setter.call(el,value);
        }
        el.dispatchEvent(new Event('input',{bubbles:true}));
        el.dispatchEvent(new Event('change',{bubbles:true}));
        el.blur();
    }
    return result('ready',{retryable});
}

export function validate(scenario) {
    const validMs = n => Number.isInteger(n) && n >= 0 && n <= 300000;
    if (scenario?.version !== 1 || typeof scenario.name !== 'string' || !scenario.name.trim() ||
        scenario.name.length > 80 || !Array.isArray(scenario.steps) || !scenario.steps.length ||
        scenario.steps.length > 500) throw Error('Проверь название и количество шагов (1–500).');
    const steps = scenario.steps.map((s,i) => {
        const invalid = () => { throw Error('Проверь параметры шага ' + (i+1)); };
        if (!validMs(s.delay) || !validMs(s.timeout) || s.timeout < 100 ||
            !['click','fill','select','toggle','wait','manual'].includes(s.action)) invalid();
        const result = {action:s.action,delay:s.delay,timeout:s.timeout};
        if (s.action === 'manual') return result;
        if (!Number.isInteger(s.page)) invalid();
        result.page = s.page;
        for (const key of ['selector','kind','label']) {
            if (typeof s[key] !== 'string' || s[key].length > 2048 || (key !== 'label' && !s[key])) invalid();
            result[key] = s[key];
        }
        if (s.action === 'fill') {
            if (typeof s.field !== 'string' || !/^[A-Z][A-Z0-9_]{0,39}$/.test(s.field)) invalid();
            result.field = s.field;
        }
        if (s.action === 'select') {
            if (typeof s.option !== 'string' || s.option.length > 256) invalid();
            result.option = s.option;
        }
        if (s.action === 'toggle' || (s.action === 'wait' && s.state !== undefined)) {
            if (typeof s.state !== 'boolean') invalid();
            result.state = s.state;
        }
        return result;
    });
    return {version:1,name:scenario.name.trim(),steps};
}

const reasons={
    needsCreate:'Роутер предлагает создать пароль, а сценарий ожидает вход',
    needsLogin:'Роутер запрашивает вход, а сценарий ожидает создание пароля',
    caption:'Нашёл элемент по подписи',
    origin:'Ожидаю страницу шлюза', page:'Открыта другая страница', loading:'Страница загружается',
    moving:'Экран меняется', unchanged:'Ожидаю смену экрана', busy:'На странице индикатор загрузки',
    ambiguous:'Найдено несколько элементов', missing:'Элемент пока не виден', different:'Изменилась подпись или тип элемента',
    state:'Ожидаю нужное положение переключателя', disabled:'Элемент ещё не активен', reset:'Значение сброшено формой',
    covered:'Кнопка перекрыта', option:'Нет нужного пункта списка', ready:'Элемент готов',
    delay:'Пауза перед действием', verify:'Проверяю результат', repeat:'Повторяю переход «Далее»',
    refill:'Повторяю ввод после сброса', check:'Проверяю экран', manual:'Ручная пауза'
};

export async function play(client, origin, scenario, values, signal, report, manual, recover, requestsPending=()=>false) {
    const auth=authMode(scenario);
    const pause=ms=>sleep(ms,undefined,{signal});
    async function inspect(step,options) {
        signal.throwIfAborted();
        if(auth && (step===scenario.steps[0]||step===scenario.steps[1])) options.auth=auth;
        const value=step.action==='fill'&&(!options.probe||options.verify)?values[step.field]:null;
        const expression='('+pageAction+')(...'+JSON.stringify([origin,step,value,options])+')';
        let response;
        try { response=await client.call('Runtime.evaluate',{expression,returnByValue:true}); }
        catch(error) {
            // Only read-only probes are safe to repeat when navigation destroys a JS context.
            if(options.probe) return {reason:'loading'};
            throw error;
        }
        if(response.exceptionDetails) throw Error('Страница отклонила действие. Проверь окно роутера.');
        return response.result.value||{reason:'missing'};
    }
    let previous;
    for(const [index,step] of scenario.steps.entries()) {
        signal.throwIfAborted();
        const start=Date.now();
        let last='',lastAt=0;
        function notify(reason,info={}) {
            if(reason===last && Date.now()-lastAt<500) return;
            last=reason;
            lastAt=Date.now();
            report(index,undefined,{reason,message:reasons[reason],elapsed:lastAt-start,
                pageMatch:info.page===undefined?null:info.page===step.page});
        }
        notify(step.delay?'delay':'check');
        while(Date.now()-start<step.delay) {
            await pause(Math.min(500,Math.max(1,step.delay-(Date.now()-start))));
            notify('delay');
        }
        if(step.action==='manual') {
            notify('manual');
            await manual();
            previous=null;
            report(index,Date.now()-start);
            continue;
        }
        // A second identical button can still belong to the preceding wizard screen.
        const after=previous && step.action==='click' && previous.step.selector===step.selector &&
            previous.step.label===step.label ? previous.screen : undefined;
        let end=Date.now()+step.timeout, stable, verify=false, refilled=false, completed, appliedScreen;
        let mismatch, mismatchSince;
        while(!completed) {
            signal.throwIfAborted();
            const target=verify&&step.action==='toggle'?{...step,action:'wait'}:step;
            let info=await inspect(target,{probe:true,after,verify});
            if(info.reason==='needsCreate'||info.reason==='needsLogin') {
                if(mismatch!==info.reason) {
                    mismatch=info.reason;
                    mismatchSince=Date.now();
                } else if(Date.now()-mismatchSince>=600) {
                    const error=Error(reasons[mismatch]+'. Проверь выбор сценария.');
                    error.requiredMode=mismatch==='needsCreate'?'create':'login';
                    throw error;
                }
            } else mismatch=null;
            if(verify && step.action!=='toggle' && ['missing','page'].includes(info.reason) &&
                info.screen!==appliedScreen && scenario.steps[index+1] && scenario.steps[index+1].action!=='manual') {
                const next=await inspect(scenario.steps[index+1],{probe:true});
                if(next.reason==='ready') {completed=info;break;}
            }
            if(previous && (requestsPending()||info.screen!==previous.screen||['busy','loading','covered','disabled','origin'].includes(info.reason)))
                previous.retryable=false;
            if(info.reason==='ready') {
                if(info.byLabel) notify('caption',info);
                if(verify||step.action==='wait') {
                    completed=info;
                    break;
                }
                if(stable===info.screen && stable!==undefined) {
                    info=await inspect(step,{expected:stable,after});
                    if(info.reason==='ready') {
                        if(step.action==='click') {completed=info;break;}
                        verify=true;
                        appliedScreen=info.screen;
                        end=Date.now()+step.timeout;
                        notify('verify',info);
                    }
                } else {
                    if(stable!==undefined) info={...info,reason:'moving'};
                    stable=info.screen;
                }
            } else {
                stable=undefined;
                notify(info.reason,info);
                if(info.reason==='reset' && step.action==='fill' && !refilled) {
                    refilled=true;
                    verify=false;
                    notify('refill');
                }
                if(previous?.retryable && !verify && ['missing','page','unchanged'].includes(info.reason) &&
                    Date.now()-previous.at>=2500) {
                    previous.retryable=false;
                    const check=await inspect(previous.step,{probe:true,expected:previous.screen});
                    if(check.retryable) {
                        const next=await inspect(step,{probe:true,after});
                        if(!requestsPending() && next.reason===info.reason && next.screen===previous.screen) {
                            notify('repeat',info);
                            await inspect(previous.step,{expected:previous.screen,retry:true});
                        }
                    }
                }
            }
            if(Date.now()>=end && (info.reason!=='ready'||!verify)) {
                const message='Шаг '+(index+1)+' не готов. '+(reasons[info.reason]||'Проверь окно роутера')+'.';
                if(!recover) throw Error(message);
                await recover(message);
                signal.throwIfAborted();
                if(previous) previous.retryable=false;
                end=Date.now()+step.timeout;
                stable=undefined;
                notify('check');
            }
            await pause(100);
        }
        previous=step.action==='click'?{...completed,step,at:Date.now()}:null;
        report(index,Date.now()-start);
    }
}
