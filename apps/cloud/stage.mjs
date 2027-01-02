// Copy only the deployable source to a separately registered, private Sites
// checkout. Never copy the source repository, arbitrary vaults, or user data.
import { readFile, writeFile, mkdir, lstat, readdir, copyFile, realpath } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../',import.meta.url));
const target = await realpath(process.argv[2] || '');
if (target === resolve(root) || !(await lstat(join(target,'.git'))).isDirectory()) {
  throw new Error('Pass the separate Sites source checkout as the first argument');
}
const manifest = join(target,'.openai/hosting.json');
const hosting = JSON.parse(await readFile(manifest,'utf8'));
if (!hosting.project_id || hosting.static || (hosting.d1 && hosting.d1 !== 'DB') || (hosting.r2 && hosting.r2 !== 'BUCKET')) {
  throw new Error('Expected a registered Recolo Worker with DB and BUCKET bindings');
}

async function copy(path,destination=path) {
  const from = join(root,path);
  const to = join(target,destination);
  const entry = await lstat(from);
  if (entry.isDirectory()) {
    for (const name of await readdir(from)) {
      if (name.startsWith('.')) continue;
      await copy(join(path,name),join(destination,name));
    }
    return;
  }
  if (!entry.isFile() || !/(\.(mjs|js|css|html|json|sql|svg|woff2|txt)|LICENSE)$/.test(path)) {
    throw new Error('Unexpected source file ' + path);
  }
  await mkdir(dirname(to),{recursive:true});
  if (await realpath(dirname(to)) !== dirname(to) || (await lstat(to).catch(()=>null))?.isSymbolicLink()) {
    throw new Error('Refusing to follow a destination link');
  }
  await copyFile(from,to);
}
for (const path of [
  'LICENSE','apps/cloud/THIRD-PARTY-NOTICES.txt','apps/cloud/package.json','apps/cloud/package-lock.json','apps/cloud/build.mjs',
  'apps/cloud/src','apps/cloud/demo.generated.json','apps/web/gateway-policy.mjs','apps/web/public',
  'assets/katex','assets/icons/Recolo.svg',
]) await copy(path);
await copy('apps/cloud/drizzle','drizzle');
await writeFile(manifest,JSON.stringify({...hosting,d1:'DB',r2:'BUCKET'},null,2)+'\n');
await writeFile(join(target,'.gitignore'),'node_modules/\ndist/\n.sites-runtime/\n.wrangler/\n');
console.log('Staged Worker, client, synthetic demo and schema. Build with node apps/cloud/build.mjs.');
