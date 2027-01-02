// Same build for local workerd tests and the isolated Codex Sites checkout.
import { build } from 'esbuild';
import { readFile, readdir, mkdir, copyFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, extname, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const here = fileURLToPath(new URL('.',import.meta.url));
const root = resolve(here,'../..');
const out = resolve('dist');
const hosting = resolve('.openai/hosting.json');
const {version} = JSON.parse(await readFile(join(here,'package.json')));
if (!existsSync(join(here,'demo.generated.json'))) throw new Error('Run the cloud seed script with RECOLO_BIN first.');

const assets = {};
const types = new Map(Object.entries({
  '.js':'text/javascript', '.css':'text/css', '.html':'text/html', '.json':'application/json',
  '.svg':'image/svg+xml', '.woff2':'font/woff2', '.woff':'font/woff', '.ttf':'font/ttf', '.txt':'text/plain',
}));
async function add(path,file) {
  const type = types.get(extname(file)) ?? (path.endsWith('/LICENSE') ? 'text/plain' : null);
  if (!type) throw new Error('Unexpected static asset ' + file);
  let bytes = await readFile(file);
  if (path === '/index.html') bytes = Buffer.from(bytes.toString().replace('<html ','<html data-runtime="sites" '));
  if (path === '/manifest.json') bytes = Buffer.from(JSON.stringify({...JSON.parse(bytes),
    description:'Recolo · 使用 FSRS-7 的私人云端学习库'}));
  assets[path] = [type + (type.startsWith('text/') ? '; charset=utf-8' : ''),bytes.toString('base64')];
}
async function tree(prefix,dir) {
  for (const entry of (await readdir(dir,{withFileTypes:true})).sort((a,b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith('.')) continue;
    const path = prefix + '/' + entry.name, file = join(dir,entry.name);
    if (entry.isDirectory()) await tree(path,file);
    else if (entry.isFile()) await add(path,file);
    else throw new Error('Cannot bundle symbolic links');
  }
}
await tree('',join(root,'apps/web/public'));
await tree('/katex',join(root,'assets/katex'));
await add('/favicon.svg',join(root,'assets/icons/Recolo.svg'));
await add('/THIRD-PARTY-NOTICES.txt',join(here,'THIRD-PARTY-NOTICES.txt'));
const outfile = join(out,'server/index.js');
await build({
  entryPoints:[join(here,'src/worker.mjs')],bundle:true,format:'esm',platform:'browser',target:'es2022',
  minify:true,legalComments:'inline',outfile,
  // sql.js also supports Node. Exclude that fs-only branch on workerd.
  define:{__VERSION__:JSON.stringify(version),process:'undefined',__filename:'"recolo-worker.js"'},
  external:['node:fs','node:crypto'],
  plugins:[{name:'recolo-assets',setup(b) {
    b.onResolve({filter:/^recolo:assets$/},() => ({path:'assets',namespace:'inline'}));
    b.onLoad({filter:/.*/,namespace:'inline'},() => ({loader:'json',contents:JSON.stringify(assets)}));
  }}],
});
if (existsSync(hosting)) {
  await mkdir(join(out,'.openai'),{recursive:true});
  await copyFile(hosting,join(out,'.openai/hosting.json'));
}
const artifact = await readFile(outfile);
console.log(`Recolo ${version} · ${Object.keys(assets).length} assets · ${gzipSync(artifact).length} bytes gzipped`);
