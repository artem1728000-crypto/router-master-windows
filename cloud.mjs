import { spawn } from 'node:child_process';
import { createHash, randomBytes, scryptSync, createCipheriv, createDecipheriv } from 'node:crypto';
import { writeFile, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { validate } from './scenario.mjs';

export const version='1.4.0';
export const disk='https://disk.yandex.ru/d/zhfI23icB0P3lQ';
export const repository='artem1728000-crypto/router-master-windows';
const repo='router-master-scenarios';
const hash=data=>createHash('sha256').update(data).digest('hex');
const digest=s=>hash(JSON.stringify(s));
const idPattern=/^[a-f0-9-]{36}$/;

function execute(program,args,input='') {
    return new Promise((resolve,reject)=>{
        const proc=spawn(program,args,{windowsHide:true,timeout:25000,env:{...process.env,GH_PROMPT_DISABLED:'1'}});
        let output='',error='';
        proc.stdout.setEncoding('utf8').on('data',s=>output+=s);
        proc.stderr.setEncoding('utf8').on('data',s=>error+=s);
        proc.on('error',()=>reject(Error('Установи GitHub CLI и выполни gh auth login.')));
        proc.on('close',code=>{
            if(code===0) resolve(output.trim());
            else reject(Error(error.includes('HTTP 404')?'GitHub 404':'Проверь интернет, вход через gh auth login и доступ к приватному репозиторию.'));
        });
        proc.stdin.on('error',()=>{});
        proc.stdin.end(input);
    });
}

// Keep the passphrase out of command lines, repository files and Chrome storage.
export async function protect(value,decode=false) {
    const script=String.raw`
        $ErrorActionPreference='Stop'
        Add-Type -AssemblyName System.Security
        $bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd())
        $result=[Security.Cryptography.ProtectedData]::${decode?"Unprotect":"Protect"}($bytes,$null,'CurrentUser')
        [Convert]::ToBase64String($result)`;
    const output=await execute('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],
        decode?value:Buffer.from(value).toString('base64'));
    return decode?Buffer.from(output,'base64').toString():output;
}

export function encrypt(data,password) {
    const salt=randomBytes(16),iv=randomBytes(12);
    const cipher=createCipheriv('aes-256-gcm',scryptSync(password,salt,32),iv);
    return Buffer.concat([salt,iv,cipher.update(JSON.stringify(data)),cipher.final(),cipher.getAuthTag()]).toString('base64');
}
export function decrypt(content,password) {
    try {
        const bytes=Buffer.from(content,'base64');
        const cipher=createDecipheriv('aes-256-gcm',scryptSync(password,bytes.subarray(0,16),32),bytes.subarray(16,28));
        cipher.setAuthTag(bytes.subarray(-16));
        return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28,-16)),cipher.final()]).toString());
    } catch {throw Error('Неверный пароль синхронизации или повреждён архив. Данные не изменены.');}
}

export function merge(local,remote,base,deleted) {
    const merged={},conflicts=[];
    for(const id of new Set([...Object.keys(local),...Object.keys(remote),...deleted])) {
        if(!idPattern.test(id)) throw Error('Некорректный идентификатор сценария.');
        const a=local[id] || null, b=remote[id]?validate(remote[id]):null;
        const changedHere=a?digest(a)!==base[id]:deleted.includes(id);
        const changedThere=Object.hasOwn(remote,id) && digest(b)!==base[id];
        if(!Object.hasOwn(remote,id) && a) {merged[id]=a;continue;}
        if(changedHere && changedThere && digest(a)!==digest(b)) {
            // Never discard edits in favour of a deletion.
            merged[id]=b||a;
            if(a && b) {
                const copy=digest([id,a]).slice(0,36);
                merged[copy]={...a,name:a.name.slice(0,65)+' (копия)'};
            }
            conflicts.push(id);
        } else merged[id]=changedHere?a:b;
    }
    return {merged,conflicts};
}

async function atomic(file,text) {
    const tmp=file+'.'+randomBytes(8).toString('hex')+'.tmp';
    await writeFile(tmp,text,{flag:'wx'});
    await rename(tmp,file);
}

const api=(path,body)=>execute('gh.exe',['api','--hostname','github.com',path,...(body?['-X','PUT','--input','-']:[])],
    body?JSON.stringify(body):'').then(JSON.parse);
