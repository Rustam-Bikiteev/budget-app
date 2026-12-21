// Server-only adapter, used by a verified gateway or isolated tests. Never ship
// a credential to Pages and never route this scoped store as a generic RPC.
export function createForecastStore({projectUrl,serverKey,fetcher=fetch}) {
  const url=new URL(projectUrl);
  if(url.protocol!=='https:'||url.pathname!=='/'||url.search||url.hash||url.username||url.password||!serverKey)
    throw new TypeError('Invalid Budget server configuration');
  const endpoint=new URL('/rest/v1/rpc/budget_forecast_store',url);
  return async ({householdId,operation,key,request,revision,plan,horizon,baseline})=>{
    const response=await fetcher(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{apikey:serverKey,Authorization:'Bearer '+serverKey,'Content-Type':'application/json'},
      body:JSON.stringify({p_house:householdId,p_action:operation,p_key:key??null,p_request:request??null,
        p_revision:revision??null,p_plan:plan??null,p_horizon:horizon??null,p_baseline:baseline??null})});
    if(!response.ok) throw new Error('forecast_store_unavailable');
    const data=await response.json();
    if(!data||typeof data!=='object'||Array.isArray(data)) throw new Error('forecast_store_unavailable');
    return data;
  };
}
