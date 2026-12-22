import { emptyForecast, forecast, normalizeForecast, normalizeSprintTemplate, rollingForecast } from '../../shared/forecast.mjs';

const json = (body,status=200) => Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
const idempotency = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const scopes = new Map([
  ['GET /v1/forecast', ['read','read']],
  ['PUT /v1/forecast/draft', ['forecast:draft','draft']],
  ['PUT /v1/forecast/template', ['forecast:draft','template']],
  ['POST /v1/forecast/apply', ['forecast:apply','apply']],
]);
const statuses = new Map([['not_found',404],['scope_denied',403],['revision_conflict',409],
  ['request_mismatch',409],['draft_missing',409],['horizon_changed',409],['invalid_payload',400]]);
const fail = (status,error) => json({error},status);
const forecastMax = 262144;

export async function readJson(request,max=32768) {
  const reader=request.body?.getReader();
  if(!reader) throw Object.assign(new Error(),{status:400});
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let raw='', size=0;
  try {
    for(;;) {
      const {value,done}=await reader.read();
      if(done) break;
      size+=value.length;
      if(size>max) { await reader.cancel(); throw Object.assign(new Error(),{status:413}); }
      raw+=decoder.decode(value,{stream:true});
    }
    return JSON.parse(raw+decoder.decode());
  } catch(e) { throw Object.assign(new Error(),{status:e.status??400}); }
}

// Deliberately forecast-only: applying publishes a saved scenario, not transactions.
// Authentication selects both household and scopes. A caller never supplies either.
export function createForecastHttp({authenticate, loadInputs, store}) {
  return async request => {
    const url=new URL(request.url), route=scopes.get(request.method+' '+url.pathname);
    if(!route||url.search) return fail(404,'not_found');
    const [scope,operation]=route;
    try {
      const ctx=await authenticate(request);
      if(!ctx?.householdId) return fail(401,'unauthenticated');
      if(!ctx.scopes.includes(scope)) return fail(403,'scope_denied');
      const {householdId}=ctx;
      let key, body;
      if(operation!=='read'){
        key=request.headers.get('idempotency-key');
        if(!idempotency.test(key??'')) return fail(400,'idempotency_key_required');
        key=key.toLowerCase();
        try { body=await readJson(request,forecastMax); } catch(e) { return fail(e.status,e.status===413?'too_large':'invalid_json'); }
        const keys=operation==='draft'?['revision','plan']:operation==='template'?['revision','half','template']:['revision'];
        if(!body||typeof body!=='object'||Array.isArray(body)||
          Object.keys(body).length!==keys.length||keys.some(k=>!Object.hasOwn(body,k))||
          !Number.isSafeInteger(body.revision)||body.revision<0||(operation==='template'&&![1,2].includes(body.half))) return fail(400,'invalid_payload');
        // Compare original canonical request in the same transaction as the write.
        // On a retry, return the original result, even if the horizon has moved.
        const receipt=await store({householdId,operation:'receipt',key,request:{operation,body}});
        if(receipt.error) return fail(statuses.get(receipt.error)??502,receipt.error);
        if(receipt.record) return json(receipt.record);
      }
      const {after,goals,baseline,legacyPlans,horizonCount,history}=await loadInputs(householdId);
      const templates=emptyForecast(after,goals,legacyPlans,horizonCount??6);
      const proposed=operation==='draft'&&body.plan!==null
        ? normalizeForecast(body.plan,templates,goals) : operation==='template'
          ? {half:body.half,template:normalizeSprintTemplate(body.template,goals)} : null;
      const record=await store({householdId,operation,key,request:body?{operation,body}:null,
        revision:body?.revision,plan:proposed,horizon:templates[0].start,baseline});
      if(record.error) return fail(statuses.get(record.error)??502,record.error);
      if(record.replay) return json(record.replay);
      if(operation!=='read') return json(record);
      const view=rollingForecast(templates,record,goals,legacyPlans);
      const last=record.draft??record.active;
      return json({revision:record.revision,...view,goals,rolling:record.rolling??null,
        result:forecast(view.draft??view.active,goals),
        ...(horizonCount?{calendar:{after,history:history??[]}}:{}),
        windowChanged:!!(last&&last[0]?.start!==templates[0].start)});
    } catch (e) {
      if(e.status===409&&e.code==='pots_not_initialized') return fail(409,e.code);
      return e.status===400?fail(400,'invalid_payload'):fail(502,'upstream_failure');
    }
  };
}
