// Household-scoped PostgREST reads; all writes use the transactional SQL API.
import {forecastSnapshot} from "../shared/forecast.mjs?v=5";
export function cloudErrorMessage(error) {
  const raw = String(error?.message || ''), code = String(error?.code || '');
  if (error?.userMessage === true) return raw;
  const messages = [
    ['revision_conflict', 'Данные изменились на другом устройстве. Ввод сохранён. Нажмите «Обновить данные», затем повторите правку.'],
    ['insufficient_funds', 'В выбранном источнике не хватает денег. Обновите данные и выберите другой источник.'],
    ['entry_has_pot_funding', 'Сначала отмените списание из кубышки.'],
    ['exceeds_unfunded_actual', 'Сумма превышает непокрытую часть траты.'],
    ['insufficient_pot_balance', 'В кубышке недостаточно денег.'],
    ['before_pots_cutover', 'Этот спринт закрыт до переноса кубышек.'],
    ['pots_legacy_savings_locked', 'Вносите накопления через кубышки.'],
    ['month_has_closure_history', 'В спринте есть история закрытия или переноса средств. Удалять его нельзя.'],
    ['sprint_already_closed', 'Спринт уже закрыт на другом устройстве. Обновите данные.'],
    ['invalid_cash_reconciliation', 'Остаток не сходится. Проверьте деньги и уже записанные операции прошлого спринта.'],
    ['invalid_sprint_closure', 'Закрыть можно только предыдущий спринт.'],
    ['month_has_savings_history', 'В этом спринте есть история накоплений. Его нельзя удалить.'],
    ['future_sprint', 'Фактический взнос можно внести после начала спринта.'],
    ['not_member', 'Нет доступа к семейному бюджету. Войдите заново.'],
    ['owner_required', 'Это действие доступно владельцу семьи.'],
    ['not_found', 'Запись уже удалена. Обновите данные; введённые значения останутся в черновике.'],
    ['request_mismatch', 'Запрос не совпал с предыдущей попыткой. Обновите данные и повторите действие.'],
    ['invalid_invite', 'Приглашение недействительно, истекло или уже использовано. Попросите новую ссылку.'],
    ['invalid_amount', 'Проверьте сумму: от нуля до триллиона рублей, не более двух знаков после запятой.'],
    ['invalid_source', 'Источник денег недоступен. Обновите данные и выберите другой.'],
    ['invalid_payload', 'Проверьте заполненные поля.'],
    ['Invalid login credentials', 'Неверная почта или пароль'],
    ['Email not confirmed', 'Подтвердите почту по ссылке в письме.'],
    ['User already registered', 'Этот аккаунт уже существует. Войдите с паролем.'],
    ['Password should', 'Пароль слишком короткий. Используйте не менее шести символов.'],
  ];
  for (const [match, message] of messages) if (raw.includes(match)) return message;
  if (code === 'PGRST202' || code === '42883') return 'Облачный бюджет ещё не настроен. Попросите владельца проверить настройку сервиса.';
  if (code === '23505') return 'Такой спринт уже создан. Обновите данные.';
  if (['23514','23502','23503'].includes(code)) return 'Проверьте поля и суммы, затем обновите данные и повторите действие.';
  if (['Контекст изменился', 'Семья не выбрана', 'Перечитайте данные', 'Введите ссылку или код приглашения'].some(prefix => raw.startsWith(prefix))) return raw;
  return 'Не удалось связаться с сервисом. Проверьте соединение и повторите попытку.';
}
export function createSupabaseAdapter({ client: sb, onError = () => {}, householdId = null,
  requestStore = globalThis.sessionStorage, uuid = () => crypto.randomUUID() } = {}) {
  let context = householdId, userId = null, generation = 0;
  const cache = { months: new Map(), entries: new Map(), backlog: new Map() };
  const pending = new Map(), missingLinks = new Set();
  let forecastVersion=0;
  const invalidateForecast=()=>{forecastVersion++;};
  const contextError = () => new Error('Контекст изменился. Откройте бюджет заново.');
  function ensure() { if (!context) throw new Error('Семья не выбрана'); return generation; }
  function check(epoch) { if (epoch !== generation) throw contextError(); }
  // Identity keys are never reused. Keep deletions scoped to the current session.
  const deleted = (table,row) => cache[table].get(row.id)?.deleted ||
    (table === 'entries' && cache.months.get(row.month_id)?.deleted);
  const older = (table,row) => row && (deleted(table,row) ||
    Number(row.revision) < Number(cache[table].get(row.id)?.revision));
  function remember(table, rows) {
    for (const row of [].concat(rows || [])) {
      if (row && !older(table,row)) cache[table].set(row.id, row);
    }
    return rows;
  }
  function revision(table, id) {
    const row = cache[table].get(id);
    const value = row && !deleted(table,row) ? row.revision : null;
    if (value == null) throw new Error('Перечитайте данные перед сохранением');
    return value;
  }
  function unwrap(result) { if (result.error) throw result.error; return result.data; }
  function report(error) {
    const reported = new Error(cloudErrorMessage(error));
    reported.userMessage = true;
    reported.code = error.code;
    if(Number.isInteger(error.context?.status)) reported.httpStatus=error.context.status;
    onError(reported); return reported;
  }
  async function read(table, configure = query => query, publish = true) {
    const epoch = ensure();
    try {
      const query = () => configure(sb.from(table).select('*',{count:'exact'}).eq('household_id', context));
      const first=query();
      const paged=typeof first.range==='function' && typeof first.order==='function';
      const response=await (paged ? first.order('id').range(0,999) : first);
      const result=unwrap(response);
      check(epoch);
      if(paged && Array.isArray(result)){
        const total=response.count;
        if(!Number.isSafeInteger(total))throw new Error('incomplete_read');
        while(result.length<total){
          const page=await query().order('id').range(result.length,result.length+999);
          const rows=unwrap(page);
          check(epoch);
          if(page.count!==total || !rows.length)throw new Error('revision_conflict');
          result.push(...rows);
        }
        if(new Set(result.map(row=>row.id)).size!==total || result.length!==total)
          throw new Error('revision_conflict');
      }
      check(epoch);
      if (!publish) return result;
      if (Array.isArray(result)) return remember(table, result.filter(row => !deleted(table,row)));
      if (result && deleted(table,result)) throw new Error('not_found');
      return remember(table,result);
    } catch (error) { check(epoch); throw report(error); }
  }
  async function atomic(operation, payload, custom) {
    const epoch = ensure(), family = context;
    invalidateForecast();
    const intent = Object.fromEntries(Object.entries(payload).filter(([key]) => !key.startsWith('expected_')));
    const key = 'budget-request:' + JSON.stringify([userId, family, operation, intent]);
    let request = pending.get(key);
    try { request ||= JSON.parse(requestStore?.getItem(key) || 'null'); } catch {}
    request ||= { id: uuid(), payload };
    const requestId = request.id; payload = request.payload; pending.set(key, request);
    try { requestStore?.setItem(key, JSON.stringify(request)); } catch {}
    const clear = () => {
      if (epoch !== generation || pending.get(key) !== request) return;
      pending.delete(key);
      try { if (JSON.parse(requestStore?.getItem(key) || 'null')?.id === requestId) requestStore.removeItem(key); } catch {}
    };
    try {
      const result = unwrap(await (custom ? custom(family,requestId,payload) :
        sb.rpc('budget_mutate', { household_id: family, request_id: requestId, operation, payload })));
      if(result?.error) {
        const error=new Error(result.error);error.code='PT409';throw error;
      }
      clear(); check(epoch); invalidateForecast();
      if (result.month) remember('months', result.month);
      const table = operation.includes('backlog') && operation !== 'backlog_to_entry' ? 'backlog'
        : operation.includes('month') ? 'months' : 'entries';
      if (result.row && operation !== 'update_settings' && !operation.startsWith('delete_')) {
        if (older(table,result.row)) throw Object.assign(new Error('revision_conflict'), {code:'40001'});
        remember(table, result.row);
      }
      if (operation === 'delete_entry' || operation === 'entry_to_backlog') cache.entries.set(payload.id,{id:payload.id,deleted:true});
      if (operation === 'delete_backlog' || operation === 'backlog_to_entry') cache.backlog.set(payload.id,{id:payload.id,deleted:true});
      if (operation === 'delete_month') cache.months.set(payload.month_id,{id:payload.month_id,deleted:true});
      return result;
    } catch (error) {
      // SQL rejection is definitive. Transport uncertainty retains the original UUID.
      if ((error.code && !String(error.code).startsWith('PGRST')) || (error.context?.status>=400&&error.context?.status<500)) clear();
      check(epoch); invalidateForecast(); throw report(error);
    }
  }
  async function readLink(name,payload,epoch) {
    if(missingLinks.has(name)) return {data:null};
    try {
      const result = await sb.rpc(name,payload);
      check(epoch);
      if (['PGRST202','42883'].includes(result.error?.code)) {missingLinks.add(name);return {data:null};}
      if(result.error||result.data?.error) return {data:null,unavailable:true};
      return {data:result.data};
    } catch {check(epoch);return {data:null,unavailable:true};}
  }
  function normalizeLinks(data, unavailable) {
    const keys=['projection','funding','contributions','reserve'];
    return {...Object.fromEntries(keys.map(key=>[key,data[key]?.error?null:data[key]??null])),
      unavailable:!!(unavailable||keys.some(key=>data[key]?.error))};
  }
  const monthsOrder = q => q.order('year', { ascending: false }).order('month', { ascending: false }).order('half', { ascending: false });
  const backlogOrder = q => q.order('category').order('planned', { ascending: false });
  const entriesOrder = id => q => q.eq('month_id', id).order('type').order('category').order('planned', { ascending: false });

  let retrySnapshotAt = 0;
  async function getSnapshot({year,month,half}) {
    const epoch = ensure(), name = 'budget_member_snapshot';
    let snapshot;
    if (Date.now() >= retrySnapshotAt) {
      try {
        const response = await sb.rpc(name,{p_house:context,p_year:year,p_month:month,p_half:half});
        check(epoch);
        if (response.error?.code === 'PGRST202') retrySnapshotAt = Date.now() + 60_000;
        else {
          snapshot = unwrap(response);
          snapshot.links = normalizeLinks(snapshot.links);
        }
      } catch (error) { check(epoch); throw report(error); }
    }
    if (!snapshot) {
      // Old schemas have no atomic read. Stage all rows until the controller accepts the load.
      const [months, backlog] = await Promise.all([
        read('months',monthsOrder,false), read('backlog',backlogOrder,false)
      ]);
      check(epoch);
      const found = months.find(m => m.year === year && m.month === month && m.half === half);
      const [entries,links] = await Promise.all([
        found ? read('entries',entriesOrder(found.id),false) : [],
        getSprintLinks({year,month,half},found?.id)
      ]);
      check(epoch);
      snapshot = {months,backlog,entries,links};
    }
    return {...snapshot, publish() {
      check(epoch);
      for (const table of Object.keys(cache)) {
        if (snapshot[table].some(row => older(table,row))) throw report(new Error('revision_conflict'));
      }
      for (const table of Object.keys(cache)) remember(table,snapshot[table]);
    }};
  }
  async function getSprintLinks({year,month,half},id=null) {
    const epoch=ensure(), family=context;
    const start=[year,month,half===1?10:25].map((n,i)=>String(n).padStart(i?2:4,'0')).join('-');
    const bundled=await readLink('budget_member_sprint_links',{p_house:family,p_start:start,p_month:id},epoch);
    if(!missingLinks.has('budget_member_sprint_links')){
      return normalizeLinks(bundled.data ?? {}, bundled.unavailable);
    }
    // Older databases retain their original four guarded entrypoints.
    const [projection,funding,contributions,reserve]=await Promise.all([
      readLink('budget_forecast_sprint',{p_house:family,p_start:start},epoch),
      id==null?{data:null}:readLink('budget_pots_funding_summary',{p_house:family,p_month:id},epoch),
      id==null?{data:null}:readLink('budget_pots_contribution_summary',{p_house:family,p_month:id},epoch),
      id==null?{data:null}:readLink('budget_pots_legacy_reserve',{p_house:family,p_month:id},epoch),
    ]);
    check(epoch);
    return {projection:projection.data,funding:funding.data,contributions:contributions.data,reserve:reserve.data,unavailable:!!(projection.unavailable||funding.unavailable||contributions.unavailable||reserve.unavailable)};
  }
  async function writePotFunding({month,entry,pot=null,amount=null,funding=null}) {
    const epoch=ensure(), operation=funding?'reverse':'fund';
    const payload={p_month:month,p_entry:entry,p_pot:pot,p_amount:amount,p_funding:funding,
      expected_entry_revision:revision('entries',entry)};
    const result=await atomic('pots_'+operation,payload,(family,request,original)=>{
      const {expected_entry_revision,...fields}=original;
      return sb.rpc('budget_pots_funding_write',{...fields,p_house:family,p_action:operation,p_request:request,p_entry_revision:expected_entry_revision});
    });
    check(epoch);
    const cachedEntry=cache.entries.get(entry), cachedMonth=cache.months.get(month);
    if(cachedEntry&&Number(cachedEntry.revision)<Number(result.entry_revision))
      remember('entries',{...cachedEntry,revision:result.entry_revision});
    if(cachedMonth&&Number(cachedMonth.revision)<Number(result.month_revision))
      remember('months',{...cachedMonth,revision:result.month_revision});
    return result;
  }
  async function writePotContribution({month,pot=null,amount=null,contribution=null}) {
    const epoch=ensure(), operation=contribution?'reverse':'record';
    const result=await atomic('contribution_'+operation,{p_month:month,p_pot:pot,p_amount:amount,
      p_contribution:contribution,expected_month_revision:revision('months',month)},(family,request,original)=>{
      const {expected_month_revision,...fields}=original;
      return sb.rpc('budget_pots_contribution_write',{...fields,p_house:family,p_action:operation,p_request:request,p_month_revision:expected_month_revision});
    });
    check(epoch);
    const cached=cache.months.get(month);
    if(cached&&Number(cached.revision)<Number(result.month_revision))
      remember('months',{...cached,revision:result.month_revision,saved:result.saved});
    return result;
  }
  async function writePotBatch({month,revision,rows,setPlan}) {
    return atomic('pot_contribution_batch',{p_month:month,p_revision:revision,p_rows:rows,p_set_plan:setPlan},
      (family,request,original)=>sb.rpc('budget_pots_contribution_batch',{...original,p_house:family,p_request:request}));
  }
  // One membership-guarded RPC; calculate the same forecast model locally.
  async function readForecast(epoch,family,year) {
    if(!missingLinks.has('budget_member_forecast_read')){
      const query=sb.rpc('budget_member_forecast_read',{p_house:family});
      let response=await (year && query.setHeader ? query.setHeader('X-Budget-Year',year) : query);
      check(epoch);
      // A proxy can reject a custom header at CORS preflight. Retry only
      // transport failure, never an authorization or SQL rejection.
      if(response.status===0 && year && query.setHeader)
        response=await sb.rpc('budget_member_forecast_read',{p_house:family});
      check(epoch);
      if(['PGRST202','42883'].includes(response.error?.code))missingLinks.add('budget_member_forecast_read');
      else{
        const data=unwrap(response);
        if(data?.error)throw new Error(data.error);
        const {inputs,record}=data??{};
        return forecastSnapshot(inputs,record);
      }
    }
    // Upgrade-safe fallback for hosts that have not deployed the new RPC.
    const data=unwrap(await sb.functions.invoke('budget-member-forecast/v1/forecast',{
      method:'GET',headers:{'X-Budget-Household':family}}));check(epoch);
    return data;
  }
  // If a mutation or a Realtime event arrived during the read, do not render
  // its outdated snapshot. Retry once, preserving the household generation.
  async function openForecastRead(epoch,family,year){
    for(let attempt=0;attempt<2;attempt++){
      const version=forecastVersion, data=await readForecast(epoch,family,year);
      check(epoch);
      if(version===forecastVersion)return data;
    }
    throw Object.assign(new Error('Перечитайте данные: прогноз изменился.'),{httpStatus:409});
  }
  async function forecastRequest(request) {
    const epoch=ensure(), family=context;
    const url=new URL(request.url), method=request.method;
    const route={
      'GET /v1/forecast':'/v1/forecast','PUT /v1/forecast/draft':'/v1/forecast/draft',
      'PUT /v1/forecast/template':'/v1/forecast/template',
      'POST /v1/forecast/apply':'/v1/forecast/apply',
    }[method+' '+url.pathname];
    if(!route||url.search) throw new Error('Недоступная операция прогноза.');
    try{
      const payload=method==='GET'?null:await request.json();check(epoch);
      const send=(requestId,body)=>sb.functions.invoke('budget-member-forecast'+route,{method,
        headers:{'X-Budget-Household':family,...(requestId?{'Idempotency-Key':requestId}:{})},
        ...(method==='GET'?{}:{body})});
      if(method==='GET'){
        const year=request.headers.get('X-Budget-Year');
        const data=await openForecastRead(epoch,family,year);check(epoch);
        return Response.json(data);
      }
      const result=await atomic('member_forecast_'+method+'_'+route,payload,
        (_family,requestId,body)=>send(requestId,body));
      check(epoch);return Response.json(result);
    }catch(error){
      check(epoch);
      const status=error.httpStatus??error.context?.status??(error.code==='42501'?403:undefined);
      const message=status===409?'План изменился. Откройте свежий прогноз и повторите.':cloudErrorMessage(error);
      return Response.json({error:message},{status:status>=400&&status<=599?status:502});
    }
  }
  async function writePotGoal(action,data) {
    return atomic('pot_goal_'+action,{data},(family,request,original)=>
      sb.rpc('budget_pots_goal_write',{p_house:family,p_request:request,p_action:action,p_data:original.data}));
  }
  const row = async (operation, payload) => (await atomic(operation, payload)).row;
  const entryPatch = value => ({ ...value, ...(Object.hasOwn(value, 'is_reserve') ? { is_reserve: value.is_reserve === true } : {}) });
  return {
    capabilities: { atomicOperations: ['quickExpense','coverOverrun'], reserveColumn: true },
    getContext: () => ({ householdId: context, generation }),
    setContext(value) {
      context = value?.householdId ?? null; userId = value?.userId ?? null; generation++;
      retrySnapshotAt = 0;
      for (const table of Object.values(cache)) table.clear(); pending.clear();invalidateForecast();
    },
    observe(table, value) { remember(table, value); invalidateForecast(); },
    atomic, getSnapshot, getSprintLinks,
    closeSprint: data => atomic('close_sprint',{...data,next_revision:revision('months',data.next_id)},(family,request,original)=>sb.rpc('budget_close_sprint',{p_house:family,p_request:request,p_data:original})),
    writePotFunding, writePotContribution, writePotGoal, writePotBatch, forecastRequest,
    listMonths: () => read('months', monthsOrder),
    async getMonth(id) {
      const epoch = ensure();
      const month = await read('months', q => q.eq('id', id).single());
      const entries = await read('entries', entriesOrder(id));
      check(epoch);
      if (older('months',month)) throw report(new Error('revision_conflict'));
      return { month, entries };
    },
    async createMonth(year, month, half, copyFromId) {
      try { return await row('create_month', { year, month, half, ...(copyFromId ? { copy_from_id: copyFromId, expected_revision: revision('months', copyFromId) } : {}) }); }
      catch (error) { if (error.code === '23505') return { error: 'exists' }; throw error; }
    },
    updateMonth: (id, patch) => row('update_month', { month_id: id, expected_revision: revision('months', id), ...patch }),
    deleteMonth: id => row('delete_month', { month_id: id, expected_revision: revision('months', id) }),
    createEntry: value => { const { month_id, ...fields } = entryPatch(value); return row('create_entry', { month_id, expected_revision: revision('months', month_id), is_reserve: false, ...fields }); },
    updateEntry: (id, patch, expectedRevision = revision('entries', id)) =>
      row('update_entry', { id, expected_revision: expectedRevision, ...entryPatch(patch) }),
    deleteEntry: id => row('delete_entry', { id, expected_revision: revision('entries', id) }),
    entryToBacklog: id => row('entry_to_backlog', { id, expected_revision: revision('entries', id) }),
    listBacklog: () => read('backlog', backlogOrder),
    createBacklog: value => row('create_backlog', value),
    updateBacklog: (id, patch) => row('update_backlog', { id, expected_revision: revision('backlog', id), ...patch }),
    deleteBacklog: id => row('delete_backlog', { id, expected_revision: revision('backlog', id) }),
    backlogToEntry: (id, month_id) => row('backlog_to_entry', { id, expected_revision: revision('backlog', id), month_id, expected_month_revision: revision('months', month_id) }),
    quickExpense: value => atomic('quick_expense', { expected_revision: revision('months', value.month_id), ...value }),
    coverOverrun: value => atomic('cover_overrun', { expected_revision: revision('months', value.month_id), ...value }),
    updateSettings: (expected_revision, patch) => row('update_settings', { expected_revision, ...patch }),
  };
}

