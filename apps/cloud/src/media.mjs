import {hash} from './storage.mjs';
import {requireValue} from './vault.mjs';

const types = new Map(Object.entries({
  png:'image/png', gif:'image/gif', webp:'image/webp', jpg:'image/jpeg', jpeg:'image/jpeg', avif:'image/avif',
  mp3:'audio/mpeg', m4a:'audio/mp4', ogg:'audio/ogg', oga:'audio/ogg', opus:'audio/ogg', wav:'audio/wav',
  aac:'audio/aac', flac:'audio/flac', mp4:'video/mp4', webm:'video/webm', mov:'video/quicktime',
}));
const mime = name => types.get(name.split('.').at(-1).toLowerCase());
// Match the path equivalence used by full backups and Anki imports.
export const pathKey = path => path.normalize('NFC').toLowerCase();

export function validPath(path) {
  return typeof path === 'string' && path.length > 0 && path.length <= 240 && !/[:\\\x00-\x1f]/.test(path) &&
    path.split('/').every(part => part && part !== '..' && part !== '.');
}

export async function uploadMedia(ctx,io,name,data) {
  requireValue(data.length,'Empty media file');
  const ext = name.slice(name.lastIndexOf('.')).toLowerCase();
  requireValue(/^\.[a-z0-9]+$/.test(ext) && mime(ext),'Unsupported media format','UNSUPPORTED_MEDIA_TYPE',415);
  const stem = name.slice(0,-ext.length).replace(/[^\w.-]/g,'_').replace(/\.{2,}/g,'_').replace(/^\.+|\.+$/g,'').slice(0,80).replace(/\.+$/,'') || 'media';
  const sha256 = await hash(data);
  const files = new Map(ctx.v.files.map(f=>[pathKey(f.path),f]));
  for (const candidate of [stem+ext,stem+'-'+sha256.slice(0,16)+ext]) {
    const existing = files.get(pathKey('media/'+candidate));
    if (existing && (existing.sha256 || await hash(await io.read(existing))) !== sha256) continue;
    // Return the existing spelling so the case-sensitive media URL also works.
    const path = existing?.path ?? 'media/'+candidate;
    if (!existing) io.add(path,data,sha256);
    return {filename:path.slice(6),rel_path:path,bytes:data.length,url:'/'+path,sha256,mime:mime(path),deduplicated:!!existing};
  }
  requireValue(false,'Media name conflict','CONFLICT',409);
}

export async function serveMedia(ctx,io,request,path) {
  requireValue(validPath(path),'Invalid media path','FORBIDDEN',403);
  const key = path.normalize('NFC');
  const file = ctx.v.files.find(f => f.path.normalize('NFC') === key);
  requireValue(file,'Missing media','NOT_FOUND',404);
  const headers = new Headers({
    'Content-Type':mime(path) || 'application/octet-stream',
    'Content-Security-Policy':"default-src 'none'; sandbox",
    'Accept-Ranges':'bytes',
  });
  if (!mime(path)) headers.set('Content-Disposition','attachment');
  const range = request.headers.get('Range');
  let start = 0, end = file.bytes-1;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (m) {
      start = m[1] ? Number(m[1]) : Math.max(0,file.bytes-Number(m[2]));
      if (m[1] && m[2]) end = Math.min(end,Number(m[2]));
    }
    if (!m || start > end) return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+file.bytes}});
    headers.set('Content-Range',`bytes ${start}-${end}/${file.bytes}`);
  }
  headers.set('Content-Length',end-start+1);
  const body = request.method === 'HEAD' ? null : (await io.read(file)).subarray(start,end+1);
  return new Response(body,{headers,status:range ? 206 : 200});
}
