import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const fail = message => { throw new Error(message); };
export function findChrome() {
    const chromePath = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
        .filter(Boolean).map(dir => join(dir, 'Google', 'Chrome', 'Application', 'chrome.exe')).find(existsSync);
    if (!chromePath) fail('Google Chrome не найден. Установи Chrome и запусти мастер снова.');
    return chromePath;
}

export const validGateway = ip => /^(192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/.test(ip)
    && ip.split('.').every(octet => String(Number(octet)) === octet && Number(octet) <= 255);

export async function until(operation, message, attempts = 30) {
    for (let attempt = 0; attempt < attempts; attempt++) {
        const result = await operation();
        if (result) return result;
        await sleep(500);
    }
    fail(message);
}

export async function connect(url) {
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true });
        socket.addEventListener('error', reject, { once: true });
    });
    let sequence = 0;
    return {
        close: () => socket.close(),
        onClose: callback => socket.addEventListener('close', callback, {once:true}),
        listen(callback) {
            socket.addEventListener('message', e => {
                const event = JSON.parse(e.data);
                if (event.method) callback(event);
            });
        },
        call(method, params = {}) {
            const id = ++sequence;
            return new Promise((resolve, reject) => {
                const cleanup = () => {
                    clearTimeout(timer);
                    socket.removeEventListener('message', receive);
                };
                const receive = event => {
                    const response = JSON.parse(event.data);
                    if (response.id !== id) return;
                    cleanup();
                    if (response.error) reject(new Error('Chrome не выполнил команду.'));
                    else resolve(response.result);
                };
                const timer = setTimeout(() => {
                    cleanup();
                    reject(new Error('Окно Chrome перестало отвечать.'));
                }, 5000);
                socket.addEventListener('message', receive);
                socket.send(JSON.stringify({ id, method, params }));
            });
        },
    };
}

