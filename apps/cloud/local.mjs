// Loopback-only, ephemeral integration harness. Not bundled in the Worker.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

export async function createRuntime() {
  const mf = new Miniflare(convertV4MiniflareOptions({
    host:'127.0.0.1', port:0, cf:false, modules:true, compatibilityDate:'2026-01-01',
    scriptPath:fileURLToPath(new URL('./dist/server/index.js',import.meta.url)),
    d1Databases:['DB'], r2Buckets:['BUCKET'],
  }));
  try {
    const db = await mf.getD1Database('DB');
    const migration = await readFile(new URL('./drizzle/0000_vaults.sql',import.meta.url),'utf8');
    await db.prepare(migration).run();
    return mf;
  } catch (e) {
    await mf.dispose();
    throw e;
  }
}

async function serve(port,seed) {
  const mf = await createRuntime();
  const user = 'local-test-user';
  const server = createServer(async(req,res) => {
    try {
      const host = '127.0.0.1:' + server.address().port;
      if (req.headers.host !== host || !/^\/(?!\/)/.test(req.url)) {
        res.writeHead(403).end();
        return;
      }
      const headers = new Headers(req.headers);
      headers.delete('connection');
      headers.delete('transfer-encoding');
      headers.set('oai-authenticated-user-id',user);
      headers.set('accept-encoding','identity');
      const body = req.method === 'POST' ? req : undefined;
      const reply = await mf.dispatchFetch('http://' + host + req.url,{method:req.method,headers,body,duplex:'half'});
      const data = new Uint8Array(await reply.arrayBuffer());
      const replyHeaders = Object.fromEntries(reply.headers);
      delete replyHeaders['transfer-encoding'];
      delete replyHeaders['content-encoding'];
      if (req.method !== 'HEAD') replyHeaders['content-length'] = data.length;
      res.writeHead(reply.status,replyHeaders).end(data);
    } catch (e) {
      console.error(e);
      res.writeHead(500).end();
    }
  });
  if (seed) {
    const reply = await mf.dispatchFetch('http://localhost/api/rpc',{method:'POST',
      headers:{'oai-authenticated-user-id':user,'Content-Type':'application/json'},
      body:JSON.stringify({method:'demo.seed'})});
    if (!reply.ok) throw new Error(await reply.text());
    await reply.arrayBuffer();
  }
  server.listen(port,'127.0.0.1');
  await once(server,'listening');
  console.log('Recolo local Worker ready at http://127.0.0.1:' + server.address().port);
  const stop = async () => {
    server.close();
    server.closeAllConnections();
    await mf.dispose();
  };
  process.once('SIGINT',stop);
  process.once('SIGTERM',stop);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await serve(Number(process.env.PORT || 0),process.argv.includes('--demo'));
}
