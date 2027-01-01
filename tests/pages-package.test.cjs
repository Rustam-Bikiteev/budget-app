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
  for(const [file,ref] of [['app.js','shared/core.js'],['app.js','ui/amount-pad.mjs'],
    ['app.js','ui/entry-writes.mjs'],['shared/core.js','period-state.mjs'],
    ['ui/entry-writes.mjs','shared/period-state.mjs'],['ui/amount-pad.mjs','shared/period-state.mjs'],
    ['ui/forecast-view.mjs','amount-pad.mjs'],['ui/amount-fields.mjs','amount-pad.mjs'],
    ['ui/lilac.js','amount-pad.mjs'],['ui/lilac.js','app.js'],['ui/family.mjs','shared/core.js'],['storage/supabase.mjs','shared/forecast.mjs'],['ui/lilac.js','cashback.mjs'],['ui/cashback.mjs','shared/cashback.mjs']])
    assert.ok(read(file).includes(ref+'?v='+version),file);
  assert.ok(html.includes('ui/pots.css?v='+version));
  assert.ok(html.includes('ui/cashback.css?v='+version));
  assert.ok(html.includes('createCashbackStore'));
  assert.ok(read('design/preview.js').includes('./demo.js?v='+version));
});
