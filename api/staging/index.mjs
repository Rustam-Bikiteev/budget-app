import { createBudgetApi } from '../budget-v1.mjs';
import { createPostgrestStore } from '../postgrest.mjs';
import { setup, setupAllowed } from './setup.mjs';

// Explicitly pinned to the separate staging project. Never mount on Budget prod.
const ref = 'sadnicgqirsyinzaaoea';
const url = `https://${ref}.supabase.co`;
const configured = new URL(Deno.env.get('SUPABASE_URL') ?? 'https://invalid.invalid');
if (configured.origin !== url ||
    !Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || !Deno.env.get('SUPABASE_ANON_KEY'))
  throw new Error('test project configuration required');

const noStore = { 'Cache-Control':'no-store' };
const json = (body,status=200) => Response.json(body,{status,headers:noStore});
const secret = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const publishableKey = Deno.env.get('SUPABASE_ANON_KEY');
const data = async (path, { method='GET', key=secret, token=key, body }={}) => {
  const response = await fetch(url+path,{method,redirect:'error',
    headers:{apikey:key,Authorization:'Bearer '+token,'Content-Type':'application/json'},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  if (!response.ok) throw new Error('upstream '+response.status+' '+path.split('?')[0]);
  const result = await response.text();
  return result ? JSON.parse(result) : null;
};
const grantTable = '/rest/v1/budget_api_stage_grants';
const hash = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),
  n=>n.toString(16).padStart(2,'0')).join('');
const keyOf = request => /^Bearer ([0-9a-f]{64})$/.exec(request.headers.get('authorization')??'')?.[1];

const api = createBudgetApi({timeZone:'Europe/Kaliningrad',authenticate:async request=>{
  const key = keyOf(request);
  if (!key) return null;
  const digest = await hash(key);
  const [grant] = await data(grantTable+`?digest=eq.${digest}&select=household_id,can_purchase,can_edit_amounts,user_session,expires_at`);
  if (!grant || Date.parse(grant.expires_at) <= Date.now()) return null;
  const scopes=['read'];
  if (grant.can_purchase) scopes.push('purchase');
  if (grant.can_edit_amounts) scopes.push('amounts');
  return {householdId:grant.household_id,scopes,
    db:createPostgrestStore({url,publishableKey,userAccessToken:grant.user_session})};
}});

Deno.serve(async request=>{
  const target=new URL(request.url);
  // Edge gateway normally passes /budget-api-stage/...; accept direct /v1 too.
  target.pathname=target.pathname.replace(/^\/(?:functions\/v1\/)?budget-api-stage(?=\/|$)/,'');
  try {
    if (Number(request.headers.get('content-length')??0)>65536) return json({error:'too_large'},413);
    if (target.pathname==='/setup' && request.method==='POST') {
      const key=keyOf(request);
      if (!key || !setupAllowed(await hash(key))) return json({error:'unauthenticated'},401);
      return json(await setup({request,data,publishableKey,grantTable,url}));
    }
    const rewritten=new Request(target,request);
    return await api(rewritten);
  } catch (error) {
    // Only the label and status from this module, never upstream response bodies.
    console.error('stage operation failed', /^upstream [0-9]{3} \/[a-z0-9/_]+$/.test(error?.message)
      ? error.message : 'internal');
    return json({error:'staging_gateway_failure'},502);
  }
});
