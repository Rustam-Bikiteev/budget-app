const origin = new URL(Deno.env.get('SUPABASE_URL') ?? 'https://invalid.invalid').origin;
if (!['https://szegeqfiitlonzlpeohx.supabase.co','https://sadnicgqirsyinzaaoea.supabase.co'].includes(origin))
  throw new Error('Budget project required');
const upstream = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
if (!upstream) throw new Error('missing server configuration');
const respond = (body,status=200) => Response.json(body,{status,headers:{'Cache-Control':'no-store',
  'X-Content-Type-Options':'nosniff'}});
const err = (status,error) => respond({error},status);
const statuses = new Map([['unauthenticated',401],['scope_denied',403],['not_found',404],
  ['request_mismatch',409],['revision_conflict',409],['invalid_payload',400],['invalid_amount',400]]);
const digest = async token => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))),
  byte=>byte.toString(16).padStart(2,'0')).join('');

Deno.serve(async request=>{
  const url = new URL(request.url);
  const local = url.pathname.replace(/^\/(?:functions\/v1\/)?budget-family-write(?=\/|$)/,'');
  const route=/^\/v1\/entries\/([1-9]\d*)\/(purchases|amounts)$/.exec(local);
  if (!route || url.search) return err(404,'not_found');
  const entry=Number(route[1]), purchase=route[2]==='purchases', quote=request.method==='GET';
  if (!Number.isSafeInteger(entry)) return err(400,'invalid_entry');
  if (!quote && request.method !== (purchase?'POST':'PATCH')) return err(405,'method_not_allowed');
  const token=/^Bearer ([0-9a-f]{64})$/.exec(request.headers.get('authorization')??'')?.[1];
  if (!token) return err(401,'unauthenticated');
  const scope=purchase?'purchase':'amounts';
  let rev=null, key=null, body=null;
  if (!quote) {
    const precondition=/^"([1-9]\d*)"$/.exec(request.headers.get('if-match')??'');
    if (!precondition || !Number.isSafeInteger(rev=Number(precondition[1]))) return err(428,'revision_required');
    key=request.headers.get('idempotency-key');
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(key??'')) return err(400,'idempotency_key_required');
    if (Number(request.headers.get('content-length')??0)>2048) return err(413,'too_large');
    try {
      const raw=await request.text();
      if (raw.length>2048) return err(413,'too_large');
      body=JSON.parse(raw);
    } catch { return err(400,'invalid_json'); }
    const allowed=purchase?['amount','actual_before']:['planned','actual'];
    if (!body || typeof body!=='object' || Array.isArray(body) || !Object.keys(body).length ||
        Object.keys(body).some(k=>!allowed.includes(k)) || (purchase && !allowed.every(k=>Object.hasOwn(body,k))))
      return err(400,'invalid_payload');
    if (Object.values(body).some(n=>typeof n!=='number'||n>1e12||!/^\d+(?:\.\d{1,2})?$/.test(String(n))) ||
        (purchase && body.amount<=0)) return err(400,'invalid_amount');
  }
  try {
    const response=await fetch(origin+'/rest/v1/rpc/budget_dot_write_entry',{method:'POST',
      redirect:'error',signal:AbortSignal.timeout(10000),headers:{apikey:upstream,
        Authorization:'Bearer '+upstream,'Content-Type':'application/json'},
      body:JSON.stringify({p_digest:await digest(token),p_scope:scope,p_entry:entry,p_revision:rev,p_request:key,p_payload:body})});
    if (!response.ok) return err(502,'upstream_failure');
    const result=await response.json();
    if (!result || typeof result!=='object') return err(502,'upstream_failure');
    if (result.error) {
      const status=statuses.get(result.error);
      return status?err(status,result.error):err(502,'upstream_failure');
    }
    return respond(result);
  } catch { return err(502,'upstream_failure'); }
});
