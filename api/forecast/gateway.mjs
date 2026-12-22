import {parseForecastInputs,parseForecastRecord} from '../../shared/forecast.mjs';
import { createForecastHttp } from './http.mjs';
import { createForecastStore } from './postgrest.mjs';
import { createPotsFundingHttp } from '../pots/funding-http.mjs';

const origins = new Set([
  'https://szegeqfiitlonzlpeohx.supabase.co',
  'https://sadnicgqirsyinzaaoea.supabase.co',
]);
const scopes = new Set(['read', 'forecast:draft', 'forecast:apply', 'pots:fund', 'pots:contribute', 'pots:manage', 'pots:balance']);
const storeErrors = new Set(['not_found','scope_denied','revision_conflict','request_mismatch',
  'draft_missing','horizon_changed','invalid_payload']);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const unavailable = () => new Error('forecast_upstream_unavailable');
const noStore = {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const notFound = () => Response.json({error:'not_found'},{status:404,headers:noStore});

export function createForecastGateway({env,fetcher=globalThis.fetch}) {
  const projectUrl = new URL(env.get('SUPABASE_URL') ?? 'https://invalid.invalid');
  const serverKey = env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!origins.has(projectUrl.origin) || projectUrl.href !== projectUrl.origin+'/' || !serverKey)
    throw new TypeError('Invalid Budget server configuration');

  const authorizationEndpoint = new URL('/rest/v1/rpc/budget_forecast_authorize',projectUrl);
  const inputsEndpoint = new URL('/rest/v1/rpc/budget_forecast_inputs',projectUrl);
  const call = async (endpoint,body) => {
    const response=await fetcher(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{apikey:serverKey,Authorization:'Bearer '+serverKey,'Content-Type':'application/json'},
      body:JSON.stringify(body)});
    if (!response.ok) throw unavailable();
    return response.json();
  };

  const remoteStore=createForecastStore({projectUrl,serverKey,fetcher});
  const authenticate=async request => {
      const token=/^Bearer ([0-9a-f]{64})$/.exec(request.headers.get('authorization')??'')?.[1];
      if (!token) return null;
      const sum=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token));
      const digest=Array.from(new Uint8Array(sum),b=>b.toString(16).padStart(2,'0')).join('');
      const grant=await call(authorizationEndpoint,{p_digest:digest});
      if (grant===null || (object(grant) && grant.error==='unauthenticated')) return null;
      if (!object(grant) || typeof grant.householdId!=='string' || !uuid.test(grant.householdId) ||
          !Array.isArray(grant.scopes) || !grant.scopes.every(scope=>scopes.has(scope)))
        throw unavailable();
      return {householdId:grant.householdId,scopes:grant.scopes.includes('read')?grant.scopes:[]};
    };
  const pots=createPotsFundingHttp({authenticate,rpc:(name,body)=>call(new URL('/rest/v1/rpc/'+name,projectUrl),body)});
  const handle=createForecastHttp({
    authenticate,
    loadInputs:async householdId => {
      const data=await call(inputsEndpoint,{p_house:householdId});
      return parseForecastInputs(data,{requireBaseline:true});
    },
    store:async args=>{
      const result=await remoteStore(args);
      if(result.error&&!storeErrors.has(result.error)) throw unavailable();
      if(result.error)return result;
      if(result.replay)return {replay:parseForecastRecord(result.replay)};
      if(args.operation==='receipt')return result.record?{record:parseForecastRecord(result.record)}:{};
      return parseForecastRecord(result);
    },
  });
  return async request=>{
    const url=new URL(request.url);
    const path=url.pathname.replace(/^\/(?:functions\/v1\/)?budget-family-forecast(?=\/|$)/,'');
    const isPots=path==='/v1/pots/goals'||/^\/v1\/pots\/(?:funding|contributions)(?:\/reverse)?$/.test(path);
    if (!isPots&&(!/^\/v1\/forecast(?:\/(?:draft|apply|template))?$/.test(path)||url.search)) return notFound();
    url.pathname=path;
    const response=await (isPots?pots:handle)(new Request(url,request));
    return new Response(response.body,{status:response.status,headers:{'Content-Type':'application/json',...noStore}});
  };
}

// Gateway JWT validation must be disabled for this function only. The handler
// authenticates its own revocable Budget bearer before loading any family data.
if (import.meta.main) Deno.serve(createForecastGateway({env:Deno.env}));
