const TABLES = new Set(['months', 'entries', 'backlog']);
const FILTERS = new Set(['household_id', 'id', 'month_id', 'year', 'month', 'half']);
const RPCS = new Set(['budget_mutate', 'budget_list_households', 'budget_household_details',
  'budget_create_household', 'budget_create_invite', 'budget_join_household']);

// Called only after authenticating the API caller and resolving a server-side
// Supabase user session. The scoped API credential is not a Supabase JWT.
export function createPostgrestStore({ url, publishableKey, userAccessToken, fetcher = fetch }) {
  const base = new URL(url);
  if (base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' ||
      base.search || base.hash || !publishableKey || !userAccessToken) throw new TypeError('invalid Supabase connection');
  async function send(path, options = {}) {
    const response = await fetcher(new URL(path,base), { ...options, redirect:'error',
      headers:{apikey:publishableKey, Authorization:'Bearer '+userAccessToken, 'Content-Type':'application/json'} });
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.message ?? 'upstream_failure'),{code:data.code});
    return data;
  }
  return {
    async read(table, filters) {
      if (!TABLES.has(table) || !filters.household_id || Object.keys(filters).some(k=>!FILTERS.has(k)))
        throw new TypeError('read must be household-scoped');
      const search = new URLSearchParams({select:'*',order:'id.asc',limit:'200'});
      for (const [k,v] of Object.entries(filters)) search.set(k,'eq.'+v);
      const rows = [];
      while (rows.length <= 10000) {
        search.set('offset',String(rows.length));
        const page = await send('/rest/v1/'+table+'?'+search);
        if (!Array.isArray(page)) throw new TypeError('invalid PostgREST response');
        if (!page.length) return rows;
        rows.push(...page);
      }
      throw new Error('row_limit_exceeded'); // Never use a partial financial total.
    },
    rpc(name,args) {
      if (!RPCS.has(name)) throw new TypeError('RPC not allowed');
      return send('/rest/v1/rpc/'+name,{method:'POST',body:JSON.stringify(args)});
    },
  };
}
