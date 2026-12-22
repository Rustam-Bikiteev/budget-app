import {annualHorizon} from '../../shared/forecast.mjs';
import { createForecastHttp } from './http.mjs';
import { createForecastStore } from './postgrest.mjs';

const appOrigin = 'https://rustam-bikiteev.github.io';
const projectOrigins = new Set([
  'https://szegeqfiitlonzlpeohx.supabase.co',
  'https://sadnicgqirsyinzaaoea.supabase.co',
]);
const routes = new Map([
  ['/v1/forecast', 'GET'],
  ['/v1/forecast/draft', 'PUT'],
  ['/v1/forecast/apply', 'POST'],
  ['/v1/forecast/template', 'PUT'],
]);
const requestHeaders = ['Authorization', 'Content-Type', 'X-Budget-Household', 'Idempotency-Key', 'apikey', 'x-client-info'];
const lowerHeaders = new Set(requestHeaders.map(header => header.toLowerCase()));
const storeErrors = new Set(['not_found','scope_denied','revision_conflict','request_mismatch',
  'draft_missing','horizon_changed','invalid_payload']);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const jwt = /^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const money = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const unavailable = () => new Error('member_forecast_upstream_unavailable');
const parseRecord = value => {
  if (!object(value) || !Number.isSafeInteger(value.revision) || value.revision < 0 ||
      ![value.active, value.draft].every(plan => plan === null || Array.isArray(plan) && plan.length >= 1 && plan.length <= 25))
    throw unavailable();
  return {revision:value.revision,active:value.active,draft:value.draft,...(value.rolling&&{rolling:value.rolling})};
};

