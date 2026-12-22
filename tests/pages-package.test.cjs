const {test}=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
test('Pages package stamps the same content version across every runtime import',()=>{
  const root=join(__dirname,'..');
  execFileSync(process.execPath,['tests/package-pages.cjs'],{cwd:root});
  const read=file=>readFileSync(join(root,'_site',file),'utf8');
  const html=read('index.html');
  const version=html.match(/shared\/core\.js\?v=([a-f0-9]{16})/)[1];
  for(const [file,ref] of [['app.js','shared/core.js'],['ui/lilac.js','app.js'],['ui/family.mjs','shared/core.js'],['storage/supabase.mjs','shared/forecast.mjs']])
    assert.ok(read(file).includes(ref+'?v='+version),file);
  assert.ok(html.includes('ui/pots.css?v='+version));
  assert.ok(read('design/preview.js').includes('./demo.js?v='+version));
});
