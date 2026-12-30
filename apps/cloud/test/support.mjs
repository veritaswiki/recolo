import assert from 'node:assert/strict';
import { before, after } from 'node:test';
import { createRuntime } from '../local.mjs';

let worker;
before(async () => { worker = await createRuntime(); });
after(async () => { await worker?.dispose(); });

export function client(owner) {
  async function request(path,body,headers={},method=body===undefined ? 'GET' : 'POST') {
    return worker.dispatchFetch('https://recolo.test'+path,{
      method,body,headers:{...(owner ? {'oai-authenticated-user-id':owner} : {}),...headers},
    });
  }
  async function rpc(method,params={},status=200,headers={}) {
    const r = await request('/api/rpc',JSON.stringify({method,params}),{'Content-Type':'application/json',...headers});
    const result = await r.json();
    assert.equal(r.status,status,JSON.stringify(result).slice(0,280));
    assert.equal(result.ok,status===200);
    assert.equal(r.headers.get('cache-control'),'private, no-store');
    return result.ok ? result.result : result.error;
  }
  async function bytes(path) {
    const res = await request(path);
    assert.equal(res.status,200,path);
    return new Uint8Array(await res.arrayBuffer());
  }
  async function revision() { return (await (await request('/api/revision')).json()).revision; }
  return {rpc,request,bytes,revision};
}
