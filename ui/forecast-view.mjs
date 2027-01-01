import {sumBy,cloudSummary,businessDate,periodRange} from '../shared/domain.mjs';
import {openPad} from './amount-pad.mjs';
import { amountField as amount, prepareAmounts } from './amount-fields.mjs?v=4';
import { paymentProposal,forecast,paymentsFor,calendarYears,annualRows,firstAnnualYear,annualEmptyRows,fillAnnualPlan,emptyAnnualRow } from '../shared/forecast.mjs?v=5';
import {openForecastReport} from './forecast-report.mjs?v=4';
import {openReplanDialog,renderGoalCards,goalMeter} from './forecast-replan.mjs';
import {compareGoals,goalProgress} from '../shared/forecast-replan.mjs';
const fmt = new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
const days = new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',year:'numeric'});
const short = new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short'});
const date = value=>new Date(value+'T12:00:00');
const pretty = value=>short.format(date(value));
const range = (start,end)=>days.formatRange(date(start),date(end));
const rub = value=>fmt.format(value)+' ₽';
const esc = value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');


export function sprintSummary({income,mandatory,living,planned,incomeLabel='Плановый доход'}, editable=false) {
  const free=Math.round((income-mandatory-living-planned)*100)/100;
  const metric=(title,value,key)=>`<${key?'button':'div'} class="forecast-metric${!key&&value<0?' is-deficit':!key&&value>0&&title==='Свободно'?' is-surplus':''}"${key?` type="button" value="${value}" data-forecast="${key}" aria-label="Редактировать: ${title}"`:''}><span>${title}</span><b>${rub(value)}</b></${key?'button':'div'}>`;
  return `<div class="forecast-summary${editable?'':' forecast-summary-current'}" role="group" aria-label="${incomeLabel==='Плановый доход'?'План спринта':'Сводка спринта'}">${metric(incomeLabel,income,editable&&'income')}${metric('Платежи',mandatory,editable&&'mandatory')}${metric('На жизнь',living,editable&&'living')}${metric('Взносы',planned,editable&&'pots')}${metric(free<0?'Дефицит':'Свободно',free)}</div>`;
}

export function sprintOverview(state, planned, projection) {
  const future=periodRange(state.year,state.month,state.half).start>businessDate(),started=state.monthId!=null&&!future;
  if(started){
    const summary=cloudSummary(state);
    return {started,income:summary.available,mandatory:summary.mandatoryUsed,living:summary.allocated,
      planned:summary.reserved,incomeLabel:state.savingsDetail?.funding||state.carry_in||state.carry_out?'Поступления':'Доход'};
  }
  return {started,future,income:projection?.plannedIncome??(future?0:state.monthId!=null?state.income:0),
    incomeLabel:future||projection?.plannedIncome!=null?'Плановый доход':'Доход',
    mandatory:projection?.mandatoryPlan??sumBy(state.entries.filter(e=>e.type==='mandatory'),e=>e.planned),
    living:projection?.livingPlan??sumBy(state.entries.filter(e=>e.type==='planned'),e=>e.planned),
    planned:future&&projection?sumBy(projection.potTargets??[],x=>x.amount):planned};
}

export function currentSprintSummary(state, planned, projection) {
  const overview=sprintOverview(state,planned,projection);
  if(overview.future&&!projection)return '<p class="forecast-meta">Будущий спринт ещё не запланирован.</p>';
  return sprintSummary(overview);
}

// Shared tile content for the real and offline current savings views.
export function renderActualPotGoals(host, goals){
  for(const el of host.querySelectorAll('[data-actual-goal]')){
    const g=goals.find(g=>String(g.id)===el.dataset.actualGoal);
    if(!g)continue;
    const v=g.progress.after;
    el.hidden=false;
    el.innerHTML=v.remaining===null?'<small>Факт оплат недоступен</small>':
      `${g.mode==='payments'?goalMeter(g.target,v.paid,v.balance,g.title):''}<span class="linked-goal-values">${g.mode==='payments'?`<span>Оплачено<b>${rub(v.paid)}</b></span>`:''}<span>Ещё накопить<b>${rub(v.remaining)}</b></span></span>`;
  }
}

export function contributionTile(actual,plan,complete,canEdit,action='data-batch'){
  return `<section class="linked-contribution-progress" aria-label="Прогресс взносов за спринт">
    <div class="linked-contribution-body"><span class="forecast-meta">Взносы за спринт</span>
      <strong>${plan?rub(actual).replace(/\s*₽$/u,'')+' / '+rub(plan):rub(actual)+' · без плана'}${complete?' <span class="pots-status done" aria-label="Все взносы по плану выполнены">✓</span>':''}</strong>
      ${plan>0?`<progress value="${Math.min(actual,plan)}" max="${plan}" aria-label="Внесено за спринт"></progress>`:''}
      ${plan>0&&actual>=plan&&!complete?'<small class="forecast-meta">Есть невыполненные взносы</small>':''}
    </div>${canEdit?`<button type="button" class="confirm-cancel" ${action}>Изменить взносы</button>`:''}</section>`;
}

