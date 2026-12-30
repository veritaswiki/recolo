import { isWebMethod, isMutatingMethod } from '../../web/gateway-policy.mjs';
import { dispatch } from './rpc.mjs';
import { Problem, requireValue } from './vault.mjs';
import { bounded, limits, text, transact } from './storage.mjs';
import { serveMedia, uploadMedia } from './media.mjs';
import { downloadBackup, restoreBackup } from './backup.mjs';
import { downloadApkg, importApkg } from './anki.mjs';
import assets from 'recolo:assets';

const csp = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "base-uri 'none'",
  "object-src 'none'", "form-action 'self'", "img-src 'self' data: blob:", "media-src 'self' blob:",
].join('; ');
const routes = new Set(['/','/decks','/browser','/editor','/review','/statistics','/settings']);

function parse(body) {
  try { return JSON.parse(text(body)); }
  catch { throw new Problem('INVALID_JSON','Invalid JSON request'); }
}
function decode(s) {
  try { return decodeURIComponent(s); }
  catch { throw new Problem('INVALID_PATH','Invalid filename'); }
}

function sameOrigin(request,url) {
  const origin = request.headers.get('origin');
  const site = request.headers.get('sec-fetch-site');
  requireValue((!origin || origin === url.origin) && (!site || site === 'same-origin' || site === 'none'),
    'Cross-origin request rejected','FORBIDDEN',403);
}

async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const get = ['GET','HEAD'].includes(request.method);
  if (get && !path.startsWith('/api/') && !path.startsWith('/media/')) {
    const entry = assets[routes.has(path) ? '/index.html' : path];
    requireValue(entry,'Page not found','NOT_FOUND',404);
    const [type,encoded] = entry;
    return new Response(Uint8Array.from(atob(encoded),c => c.charCodeAt(0)),{headers:{
      'Content-Type':type, 'Content-Security-Policy':csp, 'Cache-Control':'private, no-cache',
    }});
  }
  sameOrigin(request,url);
  if (get && path === '/api/health') {
    await env.DB.prepare('SELECT revision FROM vaults WHERE 0').first();
    requireValue(env.BUCKET,'Missing media storage','UNAVAILABLE',503);
    return Response.json({ok:true,version:__VERSION__,auth_required:true,core:{status:'running',runtime:'sites',scheduler:'fsrs7'}});
  }
  // Sites authenticates visitors. Service-level access provides no owner.
  const owner = request.headers.get('oai-authenticated-user-id');
  requireValue(owner,'请登录后使用学习库。Sign in to access your vault.','UNAUTHENTICATED',401);
  const zone = request.headers.get('X-Recolo-Zone');
  const tz = zone && /^-?\d{1,5}$/.test(zone) && Math.abs(+zone) <= 86400 ? +zone : null;
  if (get && path === '/api/revision') {
    const row = await env.DB.prepare('SELECT revision FROM vaults WHERE owner = ?').bind(owner).first();
    return Response.json({ok:true,revision:row?.revision ?? 0});
  }
  const start = Date.now();
  const run = async (mutate,action) => {
    const {result,revision} = await transact(env,owner,tz,mutate,action);
    const res = result instanceof Response ? result : Response.json({ok:true,result});
    res.headers.set('X-Recolo-Revision',revision);
    res.headers.set('X-Recolo-Core-Ms',Date.now()-start);
    if (mutate) res.headers.set('X-Recolo-Changed','1');
    return res;
  };
  if (get) {
    if (path.startsWith('/media/')) return run(false,(ctx,io) => serveMedia(ctx,io,request,decode(path.slice(1))));
    if (path === '/api/download/backup') return run(false,downloadBackup);
    if (path === '/api/download/apkg') return run(false,(ctx,io) => downloadApkg(ctx,io,url.searchParams.get('deck_prefix') || ''));
  } else if (request.method === 'POST') {
    if (path === '/api/rpc') {
      requireValue(/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')),'Expected JSON','INVALID_CONTENT_TYPE',415);
      const message = parse(await bounded(request.body,512 * 1024));
      requireValue(isWebMethod(message?.method),'Method not allowed','METHOD_NOT_ALLOWED',403);
      const {method,params:p = {}} = message;
      requireValue(p && typeof p === 'object' && !Array.isArray(p));
      return run(isMutatingMethod(method,p),ctx => dispatch(ctx,method,p));
    }
    if (path === '/api/upload/media') {
      const name = decode(request.headers.get('X-Filename') || '');
      const bytes = await bounded(request.body,limits.media);
      return run(true,(ctx,io) => uploadMedia(ctx,io,name,bytes));
    }
    if (path === '/api/upload/backup') {
      const data = await bounded(request.body?.pipeThrough(new DecompressionStream('gzip')),limits.archive)
        .catch(e => { throw e instanceof Problem ? e : new Problem('INVALID_BACKUP','Expected a Recolo .tar.gz backup'); });
      const expected = request.headers.get('X-Recolo-Revision');
      return run('replace',(ctx,io,revision) => {
        requireValue(expected == null || String(revision) === expected,'Vault changed. Reload before restoring.','CONFLICT',409);
        return restoreBackup(ctx,io,data);
      });
    }
    if (path === '/api/upload/apkg') {
      const data = await bounded(request.body,limits.archive);
      return run(true,(ctx,io) => importApkg(ctx,io,data));
    }
  }
  throw new Problem('NOT_FOUND','Endpoint unavailable',404);
}

export default {
  async fetch(request,env) {
    let response;
    try {
      response = await handle(request,env);
    } catch (err) {
      const known = err instanceof Problem;
      if (!known) console.error('Recolo request failed',err.name,err.stack?.split('\n')[1]);
      const error = known ? {code:err.code,message:err.message} :
        {code:'SERVER_ERROR',message:'云端操作失败，请重试。Cloud operation failed.'};
      response = Response.json({ok:false,error},{status:known ? err.status : 500});
    }
    if (!response.headers.has('Cache-Control')) response.headers.set('Cache-Control','private, no-store');
    response.headers.set('X-Content-Type-Options','nosniff');
    response.headers.set('Referrer-Policy','no-referrer');
    response.headers.set('Cross-Origin-Resource-Policy','same-origin');
    if (request.method === 'HEAD') return new Response(null,{status:response.status,headers:response.headers});
    return response;
  },
};
