const origin=new URL(Deno.env.get('SUPABASE_URL')??'https://invalid.invalid').origin;
if (!['https://szegeqfiitlonzlpeohx.supabase.co','https://sadnicgqirsyinzaaoea.supabase.co'].includes(origin))
  throw new Error('Budget project required');
const upstream=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
if (!upstream) throw new Error('missing server configuration');
const respond=(body,status=200)=>Response.json(body,{status,headers:{
  'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'
}});
const fail=(status,error)=>respond({error},status);
const statuses=new Map([['unauthenticated',401],['scope_denied',403],['not_found',404],
  ['request_mismatch',409],['revision_conflict',409],['already_undone',409],['entry_exists',409],
  ['different_periods',409],['amount_unavailable',409],['invalid_payload',400],
  ['category_not_found',400],['payment_needs_amount',400]]);
const endpoints=new Map([['/v1/undo','undo'],['/v1/new-expenses','new_expense'],
  ['/v1/payments','payment'],['/v1/reallocations','reallocate']]);
const uuid=/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const digest=async token=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))),
  byte=>byte.toString(16).padStart(2,'0')).join('');

Deno.serve(async request=>{
  const url=new URL(request.url);
  const local=url.pathname.replace(/^\/(?:functions\/v1\/)?budget-family-actions(?=\/|$)/,'');
  const route=/^\/v1\/quotes\/(payment|reallocate)\/([1-9]\d*)$/.exec(local);
  const scope=route?.[1]??endpoints.get(local);
  if (!scope || url.search) return fail(404,'not_found');
  if (request.method!==(route?'GET':'POST')) return fail(405,'method_not_allowed');
  const token=/^Bearer ([0-9a-f]{64})$/.exec(request.headers.get('authorization')??'')?.[1];
  if (!token) return fail(401,'unauthenticated');
  let key=null,body;
  if (route) {
    body={id:Number(route[2])};
    if (!Number.isSafeInteger(body.id)) return fail(400,'invalid_payload');
  } else {
    key=request.headers.get('idempotency-key');
    if (!uuid.test(key??'')) return fail(400,'idempotency_key_required');
    if (Number(request.headers.get('content-length')??0)>4096) return fail(413,'too_large');
    try {
      const raw=await request.text();
      if (raw.length>4096) return fail(413,'too_large');
      body=JSON.parse(raw);
    } catch { return fail(400,'invalid_json'); }
    if (!body || typeof body!=='object' || Array.isArray(body)) return fail(400,'invalid_payload');
  }
  try {
    const response=await fetch(origin+'/rest/v1/rpc/budget_dot_daily_action',{method:'POST',
      redirect:'error',signal:AbortSignal.timeout(10000),headers:{apikey:upstream,
        Authorization:'Bearer '+upstream,'Content-Type':'application/json'},
      body:JSON.stringify({p_digest:await digest(token),p_scope:scope,p_request:key,p_payload:body})});
    if (!response.ok) return fail(502,'upstream_failure');
    const result=await response.json();
    if (!result || typeof result!=='object') return fail(502,'upstream_failure');
    if (result.error) {
      const status=statuses.get(result.error);
      return status?fail(status,result.error):fail(502,'upstream_failure');
    }
    return respond(result);
  } catch { return fail(502,'upstream_failure'); }
});
