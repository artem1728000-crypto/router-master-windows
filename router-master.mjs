import { spawn, execFile } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { validGateway, until, connect, findChrome } from './chrome.mjs';
import { action } from './tenda-dom.mjs';

const logDirectory = new URL('./logs/', import.meta.url);
const logFile = new URL(new Date().toISOString().replace(/[:.]/g, '-') + '.log', logDirectory);
const print = message => {
    console.log(message);
    if (process.argv.includes('--check')) return;
    mkdirSync(logDirectory, { recursive: true });
    appendFileSync(logFile, new Date().toISOString() + ' ' + message + '\n', 'utf8');
};
const fail = message => { throw new Error(message); };
const startScreens = ['ax-wizard', 'welcome', 'rx', 'tx'];
const execute = promisify(execFile);
const escapeXml = text => text.replace(/[<>&"']/g, char =>
    ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[char]);

async function connectWifi(profileDirectory, ssid, password, interfaceName) {
    if (!/^@?Tenda_[0-9a-f]{6}$/i.test(ssid)) fail('Имя сети отличается от заводского шаблона Tenda.');
    const name = 'RouterMaster-' + ssid;
    const xml = '<?xml version="1.0"?><WLANProfile xmlns="http://www.microsoft.com/networking/WLAN/profile/v1">'
        + '<name>' + name + '</name><SSIDConfig><SSID><name>' + ssid + '</name></SSID></SSIDConfig>'
        + '<connectionType>ESS</connectionType><connectionMode>manual</connectionMode>'
        + '<MSM><security><authEncryption><authentication>WPA2PSK</authentication>'
        + '<encryption>AES</encryption><useOneX>false</useOneX></authEncryption>'
        + '<sharedKey><keyType>passPhrase</keyType><protected>false</protected><keyMaterial>'
        + escapeXml(password) + '</keyMaterial></sharedKey></security></MSM></WLANProfile>';
    const file = join(profileDirectory, 'wifi-profile.xml');
    try {
        await writeFile(file, xml, { flag: 'wx' });
        await execute('netsh.exe', ['wlan', 'add', 'profile', 'filename=' + file, 'interface=' + interfaceName,
            'user=current'], { windowsHide: true, timeout: 5000 });
    } catch {
        fail('Windows не принял профиль Wi-Fi. Подключись к защищённой сети вручную и повтори действие 1.');
    } finally {
        await unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
    await execute('netsh.exe', ['wlan', 'connect', 'name=' + name, 'ssid=' + ssid, 'interface=' + interfaceName],
        { windowsHide: true, timeout: 5000 }).catch(() => {
        fail('Windows не начал подключение. Подключись к защищённой сети вручную и повтори действие 1.');
    });
}

function wifiAction(origin, phase) {
    return '(' + function (expected, phase) {
        if (location.origin !== expected || location.hash !== '#/wifi') return 'wait';
        const visible = e => e && !e.disabled && e.getClientRects().length
            && getComputedStyle(e).visibility === 'visible';
        const rows = [...document.querySelectorAll('.v-form-item')].filter(e => {
            const label = e.querySelector('.v-form-item__label');
            return visible(label) && /^объединить\s+2[,.]4\s*ггц\s+и\s+5\s*ггц$/i.test(label.textContent.trim());
        });
        if (rows.length !== 1) return 'wait';
        const row = rows[0];
        const checkbox = row.querySelector('input[type=checkbox]');
        const icon = row.querySelector('.v-switch__icon');
        const toggle = row.querySelector('.v-switch__item');
        const checked = checkbox ? checkbox.checked : icon?.classList.contains('v-switch__icon--active');
        if (checked === undefined) return 'wait';
        if (phase === 'toggle') {
            if (checked) return 'already-on';
            const clickable = [toggle, checkbox, ...Array.from(checkbox?.labels || [])].find(visible);
            if (!clickable) return 'wait';
            clickable.click();
            return 'changed';
        }
        if (!checked) return 'wait';
        if (phase === 'verify') return 'on';
        const saves = [...document.querySelectorAll('button,input[type=submit],[role=button]')]
            .filter(e => visible(e) && /^сохранить$/i.test((e.value || e.textContent).trim()));
        if (saves.length !== 1) return 'wait';
        saves[0].click();
        return 'saved';
    }.toString() + ')(' + JSON.stringify(origin) + ',' + JSON.stringify(phase) + ')';
}

async function main() {
    let input = '';
    for await (const chunk of process.stdin.setEncoding('utf8')) input += chunk;
    const { gateway, password, mode, wifiInterface } = JSON.parse(input.replace(/^\uFEFF/, ''));
    print('Запуск мастера');
    if (!validGateway(gateway)) fail('Укажи локальный IPv4-адрес шлюза.');
    if (!['setup', 'wan'].includes(mode)) fail('Неизвестное действие.');
    if (typeof password !== 'string' || !/^[ -~]{8,63}$/.test(password)) fail('Пароль должен содержать 8–63 печатных символа ASCII.');
    const chromePath = findChrome();
    const origin = 'http://' + gateway;
    const profile = await mkdtemp(join(tmpdir(), 'router-master-'));
    const browser = spawn(chromePath, ['--user-data-dir=' + profile, '--remote-debugging-port=0',
        '--remote-debugging-address=127.0.0.1', '--no-first-run', '--disable-sync',
        '--no-default-browser-check', '--app=about:blank'], { stdio: 'ignore' });
    let client;
    try {
        const port = await until(async () => {
            try {
                const value = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim();
                return /^\d+$/.test(value) && value;
            } catch (error) {
                if (error.code !== 'ENOENT') throw error;
                return false;
            }
        }, 'Не удалось открыть отдельное окно Chrome.');
        const endpoint = 'http://127.0.0.1:' + port;
        const response = await fetch(endpoint + '/json/new?about:blank', {
            method: 'PUT', signal: AbortSignal.timeout(5000),
        });
        if (!response.ok) fail('Chrome не создал вкладку настройки роутера.');
        const page = await response.json();
        if (!page.webSocketDebuggerUrl) fail('Chrome не предоставил доступ к новой вкладке.');
        print('Вкладка настройки создана.');
        client = await connect(page.webSocketDebuggerUrl);
        const version = await client.call('Browser.getVersion');
        const chrome = version.userAgent.match(/Chrome\/([\d.]+)/)?.[1] || '131.0.0.0';
        await client.call('Emulation.setUserAgentOverride', {
            userAgent: 'Mozilla/5.0 (Linux; Android 13; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/' + chrome + ' Mobile Safari/537.36',
            platform: 'Android',
        });
        await client.call('Emulation.setDeviceMetricsOverride', {
            width: 430, height: 900, deviceScaleFactor: 1, mobile: true,
        });
        print('Открываем шлюз ' + gateway);
        const navigation = await client.call('Page.navigate', { url: origin + '/' });
        if (navigation.errorText) fail('Шлюз недоступен: ' + navigation.errorText);
        const run = async step => {
            const shared = number => action(origin, number, password);
            let expression = shared(step);
            if (step === 21) {
                expression = `(() => {
                    const result = ${expression};
                    if (result !== 'wait') return result;
                    if (location.origin !== ${JSON.stringify(origin)}
                            || location.pathname !== '/phone/quickset.html') return 'wait';
                    const visible = element => element.getClientRects().length
                        && getComputedStyle(element).visibility === 'visible'
                        && !element.closest('[hidden],[aria-hidden="true"]');
                    const screen = document.body?.innerText || '';
                    if (!/настройки\\s+интернета/i.test(screen)
                            || !/динамический\\s+ip[\\s‐‑-]*адрес/i.test(screen)) return 'wait';
                    const skips = [...document.querySelectorAll('body *')].filter(element =>
                        (element.value || element.textContent).trim().toLowerCase() === 'пропустить' && visible(element)
                        && !element.disabled && ![...element.children].some(child =>
                            (child.value || child.textContent).trim().toLowerCase() === 'пропустить' && visible(child)));
                    if (skips.length !== 1) return 'wait';
                    skips[0].click();
                    return 'wan-skipped';
                })()`;
            } else if (step === 22) {
                expression = `(${shared(6)}).startsWith('ssid:') ? 'advance' : ${expression}`;
            }
            const output = await client.call('Runtime.evaluate', {
                expression, returnByValue: true,
            });
            return output.exceptionDetails ? 'wait' : output.result.value;
        };
        const step = async (number, label, accepted = ['advance']) => {
            print(label);
            return until(async () => {
                const value = await run(number);
                if (['password', 'wan', 'ax-review'].includes(value)) fail('Форма отличается от проверенной. Продолжи вручную.');
                return accepted.includes(value) && value;
            }, 'Не распознан шаг: ' + label);
        };
        let initial;
        try {
            initial = await step(-1, 'Распознаём интерфейс Tenda', [...startScreens, 'login', 'settings']);
        } catch (error) {
            try {
                const diagnostic = await client.call('Runtime.evaluate', {
                    expression: `(function () {
                        if (location.origin !== ${JSON.stringify(origin)}) return {routerOrigin: false};
                        return {
                            page: ["/quickset.html", "/phone/quickset.html", "/index.html", "/login.html"].includes(location.pathname)
                                ? location.pathname : location.pathname === '/' ? '/' : 'other',
                            ready: document.readyState,
                            knownIds: ['start','continue','pwd','login','goPc-btn0','extend-page-skip']
                                .filter(id => document.getElementById(id)),
                            frames: document.querySelectorAll('iframe').length,
                        };
                    })()`,
                    returnByValue: true,
                });
                print('Признаки страницы: ' + JSON.stringify(diagnostic.result.value));
            } catch {
                print('Не удалось прочитать признаки страницы.');
            }
            throw error;
        }
        print('Распознан экран: ' + initial);
        const axWizard = initial === 'ax-wizard';
        if (mode === 'setup' && startScreens.includes(initial)) {
            print(axWizard ? 'Ветка «Начать»' : 'Ветка «Старт»');
            if (axWizard) {
                await step(20, 'Начать');
                const wanLabel = 'Переход с экрана WAN';
                const wanResults = ['advance', 'wan-skipped'];
                let wan;
                try {
                    wan = await step(21, wanLabel, wanResults);
                } catch (error) {
                    if (error.message !== 'Не распознан шаг: ' + wanLabel) throw error;
                    // WAN skipping occurs before applying Wi-Fi settings.
                    print('Экран WAN не распознан. Повторяем первичный запуск AX12 Pro.');
                    await client.call('Page.navigate', { url: origin + '/' });
                    await step(-1, 'Проверяем начальный экран перед повтором', ['ax-wizard']);
                    await step(20, 'Начать');
                    wan = await step(21, wanLabel, wanResults);
                }
                if (wan === 'advance') await step(22, 'Переход к настройкам Wi-Fi');
            } else {
                await step(0, 'Старт');
                await step(1, 'Продолжение после проверки WAN');
                await step(2, 'Переход с экрана типа подключения');
                await step(3, 'Переход к настройкам Wi-Fi');
                await step(4, 'Подтверждение перехода к Wi-Fi');
                await step(5, 'Заполняем пароль Wi-Fi');
            }
            const ssid = await until(async () => {
                const result = await run(axWizard ? 23 : 6);
                if (result === 'password') fail('Поле пароля уже заполнено.');
                return result?.startsWith('ssid:') && result.slice(5);
            }, 'Не удалось прочитать имя сети в форме Wi-Fi.');
            if (axWizard) await step(24, 'Общий пароль Wi-Fi и учётной записи');
            await step(axWizard ? 25 : 7, 'Применяем настройки');
            print('Нажато «Далее» в форме Wi-Fi.');
            const completed = await until(async () => {
                const result = await run(axWizard ? 26 : 9);
                return result === 'advance';
            }, 'Кнопка «Завершить» не появилась.', 12).catch(() => false);
            print(completed ? 'Нажато «Завершить».' : 'Проверь, появилась ли защищённая сеть.');
            if (wifiInterface) {
                print('Подключаем Windows к защищённой сети ' + ssid);
                await connectWifi(profile, ssid, password, wifiInterface);
            }
            print('Ждём доступности шлюза после применения настроек');
            initial = await until(async () => {
                try {
                    const result = await fetch(origin + '/', { signal: AbortSignal.timeout(1500), redirect: 'manual' });
                    if (!result.ok && (result.status < 300 || result.status >= 400)) return false;
                    const current = await run(-1);
                    if (['login', 'settings'].includes(current)) return current;
                    await client.call('Page.navigate', { url: origin + '/' });
                    await sleep(900);
                    const screen = await run(-1);
                    return ['login', 'settings'].includes(screen) && screen;
                } catch {
                    return false;
                }
            }, 'Шлюз после настройки недоступен. Подключись к защищённой сети и повтори действие 1.', 75);
        }

        if (mode === 'setup' && !axWizard) {
            if (initial === 'login') {
                await step(30, 'Входим с паролем роутера');
                await step(-1, 'Ждём подтверждения входа', ['settings']);
            }
            print('Открываем настройки Wi-Fi');
            const wifiUrl = origin + '/index.html#/wifi';
            await client.call('Emulation.clearDeviceMetricsOverride');
            await client.call('Emulation.setUserAgentOverride', { userAgent: '' });
            await sleep(1200);
            await client.call('Page.navigate', { url: wifiUrl });
            const wifi = async phase => {
                const result = await client.call('Runtime.evaluate', {
                    expression: wifiAction(origin, phase), returnByValue: true,
                });
                return result.result.value;
            };
            const changed = await until(async () => {
                const value = await wifi('toggle');
                return ['already-on', 'changed'].includes(value) && value;
            }, 'Не распознано объединение диапазонов на странице Wi-Fi.');
            if (changed === 'changed') {
                print('Сохраняем объединение диапазонов');
                await until(async () => await wifi('save') === 'saved', 'Кнопка сохранения не распознана.');
                await sleep(2000);
                await client.call('Page.reload', { ignoreCache: true });
                await until(async () => await wifi('verify') === 'on',
                    'Нажато «Сохранить», но подтвердить настройку после загрузки страницы не удалось.');
            }
            print('Объединение 2,4 и 5 ГГц включено.');
        } else {
            if (startScreens.includes(initial)) fail('Сначала выполни первичную настройку.');
            if (axWizard) print('AX12 Pro: переходим к отключению автосогласования WAN/LAN.');
            if (initial === 'login') await step(30, 'Входим в роутер');
            const route = await step(31, 'Открываем веб-версию', ['advance', 'next-clicked', 'open-wan']);
            if (route === 'next-clicked') await step(33, 'Переходим в веб-версию', ['advance', 'open-wan']);
            await sleep(1500);
            await client.call('Page.navigate', { url: origin + '/index.html#/advance/network/auto-detect' });
            const state = await step(34, 'Проверяем автосогласование WAN/LAN', ['advance', 'wan-off']);
            if (state === 'advance') await step(35, 'Подтверждаем выключение', ['wan-off']);
            print('Автосогласование выключено. Порт 1 остаётся WAN.');
        }
    } catch (error) {
        print('Ошибка: ' + (error instanceof SyntaxError ? 'Некорректные данные запуска.' : error.message));
        process.exitCode = 1;
    } finally {
        client?.close();
        if (browser.exitCode === null) {
            print('Окно роутера остаётся открытым. Закрой его после проверки.');
            await new Promise(resolve => browser.once('exit', resolve));
        }
        await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
    }
}

if (process.argv.includes('--check')) {
    if (!validGateway('192.168.0.1') || validGateway('192.168.999.1') || validGateway('8.8.8.8')) {
        fail('Gateway validation failed.');
    }
    for (const [label, expected] of [['Старт', 'welcome'], ['Начать', 'ax-wizard']]) {
        const button = { textContent: label, getClientRects: () => [1], closest: () => null };
        const testDocument = { body: { innerText: 'Tenda' }, getElementById: id => id === 'start' ? button : null,
            querySelectorAll: () => [] };
        const classify = new Function('location', 'document', 'getComputedStyle',
            'return ' + action('http://192.168.0.1', -1, ''));
        const screen = classify({ origin: 'http://192.168.0.1' }, testDocument, () => ({ visibility: 'visible' }));
        if (screen !== expected || !startScreens.includes(screen)) fail('Wizard classification failed.');
    }
    const invoke = (step) => new Function('location', 'document', 'getComputedStyle',
        'return ' + action('http://192.168.0.1', step, 'sample"123'));
    const location = { origin: 'http://192.168.0.1', hash: '#/advance/network/auto-detect' };
    const title = 'Автосогласование WAN/LAN';
    let clicks = 0;
    const toggle = {
        getClientRects: () => [1], closest: () => null,
        querySelector: () => ({ classList: { contains: () => clicks === 0 } }),
        click: () => { clicks++; },
    };
    const document = {
        querySelector: () => ({ textContent: title }),
        querySelectorAll: () => [{
            querySelector: () => ({ textContent: title }),
            querySelectorAll: () => [toggle],
        }],
    };
    const run = step => invoke(step)(location, document, () => ({ visibility: 'visible' }));
    if (run(34) !== 'advance' || run(35) !== 'wan-off' || run(34) !== 'wan-off' || clicks !== 1) {
        fail('WAN toggle validation failed.');
    }
    location.origin = 'http://192.168.0.2';
    if (run(34) !== 'wait' || clicks !== 1) fail('Router origin validation failed.');
    const testWifi = new Function('location', 'document', 'getComputedStyle',
        'return ' + wifiAction('http://192.168.0.1', 'toggle'));
    const wifiLocation = { origin: 'http://192.168.0.1', hash: '#/wifi' };
    let wifiClicks = 0;
    const wifiToggle = { getClientRects: () => [1], click: () => { wifiClicks++; } };
    const wifiLabel = { textContent: 'Объединить 2,4 ГГц и 5 ГГц', getClientRects: () => [1] };
    const wifiDocument = { querySelectorAll: () => [{
        querySelector: selector => ({
            '.v-form-item__label': wifiLabel,
            '.v-switch__item': wifiToggle,
            '.v-switch__icon': { classList: { contains: () => wifiClicks > 0 } },
        })[selector],
    }] };
    const checkWifi = () => testWifi(wifiLocation, wifiDocument, () => ({ visibility: 'visible' }));
    if (checkWifi() !== 'changed' || checkWifi() !== 'already-on' || wifiClicks !== 1) {
        fail('Wi-Fi merge validation failed.');
    }
    print('Проверка Windows-обвязки и общего сценария прошла.');
} else {
    main().catch(error => {
        print('Ошибка: ' + (error instanceof SyntaxError ? 'Некорректные данные запуска.' : error.message));
        process.exitCode = 1;
    });
}
