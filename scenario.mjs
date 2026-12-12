import { setTimeout as sleep } from 'node:timers/promises';

// Runs in Chrome. Keep this function self-contained for CDP serialization.
export function pageAction(origin, step, value) {
    if (location.origin !== origin || window !== top) return false;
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
    const caption = el => (el.innerText || '').trim().replace(/\s+/g,' ');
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
        window.addEventListener('input', e => {
            const el = e.target;
            if (!e.isTrusted || !el.matches('input,textarea') || el.matches('[type=checkbox],[type=radio],[type=file],[type=hidden]')) return;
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
        }, true);
        window.addEventListener('change', e => {
            const el = e.target;
            if (!e.isTrusted) return;
            if (el.matches('select')) add(el,'select',{option:el.selectedOptions[0]?.text || ''});
            if (el.matches('input[type=checkbox],input[type=radio]')) add(el,'toggle',{state:el.checked});
        }, true);
        window.addEventListener('click', e => {
            if (!e.isTrusted) return;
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
    if (page !== step.page) return false;
    const matches = [...document.querySelectorAll(step.selector)].filter(el=>visible(el) ||
        (step.action==='toggle' || step.state!==undefined) && [...(el.labels||[])].some(visible));
    if (matches.length !== 1) return false;
    const el = matches[0];
    if (kind(el) !== step.kind || (step.label && caption(el) !== step.label)) return false;
    if (step.action === 'wait') return step.state === undefined || checked(el) === step.state;
    if (el.matches(':disabled,[aria-disabled=true]') || el.closest('[inert],[aria-busy=true]')) return false;
    if (step.action === 'click') {
        el.scrollIntoView({block:'center',behavior:'instant'});
        const rect = el.getBoundingClientRect();
        if (!el.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2))) return false;
        el.click();
    }
    else if (step.action === 'toggle') {
        if (checked(el) === undefined) return false;
        if (checked(el) !== step.state) el.click();
    } else {
        if (el.readOnly) return false;
        el.focus();
        if (step.action === 'select') {
            const options = [...el.options].filter(o => o.text === step.option && !o.disabled);
            if (options.length !== 1) return false;
            el.selectedIndex = options[0].index;
        } else {
            const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value')?.set;
            if (!setter) return false;
            setter.call(el,value);
        }
        el.dispatchEvent(new Event('input',{bubbles:true}));
        el.dispatchEvent(new Event('change',{bubbles:true}));
        el.blur();
    }
    return true;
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

export async function play(client, origin, scenario, values, signal, report, manual) {
    async function perform(step) {
        const value = step.action === 'fill' ? values[step.field] : undefined;
        const expression = '(' + pageAction + ')(' + JSON.stringify(origin) + ',' +
            JSON.stringify(step) + ',' + JSON.stringify(value) + ')';
        const end = Date.now() + step.timeout;
        do {
            signal.throwIfAborted();
            const response = await client.call('Runtime.evaluate',{expression,returnByValue:true});
            if (response.exceptionDetails) throw Error('Страница отклонила действие.');
            if (response.result.value === true) return;
            await sleep(100,undefined,{signal});
        } while (Date.now() < end);
        throw Error('Элемент не готов или страница отличается. Проверь окно роутера.');
    }
    for (const [index,step] of scenario.steps.entries()) {
        signal.throwIfAborted();
        const start = Date.now();
        report(index);
        if (step.delay) await sleep(step.delay,undefined,{signal});
        if (step.action === 'manual') await manual();
        else {
            await perform(step);
            if (step.action === 'toggle') await perform({...step,action:'wait'});
        }
        report(index,Date.now()-start);
    }
}
