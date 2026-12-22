// Explicit public runtime allowlist: never upload the repository or local data.
const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash}=require('node:crypto');
const root = path.resolve(__dirname, '..');
const target = path.join(root, '_site');
const files = ['index.html', 'app.js', 'app.css', 'shared', 'storage/supabase.mjs', 'ui', 'free', 'design',
  'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'vendor/supabase-js'];

(async () => {
  // _site is a fixed child of root; force avoids stale files in repeat packaging.
  await fs.rm(target, { recursive: true, force: true });
  await fs.mkdir(target);
  await fs.mkdir(path.join(target, 'storage'));
  for (const file of files) {
    await fs.cp(path.join(root, file), path.join(target, file), {
      recursive: true,
      filter: source => !/\.(?:md|py)$/.test(source),
    });
  }
  // One content-derived version for all relative executable/style references.
  // Same resolved module has the same URL regardless of which module imports it.
  const runtime=(await fs.readdir(target,{recursive:true,withFileTypes:true}))
    .filter(x=>x.isFile())
    .map(x=>path.relative(target,path.join(x.parentPath,x.name)))
    .filter(x=>!x.startsWith('vendor'+path.sep)&&/\.(?:js|mjs|css|html)$/.test(x)).sort();
  const hash=createHash('sha256');
  for(const file of runtime)hash.update(file+'\0').update(await fs.readFile(path.join(target,file)));
  const version=hash.digest('hex').slice(0,16), known=new Set(runtime);
  for(const file of runtime){
    if(!/\.(?:js|mjs|html)$/.test(file))continue;
    const dest=path.join(target,file), original=await fs.readFile(dest,'utf8');
    // Match quoted references only, and only if they resolve to a packaged asset.
    const updated=original.replace(/(["'])([.\w][.\w/\-]*\.(?:mjs|js|css))(?:\?v=[\w.-]+)?\1/g,(match,quote,ref)=>{
      if(!known.has(path.normalize(path.join(path.dirname(file),ref))))return match;
      return quote+ref+'?v='+version+quote;
    });
    if(updated!==original)await fs.writeFile(dest,updated);
  }
  await fs.writeFile(path.join(target, '.nojekyll'), '');
})().catch(error => { console.error(error); process.exitCode = 1; });
