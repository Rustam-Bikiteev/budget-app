import { cloudSummary, initialPeriod, periodRange, plannedTotalsFor, savingsThroughPeriod, isReserve, reserveLeft } from '../shared/domain.mjs';

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const MAX_AMOUNT = 1e12;
const fail = (status, code) => { throw Object.assign(new Error(code), { apiStatus: status }); };
const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
function assertion(condition, code = 'invalid_payload') { if (!condition) fail(400, code); }
function id(value) {
  const num = Number(value);
  assertion(/^\d+$/.test(String(value)) && Number.isSafeInteger(num) && num > 0);
  return num;
}
function amount(value, min = 0, max = MAX_AMOUNT) {
  assertion(typeof value === 'number' && value >= min && value <= max &&
    /^-?\d+(?:\.\d{1,2})?$/.test(String(value)), 'invalid_amount');
  return value;
}
const rounded = value => Math.round(value * 100) / 100;
function text(value, max, empty = false) {
  assertion(typeof value === 'string' && (empty || value.trim()) && value.length <= max);
  return value;
}
function bool(value) { assertion(typeof value === 'boolean'); return value; }
function choose(value, values) { assertion(values.includes(value)); return value; }
function integer(value, min, max) { assertion(Number.isInteger(value) && value >= min && value <= max); return value; }
const positive = value => amount(value, 0.01);
const nullableAmount = value => value === null ? null : amount(value);
const category = value => text(value, 100);
const name = value => text(value, 500, true);
const source = value => choose(value, ['free', 'saved', 'reserve']);
const settings = value => {
  assertion(value && typeof value === 'object' && !Array.isArray(value));
  assertion(Array.isArray(value.categories) && value.categories.length > 0);
  return value;
};
const entry = { type: v => choose(v, ['planned', 'mandatory']), category, name, planned: amount, actual: amount, is_reserve: bool };
const backlog = { category, name, planned: amount };

async function body(request, shape, required = []) {
  let payload;
  try { payload = await request.json(); } catch { fail(400, 'invalid_json'); }
  assertion(payload && typeof payload === 'object' && !Array.isArray(payload));
  assertion(required.every(k => Object.hasOwn(payload, k)) && Object.keys(payload).every(k => Object.hasOwn(shape, k)));
  return Object.fromEntries(Object.entries(payload).map(([k,v]) => [k, shape[k](v)]));
}
function requestId(request) {
  const value = request.headers.get('Idempotency-Key');
  assertion(UUID.test(value ?? ''), 'idempotency_key_required');
  return value.toLowerCase();
}
function snapshotId(request) {
  const v = request.headers.get('If-Match');
  if (!/^"\d+"$/.test(v ?? '')) fail(428, 'revision_required');
  return id(v.slice(1, -1));
}
function dates(row) {
  const { start, end } = periodRange(row.year, row.month, row.half);
  const local = d => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-');
  return { start: local(start), end: local(end) };
}
function today(now, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year:'numeric', month:'numeric', day:'numeric' }).formatToParts(now);
  const value = kind => Number(parts.find(p => p.type === kind).value);
  return initialPeriod(new Date(value('year'), value('month') - 1, value('day')), 'cloud');
}
const scoped = (context, scope) => { if (!context.scopes?.includes(scope)) fail(403, 'scope_denied'); };
const periodNumbers = row => ({...row, id:Number(row.id), revision:Number(row.revision),
  income:Number(row.income), saved:Number(row.saved),
  transferred:row.transferred == null ? null : Number(row.transferred),
  savings_opening_balance:row.savings_opening_balance == null ? null : Number(row.savings_opening_balance)});
const entryNumbers = row => ({...row, id:Number(row.id), month_id:Number(row.month_id),
  revision:Number(row.revision), planned:Number(row.planned), actual:Number(row.actual)});
