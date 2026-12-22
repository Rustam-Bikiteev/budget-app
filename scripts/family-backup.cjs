// Offline utility. No production writes, keys or credentials in the repository.
// Usage: node scripts/family-backup.cjs seal <snapshot.json> <key-file> <archive>
//        node scripts/family-backup.cjs verify <archive> <key-file>
const fs=require('node:fs/promises');
const {randomBytes,createCipheriv,createDecipheriv}=require('node:crypto');
const {gzipSync,gunzipSync}=require('node:zlib');
const assert=require('node:assert/strict');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const migrations=require('../supabase/migration-order.json');
const root=path.resolve(__dirname,'..');
// Parent rows first. Explicit allowlist excludes auth, raw keys and invite tokens.
const tables=['public.households','public.household_members','public.months','public.entries','public.backlog',
  'budget_private.requests','budget_dot_write.receipts','budget_dot_actions.receipts',
  'budget_pots_private.cutovers','budget_pots_private.goals','budget_pots_private.contribution_totals',
  'budget_pots_private.contributions','budget_pots_private.fundings','budget_pots_private.legacy_reserves',
  'budget_pots_private.sprint_plans','budget_pots_private.funding_requests','budget_pots_private.contribution_requests',
  'budget_pots_private.goal_requests','budget_forecast_private.plans','budget_forecast_private.sprints','budget_forecast_private.receipts'];
const query=()=>`WITH family AS (SELECT household_id FROM budget_dot_read.binding)
SELECT jsonb_build_object('format',1,'created_at',statement_timestamp(),'tables',jsonb_build_object(${tables.map(table=>`'${table}',(SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) FROM ${table} t WHERE t.${table==='public.households'?'id':'household_id'}=(SELECT household_id FROM family))`).join(',')})) AS backup;`;
const magic=Buffer.from('BUDGET1');
function seal(snapshot,key){
  const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,nonce);
  cipher.setAAD(magic);
  const bytes=Buffer.concat([cipher.update(gzipSync(Buffer.from(JSON.stringify(snapshot)))),cipher.final()]);
  return Buffer.concat([magic,nonce,cipher.getAuthTag(),bytes]);
}
function unseal(bytes,key){
  assert.ok(bytes.subarray(0,magic.length).equals(magic));
  const nonce=bytes.subarray(7,19),tag=bytes.subarray(19,35);
  const decipher=createDecipheriv('aes-256-gcm',key,nonce);
  decipher.setAAD(magic);decipher.setAuthTag(tag);
  return JSON.parse(gunzipSync(Buffer.concat([decipher.update(bytes.subarray(35)),decipher.final()])));
}
async function verify(snapshot){
  assert.equal(snapshot.format,1);
  assert.deepEqual(Object.keys(snapshot.tables).sort(),[...tables].sort());
  assert.equal(snapshot.tables['public.households'].length,1);
  const family=snapshot.tables['public.households'][0].id;
  for(const name of tables)for(const row of snapshot.tables[name])
    assert.equal(name==='public.households'?row.id:row.household_id,family);
  const db=new PGlite();
  try{
    await db.exec(await fs.readFile(path.join(root,'tests/fixtures/budget-auth.sql'),'utf8'));
    await db.exec('CREATE ROLE service_role NOLOGIN');
    for(const f of migrations)await db.exec(await fs.readFile(path.join(root,f),'utf8'));
    for(const id of new Set([...snapshot.tables['public.household_members'],...snapshot.tables['budget_private.requests']].map(r=>r.user_id)))
      await db.query('INSERT INTO auth.users(id) VALUES($1) ON CONFLICT DO NOTHING',[id]);
    for(const table of tables){
      const rows=snapshot.tables[table];
      if(rows.length)await db.query(`INSERT INTO ${table} SELECT * FROM jsonb_populate_recordset(NULL::${table},$1::jsonb)`,[JSON.stringify(rows)]);
      const check=(await db.query(`SELECT count(*)::int n FROM ${table}`)).rows[0].n;
      assert.equal(check,rows.length,table);
      const equal=(await db.query(`SELECT NOT EXISTS ((SELECT to_jsonb(t) FROM ${table} t EXCEPT ALL SELECT value FROM jsonb_array_elements($1::jsonb)) UNION ALL (SELECT value FROM jsonb_array_elements($1::jsonb) EXCEPT ALL SELECT to_jsonb(t) FROM ${table} t)) AS same`,[JSON.stringify(rows)])).rows[0].same;
      assert.equal(equal,true,table);
    }
    return Object.fromEntries(tables.map(t=>[t,snapshot.tables[t].length]));
  }finally{await db.close();}
}
async function main(){
  const [action,input,keyFile,output]=process.argv.slice(2);
  if(action==='query'){process.stdout.write(query());return;}
  if(!['seal','verify'].includes(action))throw new Error('Unsupported action');
  const key=await fs.readFile(keyFile);assert.equal(key.length,32);
  if(action==='seal'){
    const snapshot=JSON.parse(await fs.readFile(input,'utf8'));
    const bytes=seal(snapshot,key);
    const counts=await verify(unseal(bytes,key));
    await fs.writeFile(output,bytes,{mode:0o600,flag:'wx'});
    console.log(JSON.stringify({verified:true,counts,bytes:bytes.length}));
  }else console.log(JSON.stringify({verified:true,counts:await verify(unseal(await fs.readFile(input),key))}));
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={tables,query,seal,unseal,verify};
