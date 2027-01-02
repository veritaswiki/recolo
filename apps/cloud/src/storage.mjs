import { gzipSync, gunzipSync } from 'fflate';
import { Problem, context, demoChime, freshVault, requireValue, uid } from './vault.mjs';

export const MiB = 1024 * 1024;
export const limits = {json: 4 * MiB, compressed: 1600 * 1024, media: 10 * MiB, files: 40, archive: 16 * MiB};
export const utf8 = new TextEncoder();
export const text = bytes => new TextDecoder('utf-8',{fatal:true}).decode(bytes);
export const tooLarge = () => new Problem('TOO_LARGE','超出云端容量，请使用本地版。Cloud vault limit exceeded.',413);

export async function bounded(stream, limit) {
  if (!stream) return new Uint8Array();
  const reader = stream.getReader();
  let size = 0;
  const parts = [];
  for (;;) {
    const {done,value} = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    parts.push(value);
  }
  const data = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { data.set(part,offset); offset += part.length; }
  return data;
}

export async function hash(data) {
  const digest = await crypto.subtle.digest('SHA-256',data);
  return Array.from(new Uint8Array(digest),x => x.toString(16).padStart(2,'0')).join('');
}

function encode(v) {
  const bytes = utf8.encode(JSON.stringify(v));
  if (bytes.length > limits.json || v.files.length > limits.files ||
      v.files.reduce((sum,f) => sum + f.bytes,0) > limits.media) throw tooLarge();
  const data = gzipSync(bytes,{level:3});
  if (data.length > limits.compressed) throw tooLarge();
  return data;
}

async function open(db,owner,now,tz) {
  const query = db.prepare('SELECT revision, data FROM vaults WHERE owner = ?').bind(owner);
  let row = await query.first();
  if (!row) {
    const v = freshVault(now,tz ?? 0);
    const created = await db.prepare('INSERT OR IGNORE INTO vaults(owner,revision,data,updated_at) VALUES(?,0,?,?)')
      .bind(owner,encode(v),now).run();
    if (created.meta.changes) return {v,revision:0};
    row = await query.first();
  }
  return {v:JSON.parse(text(gunzipSync(new Uint8Array(row.data)))),revision:row.revision};
}

export async function mediaBytes(bucket, owner, file) {
  if (!file.key && file.path === 'media/chime.wav') return demoChime();
  requireValue(file.key && file.key.startsWith(encodeURIComponent(owner) + '/'),'Missing media','NOT_FOUND',404);
  const data = await bucket.get(file.key);
  requireValue(data && data.size === file.bytes,'Missing media','NOT_FOUND',404);
  return new Uint8Array(await data.arrayBuffer());
}

// A write changes the row once, even when it replaces both history and media.
// Object keys are immutable and never reused. Remove old objects only after
// committing the new references. Never roll back an ambiguous DB error.
export async function transact(env, owner, tz, mutate, action) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const now = Date.now();
    const {v,revision} = await open(env.DB,owner,now,tz);
    const ctx = context(v,now,tz);
    const oldKeys = v.files.map(f => f.key).filter(Boolean);
    const uploads = [];
    const io = {
      read:file => mediaBytes(env.BUCKET,owner,file),
      add(path,bytes,sha256) {
        const key = encodeURIComponent(owner) + '/' + uid();
        uploads.push({key,bytes});
        v.files.push({path,key,bytes:bytes.length,sha256});
      },
    };
    const result = await action(ctx,io,revision);
    if (!mutate) return {result,revision};
    v.lastMutation = ctx.stamp;
    if (ctx.stamp > v.snapshot.meta.hlc_last_ms) v.snapshot.meta.hlc_last_counter = 0;
    v.snapshot.meta.hlc_last_ms = Math.max(ctx.stamp,v.snapshot.meta.hlc_last_ms);
    if (v.prefs.follow_system_zone && tz != null) v.prefs.tz_offset_s = tz;
    const data = encode(v);
    const discard = async keys => {
      if (keys.length) await env.BUCKET.delete(keys).catch(() => console.warn('Media cleanup deferred'));
    };
    try {
      for (const file of uploads) await env.BUCKET.put(file.key,file.bytes);
    } catch (e) {
      await discard(uploads.map(u => u.key));
      throw e;
    }
    const saved = await env.DB.prepare('UPDATE vaults SET data = ?, revision = revision + 1, updated_at = ? WHERE owner = ? AND revision = ?')
      .bind(data,now,owner,revision).run();
    if (saved.meta.changes) {
      const kept = new Set(v.files.map(f => f.key));
      await discard(oldKeys.filter(key => !kept.has(key)));
      return {result,revision:revision+1};
    }
    await discard(uploads.map(u => u.key));
    // Never overwrite a concurrent commit by replaying a whole-vault restore.
    if (mutate === 'replace') break;
  }
  throw new Problem('CONFLICT','学习库已更新，请重试。The vault has changed. Retry your action.',409);
}