export function createMemberForecastGateway({env,fetcher=globalThis.fetch}) {
  const projectUrl=new URL(env.get('SUPABASE_URL')??'https://invalid.invalid');
  const serverKey=env.get('SUPABASE_SERVICE_ROLE_KEY');
  const publicKey=env.get('BUDGET_PUBLISHABLE_KEY')??env.get('SUPABASE_ANON_KEY');
  if (!projectOrigins.has(projectUrl.origin) || projectUrl.href!==projectUrl.origin+'/' ||
      !serverKey || !publicKey || serverKey===publicKey) throw new TypeError('Invalid Budget server configuration');

  const endpoint = path => new URL(path, projectUrl);
  const userEndpoint=endpoint('/auth/v1/user'), memberEndpoint=endpoint('/rest/v1/rpc/budget_is_member');
  const inputEndpoint=endpoint('/rest/v1/rpc/budget_forecast_inputs');
  const privateStore=createForecastStore({projectUrl,serverKey,fetcher});
  const fetchBound = (url,options) => fetcher(url,{...options,redirect:'error',signal:AbortSignal.timeout(10000)});
  const post = (url, key, authorization, body) => fetchBound(url,{method:'POST',
    headers:{apikey:key,Authorization:authorization,'Content-Type':'application/json'},body:JSON.stringify(body)});

  async function checkMember(authorization, householdId) {
    const response=await post(memberEndpoint,publicKey,authorization,{household_id:householdId});
    if ([401,403].includes(response.status)) return false;
    if (!response.ok) throw unavailable();
    const member=await response.json();
    if (typeof member!=='boolean') throw unavailable();
    return member;
  }

  async function loadInputs(householdId) {
    const response=await post(inputEndpoint,serverKey,'Bearer '+serverKey,{p_house:householdId});
    if (!response.ok) throw unavailable();
    const data=await response.json();
    if (data?.error==='pots_not_initialized')
      throw Object.assign(new Error(),{status:409,code:'pots_not_initialized'});
    const {after,goals,baseline,legacyPlans=[],horizonCount,history=[]}=data??{};
    if (!object(after) || !Number.isInteger(after.year) || after.year<1900 || after.year>9998 ||
        !Number.isInteger(after.month) || after.month<1 || after.month>12 || ![1,2].includes(after.half) ||
        !Array.isArray(legacyPlans)||legacyPlans.length>(horizonCount??6)||legacyPlans.some(x=>!x||typeof x.start!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(x.start)||!money(x.amount)) ||
          (horizonCount!==undefined&&(horizonCount!==annualHorizon(after)||!Array.isArray(history))) ||
          !Array.isArray(goals) || typeof baseline!=='string' || !baseline || baseline.length>4096)
      throw unavailable();
    const seen=new Set();
    const clean=goals.map(goal=>{
      if (!object(goal) || !Number.isSafeInteger(goal.id) || goal.id<1 || seen.has(goal.id) ||
          typeof goal.title!=='string' || !money(goal.balance) || !money(goal.target) ||
          !(goal.due==null || typeof goal.due==='string' && /^(?:\d{4}-\d{2}-\d{2})?$/.test(goal.due)))
        throw unavailable();
      seen.add(goal.id);
      return {id:goal.id,title:goal.title,balance:goal.balance,target:goal.target,due:goal.due??''};
    });
    return {after:{year:after.year,month:after.month,half:after.half},goals:clean,baseline,legacyPlans,horizonCount,history};
  }

  return async request=>{
    const origin=request.headers.get('origin');
    const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',Vary:'Origin'};
    if (origin && origin!==appOrigin) return Response.json({error:'origin_denied'},{status:403,headers});
    if (origin===appOrigin) headers['Access-Control-Allow-Origin']=appOrigin;
    const fail=(status,error)=>Response.json({error},{status,headers});
    const url=new URL(request.url);
    const path=url.pathname.replace(/^\/(?:functions\/v1\/)?budget-member-forecast(?=\/|$)/,'');
    const method=routes.get(path);
    if (!method || url.search) return fail(404,'not_found');
    if (request.method==='OPTIONS') {
      const requested=request.headers.get('access-control-request-headers')??'';
      if (origin!==appOrigin || request.headers.get('access-control-request-method')!==method ||
          requested.split(',').some(header=>header.trim()&&!lowerHeaders.has(header.trim().toLowerCase())))
        return fail(403,'preflight_denied');
      return new Response(null,{status:204,headers:{...headers,'Access-Control-Allow-Methods':method,
        'Access-Control-Allow-Headers':requestHeaders.join(', '),
        Vary:'Origin, Access-Control-Request-Method, Access-Control-Request-Headers'}});
    }
    if (request.method!==method) return fail(404,'not_found');
    const authorization=request.headers.get('authorization')??'';
    const householdId=request.headers.get('x-budget-household')?.toLowerCase();
    if (authorization.length>8192 || !jwt.test(authorization)) return fail(401,'unauthenticated');
    if (!uuid.test(householdId??'')) return fail(400,'household_required');

    try {
      const user=await fetchBound(userEndpoint,{method:'GET',headers:{apikey:publicKey,Authorization:authorization}});
      if ([401,403].includes(user.status)) return fail(401,'unauthenticated');
      if (!user.ok || !uuid.test((await user.json())?.id??'')) throw unavailable();
      if (!await checkMember(authorization,householdId)) return fail(403,'scope_denied');

      const handle=createForecastHttp({
        authenticate:async()=>({householdId,scopes:['read','forecast:draft','forecast:apply']}),
        loadInputs,
        store:async args=>{
          // Recheck after validating the draft, before starting its private mutation.
          if (['draft','apply','template'].includes(args.operation) && !await checkMember(authorization,householdId))
            return {error:'scope_denied'};
          const result=await privateStore(args);
          if (result.error) {
            if (!storeErrors.has(result.error)) throw unavailable();
            return {error:result.error};
          }
          if (result.replay) return {replay:parseRecord(result.replay)};
          if (args.operation==='receipt') return result.record ? {record:parseRecord(result.record)} : {};
          return parseRecord(result);
        },
      });
      url.pathname=path;
      const response=await handle(new Request(url,request));
      return new Response(response.body,{status:response.status,headers:{'Content-Type':'application/json',...headers}});
    } catch {
      return fail(502,'upstream_failure');
    }
  };
}

if (import.meta.main) Deno.serve(createMemberForecastGateway({env:Deno.env}));
