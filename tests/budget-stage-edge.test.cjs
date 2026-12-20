const { test } = require('node:test');
const assert = require('node:assert/strict');

test('staging gateway is pinned, refuses setup, and uses an ordinary user for Budget reads', async t=>{
  const originalFetch = global.fetch;
  let handler;
  let origin = 'https://other.invalid';
  global.Deno = { env:{get:key=>({SUPABASE_URL:origin,SUPABASE_ANON_KEY:'test-publishable',
    SUPABASE_SERVICE_ROLE_KEY:'stage-db-provisioner'})[key]}, serve:callback=>{handler=callback;} };
  t.after(()=>{global.fetch=originalFetch; delete global.Deno;});
  await assert.rejects(import('../api/staging/index.mjs?wrong'),/test project configuration required/);
  origin = 'https://sadnicgqirsyinzaaoea.supabase.co';
  await import('../api/staging/index.mjs');
  const request = (path, method, token) => handler(new Request(origin+'/functions/v1/budget-api-stage'+path,
    {method,headers:token?{Authorization:'Bearer '+token}:{}}));
  const household = '00000000-0000-0000-0000-000000000001';
  const calls = [];
  let expires_at = new Date(Date.now()+60_000).toISOString();
  global.fetch = async (target, options)=>{
    const {pathname} = new URL(target);
    calls.push(pathname);
    if (pathname==='/rest/v1/budget_api_stage_grants') {
      assert.equal(options.headers.Authorization,'Bearer stage-db-provisioner');
      return Response.json([{household_id:household,can_purchase:false,user_session:'synthetic-user',expires_at}]);
    }
    assert.equal(pathname,'/rest/v1/months');
    assert.equal(options.headers.Authorization,'Bearer synthetic-user');
    assert.equal(new URL(target).searchParams.get('household_id'),'eq.'+household);
    return Response.json([]);
  };
  const path = '/v1/households/'+household+'/periods';
  const probe = 'f'.repeat(64);
  assert.equal((await request('/setup','POST',probe)).status,401);
  assert.equal((await request(path,'GET')).status,401);
  assert.deepEqual(calls,[]);
  assert.equal((await request(path,'GET',probe)).status,200);
  assert.deepEqual(calls,['/rest/v1/budget_api_stage_grants','/rest/v1/months']);
  expires_at=new Date(0).toISOString();
  assert.equal((await request(path,'GET',probe)).status,401);
  assert.equal(calls.length,3);
});