const one = rows => { if (!rows.length) fail(404, 'not_found'); return rows[0]; };
const rpcErrors = new Map([
  ['not_authenticated',401], ['not_member',403], ['owner_required',403], ['not_found',404],
  ['request_mismatch',409], ['revision_conflict',409], ['insufficient_funds',409], ['invalid_source',400],
  ['invalid_amount',400], ['invalid_payload',400], ['forbidden_field',400], ['invalid_invite',400],
  ['invalid_ttl',400], ['category_not_found',400], ['invalid_category',400],
]);
async function readPeriod(db, house, key, timeZone, now) {
  const period = periodNumbers(one(await db.read('months', { household_id:house, ...(key === 'current' ? today(now, timeZone) : { id:id(key) }) })));
  return { ...period, ...dates(period) };
}
async function periodSnapshot(db, house, key, timeZone, now) {
  const period = await readPeriod(db, house, key, timeZone, now);
  const entries = (await db.read('entries', { household_id:house, month_id:period.id })).map(entryNumbers).sort((a,b) => a.id - b.id);
  const current = one(await db.read('months', { household_id:house, id:period.id }));
  if (Number(current.revision) !== period.revision) fail(409, 'revision_conflict');
  return { period, entries };
}
function categories(entries) {
  return [...new Set(entries.filter(row => row.type === 'planned').map(row => row.category))].map(category => {
    const { totPlan, totActual, totRem } = plannedTotalsFor(entries, category);
    return { category, planned:rounded(totPlan), actual:rounded(totActual), remaining:rounded(totRem) };
  });
}
function summary(period, entries) {
  return { period, totals:Object.fromEntries(Object.entries(cloudSummary({ ...period, entries })).map(([k,v]) => [k,rounded(v)])),
    categories:categories(entries),
    unpaid:rounded(entries.filter(row => row.type === 'mandatory' && !isReserve(row)).reduce((acc,row) => acc + reserveLeft(row),0)) };
}

