// Household-scoped PostgREST reads; all writes use the transactional SQL API.
import {emptyForecast,forecast,rollingForecast,annualHorizon} from "../shared/forecast.mjs?v=3";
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
  let forecastPrefetch=null,forecastVersion=0;
  const invalidateForecast=()=>{forecastPrefetch=null;forecastVersion++;};
  const contextError = () => new Error('Контекст изменился. Откройте бюджет заново.');
  function ensure() { if (!context) throw new Error('Семья не выбрана'); return generation; }
  function check(epoch) { if (epoch !== generation) throw contextError(); }
  function remember(table, rows) { for (const row of [].concat(rows || [])) if (row) cache[table].set(row.id, row); return rows; }
  function revision(table, id) {
    const value = cache[table].get(id)?.revision;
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
  async function read(table, configure = query => query) {
    const epoch = ensure();
    try {
      const result = unwrap(await configure(sb.from(table).select('*').eq('household_id', context)));
      check(epoch); return remember(table, result);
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
      if (result.row && operation !== 'update_settings' && !operation.startsWith('delete_')) remember(table, result.row);
      if (operation === 'delete_entry' || operation === 'entry_to_backlog') cache.entries.delete(payload.id);
      if (operation === 'delete_backlog' || operation === 'backlog_to_entry') cache.backlog.delete(payload.id);
      if (operation === 'delete_month') cache.months.delete(payload.month_id);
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
  async function getSprintLinks({year,month,half},id=null) {
    const epoch=ensure(), family=context;
    const start=[year,month,half===1?10:25].map((n,i)=>String(n).padStart(i?2:4,'0')).join('-');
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
  async function readForecast(epoch,family) {
    if(!missingLinks.has('budget_member_forecast_read')){
      const response=await sb.rpc('budget_member_forecast_read',{p_house:family});
      check(epoch);
      if(['PGRST202','42883'].includes(response.error?.code))missingLinks.add('budget_member_forecast_read');
      else{
        const data=unwrap(response);
        if(data?.error)throw new Error(data.error);
        const {inputs,record}=data??{};
        if(!inputs||!record||!Array.isArray(inputs.goals)||!inputs.after||
          !Number.isSafeInteger(record.revision)||record.revision<0||
          (inputs.horizonCount!==undefined&&inputs.horizonCount!==annualHorizon(inputs.after))||
          ![record.active,record.draft].every(p=>p===null||Array.isArray(p)&&p.length>=1&&p.length<=25))
          throw new Error('invalid_forecast_payload');
        const goals=inputs.goals.map(({id,title,balance,target,due})=>({id,title,balance,target,due:due??''}));
        const legacy=inputs.legacyPlans??[];
        const skeleton=emptyForecast(inputs.after,goals,legacy,inputs.horizonCount??6);
        const view=rollingForecast(skeleton,record,goals,legacy),last=record.draft??record.active;
        return {revision:record.revision,...view,goals,rolling:record.rolling??null,
          result:forecast(view.draft??view.active,goals),
          ...(inputs.horizonCount?{calendar:{after:inputs.after,history:inputs.history??[]}}:{}),
          windowChanged:!!(last&&last[0]?.start!==skeleton[0].start)};
      }
    }
    // Upgrade-safe fallback for hosts that have not deployed the new RPC.
    const data=unwrap(await sb.functions.invoke('budget-member-forecast/v1/forecast',{
      method:'GET',headers:{'X-Budget-Household':family}}));check(epoch);
    return data;
  }
  function prefetchForecast(){
    if(!context)return;
    const epoch=generation,family=context;
    if(forecastPrefetch?.epoch===epoch&&Date.now()-forecastPrefetch.at<5000)return;
    const item={epoch,version:forecastVersion,at:Date.now(),promise:readForecast(epoch,family).catch(()=>null)};
    forecastPrefetch=item;
  }
  async function openForecastRead(epoch,family){
    const item=forecastPrefetch;forecastPrefetch=null;
    if(item?.epoch===epoch&&Date.now()-item.at<5000){
      const data=await item.promise;check(epoch);
      if(data&&item.version===forecastVersion)return data;
    }
    return readForecast(epoch,family);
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
        const data=await openForecastRead(epoch,family);check(epoch);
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
      for (const table of Object.values(cache)) table.clear(); pending.clear();invalidateForecast();
    },
    observe(table, value) { remember(table, value); invalidateForecast(); },
    atomic, getSprintLinks, writePotFunding, writePotContribution, writePotGoal, writePotBatch, forecastRequest, prefetchForecast,
    listMonths: () => read('months', q => q.order('year', { ascending: false }).order('month', { ascending: false }).order('half', { ascending: false })),
    async getMonth(id) {
      const epoch = ensure();
      const month = await read('months', q => q.eq('id', id).single());
      const entries = await read('entries', q => q.eq('month_id', id).order('type').order('category').order('planned', { ascending: false }));
      check(epoch); return { month, entries };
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
    listBacklog: () => read('backlog', q => q.order('category').order('planned', { ascending: false })),
    createBacklog: value => row('create_backlog', value),
    updateBacklog: (id, patch) => row('update_backlog', { id, expected_revision: revision('backlog', id), ...patch }),
    deleteBacklog: id => row('delete_backlog', { id, expected_revision: revision('backlog', id) }),
    backlogToEntry: (id, month_id) => row('backlog_to_entry', { id, expected_revision: revision('backlog', id), month_id, expected_month_revision: revision('months', month_id) }),
    quickExpense: value => atomic('quick_expense', { expected_revision: revision('months', value.month_id), ...value }),
    coverOverrun: value => atomic('cover_overrun', { expected_revision: revision('months', value.month_id), ...value }),
    updateSettings: (expected_revision, patch) => row('update_settings', { expected_revision, ...patch }),
  };
}
