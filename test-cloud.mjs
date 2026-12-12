import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { synchronize, markDeletion, newer, update } from './cloud.mjs';

const id=randomUUID();
const fixture=name=>({version:1,name,steps:[{action:'manual',delay:0,timeout:1000}]});
const local=new Map([[id,fixture('Local')]]), other=new Map();
const a=await mkdtemp(join(tmpdir(),'router-sync-a-'));
const b=await mkdtemp(join(tmpdir(),'router-sync-b-'));
let blob,privateRepo=true;
const key=randomUUID();
async function api(path,body) {
    if(path==='user') return {login:'test'};
    if(!path.endsWith('scenarios.enc')) return {owner:{login:'test'},private:privateRepo};
    if(body) {
        assert.equal(body.sha,blob?.sha);
        blob={content:body.content,sha:randomUUID()};
    }
    if(!blob) throw Error('GitHub 404');
    return blob;
}
try {
    await synchronize(a,local,key,api);
    assert(!Buffer.from(blob.content,'base64').toString().includes('Local'));
    assert(!(await readFile(join(a,'sync.config'),'utf8')).includes(key));
    await assert.rejects(synchronize(b,other,randomUUID(),api),/Неверный/);
    await synchronize(b,other,key,api);
    assert.deepEqual(local,other);
    local.set(id,fixture('Office'));
    other.set(id,fixture('Home'));
    await synchronize(a,local,null,api);
    const result=await synchronize(b,other,null,api);
    assert.equal(result.conflicts,1);
    await synchronize(a,local,null,api);
    assert.equal(local.size,2);
    assert.deepEqual(local,other);
    local.delete(id);
    await markDeletion(a,id);
    await synchronize(a,local,null,api);
    await synchronize(b,other,null,api);
    assert(!other.has(id));
    privateRepo=false;
    await assert.rejects(synchronize(a,local,key,api),/приватном/);
    assert(!newer('v1.0.0'));
    assert(newer('v99.0.0'));
    const data=Buffer.from('sample');
    const asset={type:'file',name:'RouterMaster-Windows-x64-v99.0.0.zip',size:data.length,
        sha256:createHash('sha256').update(data).digest('hex')};
    const download=async url=>typeof url==='string'?new Response(data):
        url.pathname.endsWith('download')?Response.json({href:'https://example.org/test'}):
        Response.json({_embedded:{items:[asset,{...asset,name:asset.name.replace('99','9')}]}});
    assert.equal(await update(null,download),'v99.0.0');
    assert.equal(await update(a,download),'v99.0.0');
    assert.deepEqual(await readFile(join(a,'router-update.zip')),data);
    asset.sha256='0'.repeat(64);
    await assert.rejects(update(a,download),/сумма/);
    console.log('Sync: DPAPI, restore, conflict, password, deletion, private repo. Update: version and SHA-256 OK.');
} finally {
    for(const folder of [a,b]) await rm(folder,{recursive:true,force:true});
}