// Authentication is intentionally injected by the deployment boundary. The caller
// can never choose workspace, scopes or backing DB credentials via HTTP fields.
export function createBudgetApi({ authenticate, timeZone, now = () => new Date() }) {
  if (typeof authenticate !== 'function' || typeof timeZone !== 'string' || !timeZone) throw new TypeError('authentication and time zone required');
  new Intl.DateTimeFormat('en-CA', { timeZone });
  return async request => {
    try {
      const url = new URL(request.url);
      const path = url.pathname.split('/').slice(1);
      const method = request.method;
      if (path[0] !== 'v1') fail(404, 'not_found');
      const ctx = await authenticate(request);
      if (!ctx?.db) fail(401, 'unauthenticated');
      const { db } = ctx;
      const house = path[2], area = path[3], key = path[4], action = path[5];
      const is = (verb, target, tail = undefined, length = 5) =>
        method === verb && area === target && action === tail && path.length === length;
      const rpc = (name, args) => db.rpc(name, args);
      if (path.length === 2 && path[1] === 'households' && method === 'GET') {
        scoped(ctx,'read');
        const list = await rpc('budget_list_households', {});
        return json(ctx.householdId ? list.filter(h => h.id === ctx.householdId) : list);
      }
      if (path.length === 2 && path[1] === 'households' && method === 'POST') {
        scoped(ctx,'manage'); if (ctx.householdId) fail(403,'scope_denied');
        const v = await body(request,{name},['name']);
        return json(await rpc('budget_create_household',{...v,request_id:requestId(request)}),201);
      }
      if (path.length === 3 && path[1] === 'invites' && path[2] === 'accept' && method === 'POST') {
        scoped(ctx,'manage'); if (ctx.householdId) fail(403,'scope_denied');
        return json(await rpc('budget_join_household',await body(request,{token:v=>text(v,128)},['token'])));
      }
      if (path[1] !== 'households' || !UUID.test(house ?? '')) fail(404,'not_found');
      if (ctx.householdId && ctx.householdId !== house) fail(403,'scope_denied');
      const get = () => scoped(ctx,'read');
      const mutate = async (scope, op, payload, status = 200) => {
        scoped(ctx,scope);
        return json(await rpc('budget_mutate',{household_id:house,request_id:requestId(request),operation:op,payload}),status);
      };
      if (path.length === 3 && method === 'GET') {
        get(); return json(await rpc('budget_household_details',{household_id:house}));
      }
      if (path.length === 3 && method === 'PATCH') {
        scoped(ctx,'manage');
        const patch = await body(request,{name,settings});
        assertion(Object.keys(patch).length > 0);
        return await mutate('manage','update_settings',{...patch,expected_revision:snapshotId(request)});
      }
      if (is('GET','members',undefined,4) || is('GET','categories',undefined,4)) {
        get();
        const value = await rpc('budget_household_details',{household_id:house});
        return json(area === 'members' ? value.members : value.settings.categories);
      }
      if (is('PUT','categories',undefined,4)) {
        scoped(ctx,'manage');
        return await mutate('manage','update_settings',{settings:await body(request,{categories:v=>settings({categories:v}).categories},['categories']),expected_revision:snapshotId(request)});
      }
      if (is('POST','invites',undefined,4)) {
        scoped(ctx,'manage');
        const { ttl_seconds = 86400 } = await body(request,{ttl_seconds:v=>integer(v,60,604800)});
        return json(await rpc('budget_create_invite',{household_id:house,request_id:requestId(request),ttl_seconds}),201);
      }
      if (is('GET','periods',undefined,4)) {
        get(); return json((await db.read('months',{household_id:house})).map(periodNumbers).map(row=>({...row,...dates(row)})));
      }
      if (is('GET','periods')) { get(); return json(await readPeriod(db,house,key,timeZone,now())); }
      if (is('GET','periods','entries',6) || is('GET','periods','summary',6) ||
          is('GET','periods','affordability',6) || is('GET','periods','funding-sources',6)) {
        get();
        const { period, entries } = await periodSnapshot(db,house,key,timeZone,now());
        if (action === 'entries') {
          const filter = url.searchParams.get('category');
          return json(filter === null ? entries : entries.filter(e => e.category === filter));
        }
        const data = summary(period,entries);
        if (action === 'summary') return json(data);
        if (action === 'funding-sources') {
          const reserve = entries.find(isReserve);
          return json({ free:Math.max(data.totals.free,0), saved:period.saved, reserve:reserve ? reserveLeft(reserve) : 0 });
        }
        const raw = url.searchParams.get('amount') ?? '';
        assertion(/^\d+(?:\.\d{1,2})?$/.test(raw),'invalid_amount');
        const value = positive(Number(raw)), entryId = url.searchParams.get('entryId');
        const target = entryId === null ? null : one(entries.filter(e=>e.id===id(entryId)&&e.type==='planned'&&e.planned>0));
        const funded = target ? Math.max(target.planned-target.actual,0) : 0;
        const freeAfter = rounded(data.totals.free - Math.max(value-funded,0));
        return json({amount:value,entryId:target?.id??null,freeAfter,shortfall:Math.max(-freeAfter,0),fits:freeAfter>=0,
          entryRemainingAfter:target ? rounded(target.planned-target.actual-value) : null});
      }
      if (is('POST','periods',undefined,4)) {
        scoped(ctx,'edit');
        const v = await body(request,{year:v=>integer(v,1,9999),month:v=>integer(v,1,12),half:v=>integer(v,1,2),copy_from_id:id},['year','month','half']);
        return await mutate('edit','create_month',{...v,...(v.copy_from_id ? {expected_revision:snapshotId(request)} : {})},201);
      }
      if (is('PATCH','periods')) {
        scoped(ctx,'edit');
        const v = await body(request,{income:amount,saved:amount,transferred:nullableAmount});
        assertion(Object.keys(v).length > 0);
        return await mutate('edit','update_month',{...v,month_id:id(key),expected_revision:snapshotId(request)});
      }
      if (is('DELETE','periods')) return await mutate('delete','delete_month',{month_id:id(key),expected_revision:snapshotId(request)});
      if (is('POST','periods','entries',6)) {
        scoped(ctx,'edit');
        const v = await body(request,entry,['type','category']);
        return await mutate('edit','create_entry',{...v,month_id:id(key),expected_revision:snapshotId(request)},201);
      }
      if (is('PATCH','entries','amounts',6)) {
        scoped(ctx,'amounts');
        const patch = await body(request,{planned:amount,actual:amount});
        assertion(Object.keys(patch).length > 0);
        const expected_revision = snapshotId(request);
        const row = one(await db.read('entries',{household_id:house,id:id(key)}));
        if (row.type !== 'planned') fail(404,'not_found');
        return await mutate('amounts','update_entry',{...patch,id:id(key),expected_revision});
      }
      if (is('PATCH','entries')) {
        scoped(ctx,'edit');
        const patch = await body(request,entry);
        assertion(Object.keys(patch).length > 0);
        return await mutate('edit','update_entry',{...patch,id:id(key),expected_revision:snapshotId(request)});
      }
      if (is('DELETE','entries')) return await mutate('delete','delete_entry',{id:id(key),expected_revision:snapshotId(request)});
      if (is('POST','entries','move-to-backlog',6))
        return await mutate('delete','entry_to_backlog',{id:id(key),expected_revision:snapshotId(request)});
      if (is('POST','entries','purchases',6)) {
        scoped(ctx,'purchase');
        const v = await body(request,{amount:positive,actual_before:amount},['amount','actual_before']);
        const expected_revision = snapshotId(request);
        const row = entryNumbers(one(await db.read('entries',{household_id:house,id:id(key)})));
        if (row.type !== 'planned' || !(row.planned > 0)) fail(404,'not_found');
        // If still the quoted revision, only an increment from its real fact is
        // allowed. An older revision reaches SQL solely for its durable replay.
        if (expected_revision > row.revision || (expected_revision === row.revision && v.actual_before !== row.actual))
          fail(409,'revision_conflict');
        return await mutate('purchase','update_entry',{id:row.id,expected_revision,actual:amount(rounded(v.actual_before + v.amount))});
      }
      if (is('POST','periods','unplanned-expenses',6)) {
        scoped(ctx,'edit');
        const v = await body(request,{source,amount:positive,id,category,name},['source','amount']);
        assertion(v.id ? !Object.hasOwn(v,'category') && !Object.hasOwn(v,'name') : Boolean(v.category));
        return await mutate('edit','quick_expense',{...v,month_id:id(key),expected_revision:snapshotId(request)});
      }
      if (is('POST','entries','cover',6)) {
        scoped(ctx,'edit');
        const v = await body(request,{month_id:id,source:v=>choose(v,['saved','reserve'])},['month_id','source']);
        return await mutate('edit','cover_overrun',{...v,id:id(key),expected_revision:snapshotId(request)});
      }
      if (is('GET','backlog',undefined,4)) { get(); return json(await db.read('backlog',{household_id:house})); }
      if (is('POST','backlog',undefined,4)) {
        scoped(ctx,'edit');
        return await mutate('edit','create_backlog',await body(request,backlog,['category']),201);
      }
      if (is('PATCH','backlog')) {
        scoped(ctx,'edit');
        const v = await body(request,backlog);
        assertion(Object.keys(v).length > 0);
        return await mutate('edit','update_backlog',{...v,id:id(key),expected_revision:snapshotId(request)});
      }
      if (is('DELETE','backlog')) return await mutate('delete','delete_backlog',{id:id(key),expected_revision:snapshotId(request)});
      if (is('POST','backlog','move-to-period',6)) {
        scoped(ctx,'edit');
        const v = await body(request,{month_id:id,expected_month_revision:id},['month_id','expected_month_revision']);
        return await mutate('edit','backlog_to_entry',{...v,id:id(key),expected_revision:snapshotId(request)});
      }
      if (is('GET','savings',undefined,4)) {
        get();
        const history = (await db.read('months',{household_id:house})).map(periodNumbers).sort((a,b) => a.year-b.year || a.month-b.month || a.half-b.half);
        return json({balance: history.length ? rounded(savingsThroughPeriod(history, history.at(-1))) : 0,
          periods:history.map(({id,year,month,half,revision,saved,savings_opening_balance})=>({id,year,month,half,revision,saved,savings_opening_balance}))});
      }
      if (method === 'PATCH' && area === 'savings' && key === 'balance' && path.length === 5) {
        scoped(ctx,'edit');
        const v = await body(request,{month_id:id,savings_opening_balance:value=>amount(value,-1e15,1e15)},['month_id','savings_opening_balance']);
        return await mutate('edit','update_month',{...v,expected_revision:snapshotId(request)});
      }
      fail(404,'not_found');
    } catch (e) {
      if (e.apiStatus) return json({error:e.message},e.apiStatus);
      const known = [...rpcErrors].find(([code]) => e.message === code);
      if (known) return json({error:known[0]},known[1]);
      if (e.code === '42501') return json({error:'forbidden'},403);
      if (e.code === '40001') return json({error:'revision_conflict'},409);
      if (e.code === '23505') return json({error:'already_exists'},409);
      if (['23514','23502','23503','22P02'].includes(e.code)) return json({error:'invalid_payload'},400);
      return json({error:'upstream_failure'},502);
    }
  };
}