export async function synchronize(folder,library,password,request=api) {
    const config=join(folder,'sync.config');
    const saved=await readFile(config,'utf8').then(JSON.parse,e=>{if(e.code!=='ENOENT') throw e;return {};});
    const owner=(await request('user')).login;
    if(saved.owner && saved.owner!==owner) throw Error('В GitHub выбран другой аккаунт. Сначала отключи синхронизацию.');
    const path='repos/'+owner+'/'+repo;
    const info=await request(path).catch(e=>{
        if(e.message==='GitHub 404') throw Error('Создай приватный репозиторий router-master-scenarios с README в своём GitHub.');
        throw e;
    });
    if(!info.private || info.owner.login!==owner) throw Error('Синхронизация разрешена только в своём приватном репозитории.');
    const secret=password||await protect(saved.secret,true);
    const file=path+'/contents/scenarios.enc';
    const blob=await request(file).catch(e=>{if(e.message!=='GitHub 404') throw e;return null;});
    if(!blob && saved.secret) throw Error('Облачный файл исчез. Проверь репозиторий перед повторным подключением.');
    if(blob && !blob.content) throw Error('Не удалось прочитать облачный файл.');
    const remote=blob?decrypt(Buffer.from(blob.content,'base64').toString(),secret):{};
    const local=Object.fromEntries(library);
    const {merged,conflicts}=merge(local,remote,saved.base||{},saved.deleted||[]);
    const base=Object.fromEntries(Object.entries(merged).map(([id,s])=>[id,digest(s)]));
    const encrypted=await protect(secret);
    if(!blob || Object.keys(merged).some(id=>digest(merged[id])!==digest(remote[id]??null) || !Object.hasOwn(remote,id))) {
        const content=Buffer.from(encrypt(merged,secret)).toString('base64');
        if(content.length>1300000) throw Error('Архив слишком большой для синхронизации.');
        await request(file,{message:'Sync Router Master',content,sha:blob?.sha});
    }
    for(const [id,value] of Object.entries(merged)) {
        if(digest(local[id]||null)===digest(value)) continue;
        const target=join(folder,id+'.json');
        if(value) {
            await atomic(target,JSON.stringify(value,null,2));
            library.set(id,value);
        } else {
            await rm(target,{force:true});
            library.delete(id);
        }
    }
    await atomic(config,JSON.stringify({owner,secret:encrypted,base}));
    return {owner,conflicts:conflicts.length};
}

export async function markDeletion(folder,id) {
    const file=join(folder,'sync.config');
    const config=JSON.parse(await readFile(file,'utf8'));
    config.deleted=[...new Set([...(config.deleted||[]),id])];
    await atomic(file,JSON.stringify(config));
}

export function newer(tag) {
    if(!/^v\d+\.\d+\.\d+$/.test(tag)) return false;
    const current=version.split('.').map(Number);
    for(const [i,num] of tag.slice(1).split('.').map(Number).entries()) {
        if(num!==current[i]) return num>current[i];
    }
    return false;
}

async function diskRequest(suffix,params,download) {
    const url=new URL('https://cloud-api.yandex.net/v1/disk/public/resources'+suffix);
    url.search=new URLSearchParams({public_key:disk,...params});
    const response=await download(url,{signal:AbortSignal.timeout(15000)});
    if(!response.ok) throw Error('Яндекс Диск не вернул данные. Проверь доступ к папке сборок.');
    return response.json();
}

export async function update(dir,download=fetch) {
    const folder=await diskRequest('',{limit:1000},download);
    const assets=folder._embedded.items.filter(a=>a.type==='file'&&/^RouterMaster-Windows-x64-v\d+\.\d+\.\d+\.zip$/.test(a.name));
    if(!assets.length) throw Error('На Яндекс Диске пока нет сборок.');
    const asset=assets.sort((a,b)=>b.name.localeCompare(a.name,'en',{numeric:true}))[0];
    const tag=asset.name.slice('RouterMaster-Windows-x64-'.length,-4);
    if(!newer(tag)) return null;
    if(!dir) return tag;
    if(!/^[a-f0-9]{64}$/i.test(asset.sha256)||asset.size>120000000)
        throw Error('Не удалось проверить сведения об архиве.');
    const {href}=await diskRequest('/download',{path:'/'+asset.name},download);
    if(new URL(href).protocol!=='https:') throw Error('Некорректная ссылка на архив.');
    const zip=await download(href,{signal:AbortSignal.timeout(120000)});
    if(!zip.ok) throw Error('Не удалось получить архив с Яндекс Диска.');
    const bytes=Buffer.from(await zip.arrayBuffer());
    if(bytes.length!==asset.size || hash(bytes)!==asset.sha256.toLowerCase()) throw Error('Контрольная сумма обновления не совпала.');
    await atomic(join(dir,'router-update.zip'),bytes);
    return tag;
}