// Two views of the same ledger, not separate savings stores.
export function installSavingsTabs(parent,current,plan){
  const nav=document.createElement('div');nav.className='savings-tabs';nav.setAttribute('role','group');nav.setAttribute('aria-label','Раздел накоплений');
  nav.innerHTML='<button type="button" class="cat-tab" data-savings-view="now">Сейчас</button><button type="button" class="cat-tab" data-savings-view="plan">План</button>';
  parent.insertBefore(nav,current);
  let mode='now';
  function show(next=mode,active=true){
    mode=next;nav.hidden=!active;current.hidden=!active||mode!=='now';plan.hidden=!active||mode!=='plan';nav.dataset.mode=mode;
    for(const b of nav.querySelectorAll('button'))b.setAttribute('aria-pressed',String(b.dataset.savingsView===mode));
  }
  nav.addEventListener('click',e=>{const b=e.target.closest('[data-savings-view]');if(b)show(b.dataset.savingsView);});
  show();return {show,nav};
}

export function installForecastView({panel,request,afterApply,flash,goalCursor=false,onGoalProgress}) {
  let snapshot, visible=false, selectedYear=null, saving=false, loading=null, goalDate="", goalsOpen=true;
  const details = new Set(), incomeOpen=new Set(), allPots=new Set(), datesOpen=new Set(), paymentOpen=new Map();
  const dialog = document.createElement('dialog');
  dialog.className='pots-dialog forecast-dialog';
  dialog.setAttribute('aria-labelledby','forecast-dialog-title');
  document.body.append(dialog);

  const currentSelection=()=>visible && snapshot?.calendar?.historyYear ? selectedYear : null;
  async function call(path='/v1/forecast', method='GET', body, year=currentSelection()) {
    // A caller provides either the offline demo or a family-scoped transport.
    const response=await request(new Request('https://budget-demo.invalid'+path,{ method,
      ...(method==='GET' && {headers:{'X-Budget-Year':String(year??'current')}}),
      ...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})}));
    const data=await response.json();
    if(!response.ok) throw new Error(data.error);
    if(method!=='GET'&&!data.result&&snapshot) {
      // The write already succeeded. Render the receipt without retrying a write
      // if an optional read or the separate app refresh fails.
      try{return await call();}catch{
        const active=data.active??snapshot.active;
        return {...snapshot,...data,active,autoStarts:[],hasSavedDraft:!!data.draft,needsSave:false,
          result:forecast(data.draft??active,snapshot.goals)};
      }
    }
    return data;
  }
  function warning(w, goals) {
    const title=goals.get(w.id)?.title;
    if(w.kind==='cash') return `<li>${pretty(w.date)} · Нехватка ${rub(w.amount)}</li>`;
    return `<li>${pretty(w.date)} · ${esc(title)} · ${w.kind==='payment'?'Оплата':'Взнос'}: не хватает ${rub(w.amount)}</li>`;
  }
  function pastCard(row) {
    const h=row.history;
    const label=row.status==='current'?'Текущий · факт':row.status==='past'?'История':'Не запланировано';
    const value=n=>n==null?'—':rub(n);
    const pairs=[['Доход','income'],['Обязательные','mandatory'],['Жизнь','living'],['Взносы','contribution'],['Оплаты из кубышек','payment']];
    return `<details class="forecast-historical ${row.status==='current'?'forecast-current':''}">
      <summary><strong>${encRange(row)}</strong><small>${label}</small></summary>
      <div class="forecast-body">${h?`<div class="forecast-ledger"><span></span><b>План</b><span aria-label="${row.status==='current'?'Факт на сегодня':'Факт'}">Факт</span>${pairs.map(([title,key])=>`<span>${title}</span><b>${value(h[key+'Plan'])}</b><span>${value(h[key+'Actual'])}</span>`).join('')}</div>`:'<div class="forecast-meta">Нет записанных данных</div>'}</div>
    </details>`;
  }
  const padButton=(action,value,label,content,attrs='')=>`<button type="button" class="forecast-movement-edit" data-forecast="${action}" value="${value}" aria-label="${esc(label)}" ${attrs}>${content}</button>`;
  const extraDate=(key,value,s,label)=>`<input data-forecast-date="${key}" type="date" min="${s.start}" max="${s.end}" value="${value}" aria-label="${esc(label)}" required>`;
  function showGoalCursor(){
    if(!goalCursor||!snapshot)return;
    const plan=snapshot.draft??snapshot.active,goals=snapshot.goals??snapshot.result.goals;
    // The cursor uses exactly the forecast and goal progress calculation that mass replanning uses.
    const options=plan.filter(p=>!emptyAnnualRow(p)&&(!selectedYear||p.year===selectedYear));
    if(!options.some(p=>p.end===goalDate))goalDate=options[0]?.end??'';
    const target=panel.querySelector('.forecast-goal-cursor-host');
    if(!target)return;
    onGoalProgress?.(goals.filter(g=>g.target>0).map(g=>({...g,mode:g.goal_mode==='payments'?'payments':'balance',
      progress:goalProgress(g,{mode:g.goal_mode==='payments'?'payments':'balance'},snapshot.result,snapshot.result,'now',snapshot.paymentActuals)})));
    if(!plan.length){target.innerHTML='<p class="forecast-meta">Нет будущих спринтов для прогноза.</p>';return;}
    const {assessment,beforeResult,afterResult}=compareGoals(plan,plan,goals,selectedYear??options[0]?.year??plan[0].year);
    const byId=new Map(goals.map(g=>[g.id,g]));
    const progress=asOf=>assessment.map(g=>({...g,progress:goalProgress(byId.get(g.id),g,beforeResult,afterResult,asOf,snapshot.paymentActuals)}));
    if(!goalDate){target.innerHTML='<p class="forecast-meta">Нет будущих спринтов для прогноза.</p>';return;}
    target.innerHTML=`<details class="forecast-goals-disclosure" ${goalsOpen?'open':''}><summary>Цели по плану</summary><label class="forecast-meta">Прогноз на конец спринта<select aria-label="Прогноз целей на конец спринта" class="forecast-goal-date">${options.map(p=>`<option value="${p.end}" ${p.end===goalDate?'selected':''}>${esc(range(p.start,p.end))}</option>`).join('')}</select></label><p class="forecast-meta">${snapshot.draft?'Прогноз по черновику, план ещё не применён.':'Прогноз по действующему плану, не факт.'}</p><div class="replan-goal-list forecast-goal-grid">${renderGoalCards(progress(goalDate),{now:false,cursor:goalDate})}</div></details>`;
    target.querySelector('details').ontoggle=e=>{if(e.target.isConnected)goalsOpen=e.target.open;};
    target.querySelector('select').onchange=e=>{goalDate=e.target.value;showGoalCursor();};
  }
  function render() {
    if(!visible||!snapshot||saving) return;
    const {result,draft,active}=snapshot, plan=draft??active;
    const autoStarts=new Set(snapshot.autoStarts??[]);
    const goals=new Map(result.goals.map(p=>[p.id,p]));
    const years=snapshot.calendar?calendarYears(snapshot):[];
    if(years.length&&!years.includes(selectedYear))selectedYear=years.includes(Math.max(firstAnnualYear,snapshot.calendar.after.year))?Math.max(firstAnnualYear,snapshot.calendar.after.year):years.at(-1);
    const calendar=years.length?annualRows(snapshot,selectedYear):null;
    const empty=calendar?annualEmptyRows(plan,selectedYear):[];
    const warnings=result.rows.flatMap(s=>s.warnings);
    const periodBody=(r,i)=>{
        const s=plan[i], contributions=new Map(s.contributions.filter(x=>x.amount>0).map(x=>[x.id,x.amount]));
        const total=Object.values(r.balances).reduce((a,b)=>a+b,0);
        const payments=r.paymentResults??paymentsFor(s).map(p=>({...p,paid:r.paid>=p.amount?p.amount:0}));
        const shown=result.goals.filter(g=>allPots.has(i)||r.balances[g.id]>0||contributions.has(g.id)||payments.some(p=>p.id===g.id));
        const skipped=new Set(r.warnings.filter(w=>w.kind==='contribution').map(w=>w.id));
        const movement=g=>{
          const contribution=contributions.get(g.id)??0;
          const outgoing=payments.filter(p=>p.id===g.id);
          const paid=outgoing.reduce((sum,p)=>sum+p.paid,0);
          const unpaid=outgoing.reduce((sum,p)=>sum+p.amount-p.paid,0);
          const paymentText=(paid?`<span data-movement="payment" class="forecast-payment">−${rub(paid)}</span>`:'')+
            (unpaid?`<span data-movement="payment" class="forecast-payment">−${rub(unpaid)} <small>не учтено</small></span>`:'');
          return padButton('contribution',contribution,'Взнос: '+g.title,contribution?`+${rub(contribution)}${skipped.has(g.id)?' <small>не учтено</small>':''}`:paymentText?'＋':'—',`data-pot="${g.id}" data-movement="contribution"`)+
            (paymentText?padButton('payments',0,'Траты: '+g.title,paymentText,`data-pot="${g.id}" aria-expanded="${paymentOpen.get(i)===g.id}"`):'');
        };
        const selected=result.goals.find(g=>g.id===paymentOpen.get(i));
        const paymentEditor=paymentOpen.has(i)?`<div class="forecast-payment-editor">
          <label>Оплаты из кубышки <select data-forecast-payment-pot aria-label="Кубышка для оплаты"><option value="">Выбрать кубышку</option>
          ${result.goals.map(g=>`<option value="${g.id}" ${g.id===selected?.id?'selected':''}>${esc(g.title)}</option>`).join('')}</select></label>
          ${selected?`${paymentsFor(s).map((p,j)=>p.id===selected.id?`<div class="forecast-payment-row" data-pay-key="${j}">
            ${padButton('payment',p.amount,'Сумма оплаты: '+selected.title,rub(p.amount),`data-pay="${j}"`)}
            ${extraDate('p'+j,p.date,s,'Дата оплаты: '+selected.title)}
            <button type="button" class="pots-quiet" data-forecast="remove-payment" data-pay="${j}" aria-label="Удалить оплату: ${esc(selected.title)}">×</button></div>`:'').join('')}
          <button type="button" class="confirm-cancel" data-forecast="add-payment" data-pot="${selected.id}" value="0">+ Оплата</button>`:''}</div>`:'';
        return `<div class="forecast-body">
          ${sprintSummary({income:r.income,mandatory:s.mandatory.amount,living:s.living.amount,planned:r.planned},true)}
          ${incomeOpen.has(i)?`<div class="forecast-extra">
            ${s.income.map((row,j)=>`<div class="forecast-extra-row"><span>Поступление ${j+1}</span>${padButton('receipt',row.amount,'Поступление '+(j+1),rub(row.amount),`data-receipt="${j}"`)}${extraDate('i'+j,row.date,s,'Дата поступления '+(j+1))}</div>`).join('')}
          </div>`:''}
          <div class="forecast-edit-total"><span>К концу спринта</span><strong class="forecast-period-total">${rub(total)}</strong></div>
          <div class="forecast-ledger">
            <span></span><b>Накопится</b><span aria-label="Движение по плану">Движение</span>
            ${shown.map(g=>`<span>${esc(g.title)}</span><b data-balance="${g.id}">${r.balances[g.id]>0?rub(r.balances[g.id]):'—'}</b>
              <span data-movements="${g.id}">${movement(g)}</span>`).join('')}
          </div>
          <div class="forecast-card-tools"><button type="button" class="forecast-dates-button" data-forecast="dates" aria-expanded="${datesOpen.has(i)}">Даты операций</button>
          <button type="button" class="forecast-dates-button" data-forecast="select-payment" aria-expanded="${paymentOpen.has(i)}">Оплата из кубышки</button></div>${paymentEditor}
          ${datesOpen.has(i)?`<div class="forecast-extra">${[[ 'Обязательные','m',s.mandatory.date],['На жизнь','l',s.living.date],['Взносы','t',s.transferDate]].map(([label,key,value])=>`<label class="forecast-extra-row"><span>${label}</span>${extraDate(key,value,s,'Дата: '+label)}</label>`).join('')}</div>`:''}
          ${r.paid?`<dl><div><dt>Оплаты по прогнозу</dt><dd>${rub(r.paid)}</dd></div></dl>`:''}
          ${r.warnings.length?`<ul class="forecast-warnings">${r.warnings.map(x=>warning(x,goals)).join('')}</ul>`:''}
          </div>`;
      };
    const periodCard=(r,i)=>`<details data-period="${i}" ${details.has(i)?'open':''}>
      <summary><strong>${encRange(plan[i])}</strong>${autoStarts.has(plan[i].start)?'<small>Из шаблона</small>':'<small>Прогноз</small>'}</summary>
      ${details.has(i)?periodBody(r,i):''}</details>`;
    panel.innerHTML=`
      <div class="forecast-head"><h2 class="forecast-title">План вперёд</h2>
        <div class="forecast-head-actions"><span class="forecast-badge ${draft?'is-draft':''}">${draft?'Черновик':'Действующий план'}</span>${calendar&&plan.some(s=>s.year===selectedYear&&!emptyAnnualRow(s))&&(snapshot.goals??result.goals).length?'<button type="button" class="forecast-primary forecast-replan-open" data-forecast="replan">Перепланировать</button>':''}</div></div>
      ${calendar?`<div class="forecast-year-tabs" role="group" aria-label="Год">${years.map(y=>`<button type="button" class="confirm-cancel" data-forecast="year" data-year="${y}" aria-pressed="${selectedYear===y}">${y}</button>`).join('')}</div>`:''}
      <button type="button" class="forecast-primary forecast-report-top" data-forecast="report">График</button>
      <p class="forecast-meta forecast-range">${range(result.start,result.end)}</p>
      ${calendar&&empty.length?`<button type="button" class="confirm-cancel" data-forecast="fill-year">Спланировать ${selectedYear}</button>`:''}
      ${!calendar&&snapshot.rolling?`<details class="forecast-templates"><summary>Шаблоны</summary>
        <div class="forecast-toolbar">${[1,2].map(half=>`<button type="button" class="confirm-cancel" data-forecast="template"
          data-half="${half}">С ${half===1?'10-го':'25-го'}${snapshot.rolling.halves[half]?' ✓':''}</button>`).join('')}</div>
      </details>`:''}
      ${warnings.length ? `<details class="forecast-alert"><summary>${warning(warnings[0],goals).slice(4,-5)}${warnings.length>1?` · +${warnings.length-1}`:''}
        <span>Посмотреть план</span></summary><div class="forecast-options"></div></details>` : ''}
      ${goalCursor?'<section class="forecast-goal-cursor-host"></section>':''}
      <h2 class="forecast-title">${calendar?'Спринты':'Шесть спринтов'}</h2>
      <div class="forecast-periods">${calendar?`
        ${selectedYear===firstAnnualYear?plan.map((s,i)=>s.start<firstAnnualYear+'-01-01'?`<div class="forecast-month">Переходный спринт</div>${periodCard(result.rows[i],i)}`:'').join(''):''}
        ${calendar.map((row,i)=>`${i%2===0?`<h3 class="forecast-month">${date(row.start).toLocaleDateString('ru-RU',{month:'long'})}</h3>`:''}${row.forecastIndex!==undefined?periodCard(result.rows[row.forecastIndex],row.forecastIndex):pastCard(row)}`).join('')}`:
          result.rows.map(periodCard).join('')}</div>
      ${draft?`<div class="forecast-toolbar">${(snapshot.hasSavedDraft??!!draft)?`<button type="button" class="pots-quiet" data-forecast="discard">Отменить черновик</button>`:''}
      <button type="button" class="forecast-primary" data-forecast="apply">Применить план</button></div>`:''}
      <button type="button" class="forecast-primary forecast-report-open" data-forecast="report">График накоплений и оплат</button>`;
    showGoalCursor();
    const alert=panel.querySelector('.forecast-alert');
    const proposal = w => {
      const {changes,uncovered}=paymentProposal(plan,snapshot.goals??result.goals,w);
      const steps=changes.map(c=>`<div>${encRange(c)} · <b>+${rub(c.amount)}</b></div>`).join('');
      return `${steps?`<p>Дополнительные взносы из свободного плана</p>${steps}`:''}
        ${uncovered?`<p>Не покрыто: ${rub(uncovered)}. ${w.kind==='payment'?'Больше безопасных взносов до оплаты нет.':'Проверьте даты доходов и расходов.'}</p>`:'<p>Нехватка покрывается полностью.</p>'}`;
    };
    alert?.addEventListener('toggle',()=>{
      if(!alert.open || !alert.isConnected || alert.dataset.loaded)return;
      alert.dataset.loaded='true';
      const target=alert.querySelector('.forecast-options');
      target.innerHTML=`<section>${proposal(warnings[0])}</section>`+warnings.slice(1).map((w,i)=>
        `<details data-warning="${i+1}"><summary>${warning(w,goals).slice(4,-5)}</summary><section></section></details>`).join('')+
        '<small>Варианты рассчитаны по отдельности. План не изменён.</small>';
      target.querySelectorAll('[data-warning]').forEach(detail=>detail.addEventListener('toggle',()=>{
        if(detail.open && !detail.dataset.loaded && detail.isConnected){
          detail.dataset.loaded='true'; detail.querySelector('section').innerHTML=proposal(warnings[Number(detail.dataset.warning)]);
        }
      }));
    });
    panel.querySelectorAll('details[data-period]').forEach(el=>el.addEventListener('toggle',()=>{
      if (!el.isConnected) return;
      const i=Number(el.dataset.period), body=el.querySelector('.forecast-body');
      if(el.open){
        details.add(i);
        if(!body)el.insertAdjacentHTML('beforeend',periodBody(result.rows[i],i));
      }else{details.delete(i);body?.remove();}
    }));
  }
  function encRange(s){return esc(range(s.start,s.end));}
  function showDialog(title, body, primary, submit) {
    dialog.innerHTML=`<form><h2 id="forecast-dialog-title">${title}</h2>${body}
      <p class="pots-error" role="alert"></p>
      <div class="pots-actions"><button type="button" data-close>Отмена</button><button type="submit">${primary}</button></div></form>`;
    const form=dialog.firstElementChild, button=form.querySelector('button[type=submit]');
    form.querySelector('[data-close]').onclick=()=>dialog.close();
    form.onsubmit=async event=>{
      event.preventDefault();button.disabled=true;
      try{await submit(new FormData(form));dialog.close();render();if(primary==='Применить')await afterApply();}
      catch(error){if(dialog.open) form.querySelector('.pots-error').textContent=error.message;else flash(error.message,true);}
      finally{button.disabled=false;}
    };
    prepareAmounts(dialog, dialog.querySelector('h2').textContent);
    dialog.showModal();
    return form;
  }
  async function saveEdit(i,base,mutate) {
    if(saving||!visible||snapshot!==base){flash('План обновился. Повторите изменение.',true);return false;}
    const plan=structuredClone(base.draft??base.active), sprint=plan[i];
    mutate(sprint);
    if(JSON.stringify(sprint)===JSON.stringify((base.draft??base.active)[i]))return;
    saving=base;
    panel.setAttribute('aria-busy','true');
    const controls=[...panel.querySelectorAll('button,input,select')].filter(el=>!el.disabled);
    controls.forEach(el=>el.disabled=true);
    let failed=false;
    try{
      const data=await call('/v1/forecast/draft','PUT',{revision:base.revision,plan});
      if(snapshot===base&&visible){snapshot=data;flash('Черновик сохранён');}
    }catch(error){failed=true;if(visible)flash(error.message,true);}
    finally{
      if(saving===base){
        saving=false;panel.removeAttribute('aria-busy');
        controls.forEach(el=>el.disabled=false);
        if(visible){if(failed)await open();else render();}
      }
    }
    return !failed;
  }
  const editAmount=(button,i,mutate,event)=>{
    const base=snapshot;
    openPad(button,{title:'Спринт · '+encRange((base.draft??base.active)[i]),
      label:button.getAttribute('aria-label')||button.textContent,commit:async value=>{
        const restore=button===document.activeElement;
        const ok=await saveEdit(i,base,s=>mutate(s,value));
        // The calculator restores focus before saving; the redraw replaces that button.
        if(restore&&document.activeElement===document.body){
          const replacement=[...panel.querySelectorAll(`details[data-period="${i}"] button[data-forecast]`)]
            .find(el=>Object.entries(button.dataset).every(([key,v])=>el.dataset[key]===v));
          replacement?.focus({preventScroll:true});
        }
        return ok;
      }},event);
  };
  function editPayments(s,mutate){
    const list=paymentsFor(s).map(p=>({...p}));
    mutate(list);
    s.payment=null;s.payments=list;
  }
  panel.addEventListener('change',event=>{
    if(event.target.matches('[data-forecast-payment-pot]')&&!saving){
      paymentOpen.set(Number(event.target.closest('[data-period]').dataset.period),Number(event.target.value));render();return;
    }
    const input=event.target.closest('[data-forecast-date]');
    if(!input||!input.checkValidity()||saving)return;
    const i=Number(input.closest('[data-period]').dataset.period), key=input.dataset.forecastDate, value=input.value;
    void saveEdit(i,snapshot,s=>{
      if(key==='t')s.transferDate=value;
      else if(key==='m')s.mandatory.date=value;
      else if(key==='l')s.living.date=value;
      else if(key.startsWith('i'))s.income[Number(key.slice(1))].date=value;
      else if(key.startsWith('p'))editPayments(s,list=>{list[Number(key.slice(1))].date=value;});
    });
  });
  function replanYear(year){
    const base=snapshot;
    openReplanDialog(dialog,base,year,async plan=>{
      if(!visible||snapshot!==base||saving||loading)throw new Error('План обновился. Закройте окно и откройте его снова.');
      // Save a single complete draft, then use the existing atomic publication.
      // An unknown response is reconciled by reading; never retry the write blindly.
      saving=base;
      panel.setAttribute('aria-busy','true');
      let saved=false,applied=false;
      try{
        const next=await call('/v1/forecast/draft','PUT',{revision:base.revision,plan});
        if(!visible||saving!==base||snapshot!==base)return;
        snapshot=next;saved=true;
        const published=await call('/v1/forecast/apply','POST',{revision:next.revision});
        if(!visible||saving!==base||snapshot!==next)return;
        snapshot=published;applied=true;
        flash('Будущие спринты перепланированы');
      }catch(error){
        if(!visible||saving!==base)return;
        flash(saved?'Черновик сохранён. Публикация не подтверждена: '+error.message:'Перепланирование не подтверждено: '+error.message,true);
      }finally{
        if(saving===base){
          saving=false;panel.removeAttribute('aria-busy');
          if(visible){if(applied)render();else await open();}
        }
      }
      if(applied)try{await afterApply();}catch(error){flash('План применён. Обновите сводку: '+error.message,true);}
    });
  }
  function editYear(year){
    const plan=structuredClone(snapshot.draft??snapshot.active), empty=annualEmptyRows(plan,year);
    if(!empty.length)return;
    const revision=snapshot.revision, sources=snapshot.annualSources?.[year]??{};
    const fields=(half)=>{
      const source=sources[half], prefix=half+'-';
      const previous=value=>value?(' · было '+rub(value)):'';
      const cell=(key,title,value)=>`<span>${esc(title)}</span>${amount(prefix+key,value||'',title+' · '+(half===1?'10-го':'25-го'))}`;
      return `<details open><summary>С ${half===1?'10-го':'25-го'} · ${empty.filter(r=>r.half===half).length}</summary>
        <div class="forecast-template-fields">
        ${cell('i0','Первое поступление',source?.income[0])}
        ${cell('i1','Второе поступление',source?.income[1])}
        ${cell('m','Обязательные'+previous(source?.mandatory),0)}
        ${cell('l','На жизнь',source?.living)}</div>
        <details><summary>Взносы</summary><div class="forecast-template-fields">
        ${snapshot.goals.map(g=>{
          const prior=source?.contributions.find(c=>c.id===g.id)?.amount;
          return cell('c'+g.id,g.title+previous(prior),0);
        }).join('')}</div></details>
      </details>`;
    };
    showDialog('Спланировать '+year,`
      <p class="forecast-meta">Только пустые спринты: ${empty.length}. Доход и жизнь из доступного прошлогоднего плана; платежи и взносы укажите заново.</p>
      ${[1,2].filter(half=>empty.some(r=>r.half===half)).map(fields).join('')}
      <label class="forecast-review"><input type="checkbox" required> Проверил доходы, обязательные платежи и взносы</label>`,
      'Сохранить черновик',async f=>{
        const pattern=half=>{
          if(!empty.some(r=>r.half===half))return null;
          const value=key=>Number(f.get(half+'-'+key)||0);
          return {income:[value('i0'),value('i1')],mandatory:value('m'),living:value('l'),
            contributions:snapshot.goals.map(g=>({id:g.id,amount:value('c'+g.id)})).filter(c=>c.amount)};
        };
        const proposed=fillAnnualPlan(plan,year,{1:pattern(1),2:pattern(2)},snapshot.goals);
        snapshot=await call('/v1/forecast/draft','PUT',{revision,plan:proposed});
        flash('Черновик года сохранён');
      });
  }
  function editTemplate(half){
    const settings=snapshot.rolling;
    if(!settings||![1,2].includes(half))return;
    const template=settings.halves[half];
    const fields=[
      ['i0','Первое поступление',template?.income[0]],['i1','Второе поступление',template?.income[1]],
      ['m','Обязательные',template?.mandatory],['l','На жизнь',template?.living],
      ...snapshot.goals.map(g=>['c'+g.id,'Взнос: '+g.title,template?.contributions.find(c=>c.id===g.id)?.amount]),
    ];
    const save=async value=>{
      snapshot=await call('/v1/forecast/template','PUT',{revision:settings.revision,half,template:value});
    };
    const form=showDialog('Шаблон с '+(half===1?'10-го':'25-го'),`
      <div class="forecast-template-fields">${fields.map(([key,title,value])=>
        `<span>${esc(title)}</span>${amount(key,value||'',title)}`).join('')}</div>
      ${template?`<button type="button" class="pots-quiet" data-disable-template>Отключить шаблон</button>`:''}`,
    'Сохранить шаблон',async f=>{
      const value=key=>Number(f.get(key)||0);
      await save({income:[value('i0'),value('i1')],mandatory:value('m'),living:value('l'),
        contributions:snapshot.goals.map(g=>({id:g.id,amount:value('c'+g.id)})).filter(c=>c.amount)});
      flash('Шаблон сохранён');
    });
    const disable=form.querySelector('[data-disable-template]');
    if(disable)disable.onclick=async()=>{
      const submit=form.querySelector('button[type=submit]');
      disable.disabled=submit.disabled=true;
      try{await save(null);dialog.close();render();flash('Шаблон отключён');}
      catch(e){if(dialog.open)form.querySelector('[role=alert]').textContent=e.message;}
      finally{disable.disabled=submit.disabled=false;}
    };
  }
  panel.addEventListener('click',async event=>{
    const button=event.target.closest('[data-forecast]');
    if(!button) return;
    if(saving){flash('Черновик сохраняется.');return;}
    const card=button.closest('[data-period]'), i=Number(card?.dataset.period), pot=Number(button.dataset.pot);
    const edit=mutate=>editAmount(button,i,mutate,event);

    switch(button.dataset.forecast) {
      case 'open': await open();break;
      case 'year': {
        const year=Number(button.dataset.year);
        if(snapshot.calendar.historyYear && year!==snapshot.calendar.historyYear && year<=snapshot.calendar.after.year){
          await open(year);
        }else if(!loading){selectedYear=year;render();}
        break;
      }
      case 'income': if(incomeOpen.has(i))incomeOpen.delete(i);else incomeOpen.add(i);render();break;
      case 'dates': if(datesOpen.has(i))datesOpen.delete(i);else datesOpen.add(i);render();break;
      case 'pots': if(allPots.has(i))allPots.delete(i);else allPots.add(i);render();break;
      case 'mandatory': edit((s,v)=>{s.mandatory.amount=v;});break;
      case 'living': edit((s,v)=>{s.living.amount=v;});break;
      case 'receipt': edit((s,v)=>{s.income[Number(button.dataset.receipt)].amount=v;});break;
      case 'contribution': edit((s,v)=>{
        const c=s.contributions.find(c=>c.id===pot);
        if(c)c.amount=v;else s.contributions.push({id:pot,amount:v});
      });break;
      case 'select-payment': if(paymentOpen.has(i))paymentOpen.delete(i);else paymentOpen.set(i,0);render();break;
      case 'payments': if(paymentOpen.get(i)===pot)paymentOpen.delete(i);else paymentOpen.set(i,pot);render();break;
      case 'add-payment': {
        const s=(snapshot.draft??snapshot.active)[i];
        if(paymentsFor(s).length>=50){flash('До 50 оплат в одном спринте.',true);break;}
        edit((s,v)=>{if(v)editPayments(s,list=>list.push({id:pot,amount:v,date:s.end}));});break;
      }
      case 'payment': edit((s,v)=>editPayments(s,list=>{
        const j=Number(button.dataset.pay);if(v)list[j].amount=v;else list.splice(j,1);
      }));break;
      case 'remove-payment': await saveEdit(i,snapshot,s=>editPayments(s,list=>list.splice(Number(button.dataset.pay),1)));break;
      case 'template': editTemplate(Number(button.dataset.half));break;
      case 'fill-year': editYear(selectedYear);break;
      case 'replan': replanYear(selectedYear);break;
      case 'report':
        try{openForecastReport(snapshot,document.documentElement.dataset.palette,selectedYear);}
        catch(e){flash('Не удалось открыть отчёт.',true);}
        break;
      case 'discard':
        try {snapshot=await call('/v1/forecast/draft','PUT',{revision:snapshot.revision,plan:null});render();}
        catch(e){flash(e.message,true);}
        break;
      case 'apply': {
        const {revision,draft,needsSave}=snapshot;
        showDialog('Применить прогноз?', '<p>Изменятся планы на будущие спринты. Фактические суммы и балансы кубышек не изменятся.</p>', 'Применить',
          async ()=>{
            let draftRevision=revision;
            if(needsSave){
              const {revision:savedRevision}=await call('/v1/forecast/draft','PUT',{revision,plan:draft});
              draftRevision=savedRevision;
            }
            snapshot=await call('/v1/forecast/apply','POST',{revision:draftRevision});flash('Применён только план');
          });
        break;
      }
    }
  });
  function open(year=currentSelection()){
    if(loading||saving)return loading;
    if(!visible)panel.innerHTML='<p class="forecast-meta" role="status">Загрузка плана…</p>';
    const previous=snapshot;
    const pending=(async()=>{
      try{
        const data=await call('/v1/forecast','GET',undefined,year);
        if(loading===pending&&snapshot===previous&&!saving){
          snapshot=data;
          visible=true;
          if(year)selectedYear=year;
          else if(data.calendar?.historyYear)selectedYear=data.calendar.historyYear;
          render();
        }
      }catch(e){
        if(loading!==pending)return;
        if(visible)flash(e.message,true);
        else panel.innerHTML='<p class="forecast-meta" role="status">План пока недоступен</p><button type="button" class="confirm-cancel" data-forecast="open">Повторить</button>';
      }finally{if(loading===pending)loading=null;}
    })();
    loading=pending;return pending;
  }
  return { open, close(){
    visible=false;snapshot=null;saving=false;loading=null;panel.removeAttribute('aria-busy');goalDate='';goalsOpen=true;details.clear();incomeOpen.clear();allPots.clear();datesOpen.clear();paymentOpen.clear();if(dialog.open)dialog.close();panel.replaceChildren();
  } };
}
