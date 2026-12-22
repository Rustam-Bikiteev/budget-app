import {readJson} from '../forecast/http.mjs';

const UUID=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const id=x=>Number.isSafeInteger(x)&&x>0;
const amount=x=>typeof x==='number'&&x>=0.01&&x<=1e12&&Math.round(x*100)/100===x;
const json=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
const fail=(status,error)=>json({error},status);
const statuses=new Map([['not_found',404],['not_member',403],['invalid_payload',400],['not_expense',400],
  ['protected_goal',409],['pots_not_initialized',409],['before_pots_cutover',409],['revision_conflict',409],
  ['future_sprint',409],['savings_out_of_sync',409],['invalid_amount',400],['exceeds_unfunded_actual',409],['insufficient_pot_balance',409],['request_mismatch',409]]);
const hasShape=(body,keys)=>body&&typeof body==='object'&&!Array.isArray(body)&&
  Object.keys(body).length===keys.length&&keys.every(k=>Object.hasOwn(body,k));

export function createPotsFundingHttp({authenticate,rpc}) {
  return async request=>{
    const url=new URL(request.url), goals=url.pathname==='/v1/pots/goals';
    const route=/^\/v1\/pots\/(funding|contributions)(\/reverse)?$/.exec(url.pathname);
    if(!route&&!goals) return fail(404,'not_found');
    const contributions=route?.[1]==='contributions', reverse=!!route?.[2];
    const rpcPrefix=contributions?'budget_pots_contribution':'budget_pots_funding';
    const writeScope=goals?'pots:manage':contributions?'pots:contribute':'pots:fund';
    const read=request.method==='GET'&&!reverse;
    if(!read&&request.method!=='POST') return fail(405,'method_not_allowed');
    try{
      const ctx=await authenticate(request);
      if(!ctx) return fail(401,'unauthenticated');
      if(!ctx.scopes.includes('read')||(!read&&!ctx.scopes.includes(writeScope)&&!(goals&&ctx.scopes.includes('pots:balance'))))return fail(403,'scope_denied');
      let result;
      if(goals){
        if(url.search)return fail(400,'invalid_payload');
        if(read){
          const rows=await rpc('budget_pots_list',{p_house:ctx.householdId});
          return Array.isArray(rows)?json({goals:rows}):fail(502,'upstream_failure');
        }
        const key=request.headers.get('idempotency-key');
        if(!UUID.test(key??''))return fail(400,'idempotency_key_required');
        let b;
        try{b=await readJson(request);}catch(e){return fail(e.status,e.status===413?'too_large':'invalid_json');}
        if(!hasShape(b,['action','data'])||!['create','edit','transfer','adjust_balance','set_opening','reset_opening'].includes(b.action)||!b.data||
           typeof b.data!=='object'||Array.isArray(b.data))return fail(400,'invalid_payload');
        if(!ctx.scopes.includes(['adjust_balance','set_opening','reset_opening'].includes(b.action)?'pots:balance':'pots:manage')||
           (b.action==='create'&&Object.hasOwn(b.data,'opening_balance')&&!ctx.scopes.includes('pots:balance')))return fail(403,'scope_denied');
        result=await rpc('budget_pots_goal_write_server',{p_house:ctx.householdId,p_request:key,p_action:b.action,p_data:b.data});
      }else if(read){
        const params=[...url.searchParams], month=params[0]?.[1]??'';
        if(params.length!==1||params[0][0]!=='month_id'||!/^\d+$/.test(month)||!id(Number(month))) return fail(400,'invalid_payload');
        result=await rpc(rpcPrefix+'_summary_server',{p_house:ctx.householdId,p_month:Number(month)});
      }else{
        if(url.search)return fail(400,'invalid_payload');
        const key=request.headers.get('idempotency-key');
        if(!UUID.test(key??''))return fail(400,'idempotency_key_required');
        let b;
        try{b=await readJson(request);}catch(e){return fail(e.status,e.status===413?'too_large':'invalid_json');}
        const ids=contributions?['month_id','month_revision']:['month_id','entry_id','entry_revision'];
        const reverseId=contributions?'contribution_id':'funding_id';
        if(!hasShape(b,[...ids,...(reverse?[reverseId]:['pot_id','amount'])])||!ids.every(k=>id(b[k]))||
           (reverse?(typeof b[reverseId]!=='string'||!UUID.test(b[reverseId])):(!id(b.pot_id)||b.pot_id>2147483647||!amount(b.amount))))
          return fail(400,'invalid_payload');
        result=await rpc(rpcPrefix+'_write_server',{p_house:ctx.householdId,p_month:b.month_id,p_request:key,
          p_action:reverse?'reverse':contributions?'record':'fund',p_pot:b.pot_id??null,p_amount:b.amount??null,
          ...(contributions?{p_month_revision:b.month_revision,p_contribution:b.contribution_id??null}:
            {p_entry:b.entry_id,p_entry_revision:b.entry_revision,p_funding:b.funding_id??null})});
      }
      if(!result||typeof result!=='object'||Array.isArray(result)) return fail(502,'upstream_failure');
      if(result.error)return statuses.has(result.error)?fail(statuses.get(result.error),result.error):fail(502,'upstream_failure');
      return json(result);
    }catch{return fail(502,'upstream_failure');}
  };
}
