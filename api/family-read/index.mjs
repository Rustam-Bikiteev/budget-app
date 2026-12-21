import { cloudSummary, initialPeriod, isReserve, periodRange, plannedTotalsFor, reserveLeft } from '../../shared/domain.mjs';

const origin = new URL(Deno.env.get('SUPABASE_URL') ?? 'https://invalid.invalid').origin;
if (!['https://szegeqfiitlonzlpeohx.supabase.co','https://sadnicgqirsyinzaaoea.supabase.co'].includes(origin))
  throw new Error('Budget project required');
const upstream = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
if (!upstream) throw new Error('missing server configuration');
const money = x => Math.round(x*100)/100;
const date = d => [d.getFullYear(), d.getMonth()+1, d.getDate()].map(x=>String(x).padStart(2,'0')).join('-');
const respond = (body,status=200) => Response.json(body,{status,headers:{'Cache-Control':'no-store',
  'X-Content-Type-Options':'nosniff'}});
const error = (status,code) => respond({error:code},status);

function currentPeriod(now = new Date()) {
  const values = Object.fromEntries(new Intl.DateTimeFormat('en-CA',{
    timeZone:'Europe/Kaliningrad',year:'numeric',month:'numeric',day:'numeric',
  }).formatToParts(now).map(({type,value})=>[type,Number(value)]));
  return initialPeriod(new Date(values.year, values.month-1, values.day),'cloud');
}
const digest = async token => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))),
  byte=>byte.toString(16).padStart(2,'0')).join('');

Deno.serve(async request=>{
  const url = new URL(request.url);
  const local = url.pathname.replace(/^\/(?:functions\/v1\/)?budget-family-read(?=\/|$)/,'');
  if (local !== '/v1/snapshot') return error(404,'not_found');
  if (request.method !== 'GET') return error(405,'read_only');
  const token = /^Bearer ([0-9a-f]{64})$/.exec(request.headers.get('authorization')??'')?.[1];
  if (!token) return error(401,'unauthenticated');
  const when = url.searchParams.get('period') ?? 'current';
  const details = url.searchParams.get('details') ?? '0';
  if ([...url.searchParams.keys()].some(k=>!['period','details'].includes(k) ||
      url.searchParams.getAll(k).length!==1) || !['0','1'].includes(details))
    return error(400,'invalid_query');
  const split = /^([2-9][0-9]{3})-(0[1-9]|1[0-2])-([12])$/.exec(when);
  if (!split && when !== 'current') return error(400,'invalid_period');
  const {year,month,half} = split ? {year:+split[1],month:+split[2],half:+split[3]} : currentPeriod();
  try {
    const response = await fetch(origin+'/rest/v1/rpc/budget_dot_snapshot',{method:'POST',
      redirect:'error',signal:AbortSignal.timeout(8000),headers:{apikey:upstream,
        Authorization:'Bearer '+upstream,'Content-Type':'application/json'},
      body:JSON.stringify({p_digest:await digest(token),p_year:year,p_month:month,p_half:half})});
    if (!response.ok) return error(502,'upstream_failure');
    const data=await response.json();
    if (data===null) return error(401,'unauthenticated');
    if (!data.period) return error(404,'period_not_found');
    const {entries,period,categories,savingsDetail} = data;
    const totals = cloudSummary({...period,entries,savingsDetail});
    const range = periodRange(year,month,half);
    const categoryTotals = [...new Set(entries.filter(row=>row.type==='planned').map(row=>row.category))].map(id=>{
      const {totPlan,totActual,totRem} = plannedTotalsFor(entries,id);
      return {id,name:categories.find(category=>category.id===id)?.name??id,
        planned:money(totPlan),actual:money(totActual),remaining:money(totRem)};
    });
    return respond({period:{...period,start:date(range.start),end:date(range.end)},
      totals:Object.fromEntries(Object.entries(totals).map(([k,v])=>[k,money(v)])),
      unpaid:money(entries.filter(row=>row.type==='mandatory'&&!isReserve(row)).reduce((a,r)=>a+reserveLeft(r),0)),
      categories:categoryTotals,...(details==='1'?{entries}:{})});
  } catch {
    return error(502,'upstream_failure');
  }
});