// Cashback is a separate, household-scoped directory; no budget mutations.
export function createCashbackStore({client,uuid=()=>crypto.randomUUID()}) {
  let householdId=null,generation=0,baseOwners=[],knownOwners=[],loadedMonth=null,listVersion=0;
  const cache=new Map(),pending=new Map(),listeners=new Set(),monthCategories=new Map();
  const fail=()=>new Error('Контекст изменился. Откройте бюджет заново.');
  function ownersFrom(categories){
    const people=categories.filter(c=>!c.default&&!['shared','general'].includes(c.id)&&c.name.toLowerCase()!=='общие');
    return (people.length?people:categories).map(({id,name})=>({id,name}));
  }
  async function rpc(name,args,stamp){
    if(!householdId||stamp!==generation)throw fail();
    const result=await client.rpc(name,{p_house:householdId,...args});
    if(stamp!==generation)throw fail();
    if(result.error){
      if(result.error.code==='23505')throw new Error('Этот банк с таким названием карты уже добавлен.');
      if(result.error.message?.includes('invalid_cashback_month'))throw new Error('Месяц сменился. Откройте кэшбэк заново.');
      throw new Error(cloudErrorMessage(result.error));
    }
    return result.data;
  }
  function rememberCategories(month,rows){
    monthCategories.delete(month);monthCategories.set(month,rows.flatMap(row=>row.offers.map(offer=>offer.category)));
    if(monthCategories.size>2)monthCategories.delete(monthCategories.keys().next().value);
  }
  return {
    get owners(){return [...baseOwners,...knownOwners.filter(o=>!baseOwners.some(b=>b.id===o.id))];},
    get ready(){return householdId!==null;},
    get categories(){return [...new Set([...monthCategories.values()].flat())];},
    subscribe(listener){listeners.add(listener);return ()=>listeners.delete(listener);},
    setContext(id,categories=[]){
      const owners=ownersFrom(categories);
      if(id===householdId&&JSON.stringify(owners)===JSON.stringify(baseOwners))return;
      householdId=id;generation++;baseOwners=owners;knownOwners=[];loadedMonth=null;cache.clear();pending.clear();monthCategories.clear();
      listeners.forEach(fn=>fn());
    },
    async list(month){
      const stamp=generation,version=++listVersion;
      const rows=await rpc('budget_cashback_list',{p_month:month},stamp);
      if(!Array.isArray(rows))throw new Error('Не удалось загрузить кэшбэк.');
      if(version!==listVersion)return rows;
      cache.clear();loadedMonth=month;
      rememberCategories(month,rows);
      for(const row of rows)cache.set(row.id,row.revision);
      knownOwners=[...new Map(rows.map(row=>[row.owner,{id:row.owner,name:row.owner_name}])).values()];
      return rows;
    },
    async loadCategoryNames(month){
      if(monthCategories.has(month))return;
      const rows=await rpc('budget_cashback_list',{p_month:month},generation);
      if(!Array.isArray(rows))return;
      // Directory suggestion read must not replace the selected month's revision cache.
      if(!monthCategories.has(month))rememberCategories(month,rows);
    },
    async save(month,card){
      if(month!==loadedMonth)throw new Error('Откройте месяц заново перед сохранением.');
      const stamp=generation,key=JSON.stringify([card.owner,card.bank,card.label]),id=card.id??pending.get(key)??uuid();
      const expected=card.id?cache.get(id):0;
      if(expected==null)throw new Error('Обновите данные перед сохранением.');
      if(!card.id)pending.set(key,id);
      const data=await rpc('budget_cashback_write',{p_month:month,p_id:id,p_expected:expected,p_action:'save',p_card:{owner:card.owner,bank:card.bank,label:card.label,offers:card.offers}},stamp);
      pending.delete(key);cache.set(id,data.revision);
      return {...card,id};
    },
    async remove(month,id){
      if(month!==loadedMonth||!cache.has(id))throw new Error('Обновите данные перед удалением.');
      await rpc('budget_cashback_write',{p_month:month,p_id:id,p_expected:cache.get(id),p_action:'remove',p_card:null},generation);
      cache.delete(id);
    }
  };
}
