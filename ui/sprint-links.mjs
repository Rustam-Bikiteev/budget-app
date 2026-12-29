import {amountField,prepareAmounts,goalCaption,goalFields,bindGoalClear} from './amount-fields.mjs?v=4';
import {esc} from '../shared/core.js';
import {businessDate,periodRange} from '../shared/domain.mjs';
import {installForecastView,currentSprintSummary,sprintOverview} from './forecast-view.mjs?v=16';

const rubles=new Intl.NumberFormat('ru-RU',{style:'currency',currency:'RUB',maximumFractionDigits:2,minimumFractionDigits:0});
const money=n=>rubles.format(Number(n)||0);
const total=rows=>rows.reduce((sum,row)=>sum+Number(row.amount),0);
const sprintDate=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',year:'numeric'});
const sprintDateShort=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short'});
const completed=p=>p.plan>0&&p.actual>=p.plan;

export function installSprintLinks({state,storage,refresh,flash}) {
  const panel=document.querySelector('#linked-sprint-plan');
  const control=document.querySelector('#linked-pot-funding');
  const button=control.querySelector('button');
  const dialog=document.querySelector('#linked-funding-dialog');
  const legacySaved=document.querySelector('#saved-inp');
  const toSavings=document.createElement('button');
  toSavings.type='button'; toSavings.className='linked-savings-link';
  toSavings.hidden=true;
  toSavings.onclick=()=>document.querySelector('.lilac-bottom-nav [data-page=savings]').click();
  const savedTile=legacySaved.closest('.budget-field');
  const savedLabel=savedTile.querySelector('label');
  legacySaved.after(toSavings);
  let dialogContext, forecastView, forecastGeneration;
  function rows(){
    const data=state.sprintLinks?.funding;
    const pots=Array.isArray(data?.pots)?data.pots:[];
    const fundings=Array.isArray(data?.fundings)?data.fundings:[];
    const available=state.entries.filter(e=>e.type==='planned'&&Number(e.actual)>0).map(e=>{
      const covered=total(fundings.filter(f=>String(f.entry_id)===String(e.id)));
      return {...e,unfunded:Math.round((Number(e.actual)-covered)*100)/100};
    }).filter(e=>e.unfunded>0);
    return {pots,fundings,available};
  }
  function sprintTargets(){
    const links=state.sprintLinks;
    const future=periodRange(state.year,state.month,state.half).start>businessDate();
    if(future&&links?.projection)return links.projection.potTargets??[];
    return links?.contributions?.plan ?? links?.projection?.potTargets ??
      (Number(links?.reserve?.amount)>0?[{id:1,amount:Number(links.reserve.amount)}]:[]);
  }
  function render(){
    const {projection,unavailable}=state.sprintLinks??{};
    const rolled=total(sprintTargets());
    panel.hidden=!projection&&!unavailable&&!rolled;
    const overview=sprintOverview(state,rolled,projection);
    const payments=Array.isArray(projection?.paymentForecast)?projection.paymentForecast:projection?.paymentForecast?[projection.paymentForecast]:[];
    const fromPots=overview.started?Number(state.savingsDetail?.funding??0):total(payments);
    const fields=[
      [overview.started?'Поступления':'Плановый доход',overview.income],[overview.started?'Платежи':'Плановые платежи',overview.mandatory],['На жизнь',overview.living],
      [overview.started?'В кубышки':'Взносы по плану',overview.planned],
      ...(fromPots?[[overview.started?'В т. ч. из кубышек':'Запланировано из кубышек',fromPots]]:[]),
    ];
    panel.innerHTML=projection||overview.started&&rolled?`<summary>${overview.started?'Сводка спринта':'План спринта'}</summary><dl>`+fields.map(([title,value])=>
      `<div><dt>${title}</dt><dd>${money(value)}</dd></div>`).join('')+'</dl>':
      rolled?`<summary>В кубышки по плану · ${money(rolled)}</summary>`:
      unavailable?'<summary>План и кубышки недоступны</summary>':'';
    const {pots,fundings,available}=rows();
    const active=!!(pots.length&&state.sprintLinks?.contributions);
    legacySaved.disabled=active;
    legacySaved.hidden=active;
    toSavings.hidden=!active;
    toSavings.setAttribute('aria-label','Отложено: '+money(state.saved)+'. Открыть накопления');
    toSavings.innerHTML=`<b>${money(state.saved)}</b>`;
    if(active) savedLabel.removeAttribute('for');
    else savedLabel.htmlFor=legacySaved.id;
    control.hidden=!(state.monthId&&((pots.some(x=>Number(x.balance)>0)&&available.length)||fundings.length));
    if(dialog.open&&dialogContext&&(dialogContext.month!==state.monthId||
      dialogContext.epoch!==storage.getContext().generation)) dialog.close();
  }
  button.addEventListener('click',()=>{
    const preferred=button.dataset.entry, preferredAmount=Number(button.dataset.amount)||Infinity;
    delete button.dataset.entry;delete button.dataset.amount;
    const {pots,fundings,available}=rows();
    const month=state.monthId, epoch=storage.getContext().generation;
    dialogContext={month,epoch};
    const titles=new Map(pots.map(p=>[String(p.id),p.title]));
    const names=new Map(state.entries.map(e=>[String(e.id),e.name]));
    const positive=pots.filter(p=>Number(p.balance)>0);
    const add=available.length&&positive.length;
    dialog.innerHTML=`<form><h2 id="linked-funding-title">Из кубышки</h2>
      ${add?`<label>Трата<select name="entry">${available.map(e=>`<option value="${e.id}">${esc(e.name)}</option>`).join('')}</select></label>
        <label>Кубышка<select name="pot">${positive.map(p=>`<option value="${p.id}">${esc(p.title)} · ${money(p.balance)}</option>`).join('')}</select></label>
        ${amountField('sum','','Сумма из кубышки')}`:''}
      ${fundings.length?`<ul class="linked-fundings">${fundings.map((f,i)=>`<li><span>${esc(names.get(String(f.entry_id))??'Трата')} · ${esc(titles.get(String(f.pot_id))??'Кубышка')}</span>
        <b>${money(f.amount)}</b><button type="button" class="confirm-cancel" data-reverse="${i}" aria-label="Вернуть в кубышку: ${esc(names.get(String(f.entry_id))??'Трата')}">↶</button></li>`).join('')}</ul>`:''}
      <p role="alert"></p><div class="confirm-btns"><button type="button" class="confirm-cancel" data-close>Закрыть</button>
        ${add?'<button class="confirm-ok" type="submit">Покрыть</button>':''}</div></form>`;
    const form=dialog.querySelector('form'), hint=form.querySelector('p');
    form.querySelector('[data-close]').onclick=()=>dialog.close();
    const redraw=prepareAmounts(dialog,'Из кубышки');
    if(add){
      const defaultAmount=()=>{
        const e=available.find(x=>String(x.id)===form.elements.entry.value),p=positive.find(x=>String(x.id)===form.elements.pot.value);
        form.elements.sum.value=Math.min(e.unfunded,Number(p.balance),e.id===Number(preferred)?preferredAmount:Infinity);
        redraw();
      };
      if(available.some(e=>String(e.id)===preferred)) form.elements.entry.value=preferred;
      form.elements.entry.onchange=form.elements.pot.onchange=defaultAmount;
      defaultAmount();
    }
    let busy=false;
    async function write(input){
      if(busy||state.monthId!==month||storage.getContext().generation!==epoch) return;
      const visibleButtons=[...form.querySelectorAll('button:not([data-close])')];
      busy=true;visibleButtons.forEach(x=>x.disabled=true);
      try{
        await storage.writePotFunding({month,...input});
        if(storage.getContext().generation!==epoch||state.monthId!==month) return;
        dialog.close();await refresh();
        flash(input.funding?'Деньги возвращены в кубышку':'Покрыто из кубышки');
      }catch(error){if(dialog.open&&dialog.firstElementChild===form) hint.textContent=error.message;}
      finally{busy=false;visibleButtons.forEach(x=>x.disabled=false);}
    }
    form.onsubmit=event=>{
      event.preventDefault();
      if(!add)return;
      const amount=Number(form.elements.sum.value);
      if(!Number.isFinite(amount)||amount<=0){hint.textContent='Укажите сумму.';return;}
      write({entry:Number(form.elements.entry.value),pot:Number(form.elements.pot.value),amount});
    };
    for(const action of form.querySelectorAll('[data-reverse]')){
      action.onclick=()=>{const f=fundings[Number(action.dataset.reverse)];write({entry:Number(f.entry_id),funding:f.id});};
    }
    dialog.showModal();
  });
  function renderSavings(){
    const parent=document.querySelector('.lilac-savings-page');
    let live=parent.querySelector('#linked-savings');
    if(!live){live=document.createElement('div');live.id='linked-savings';parent.prepend(live);}
    let forecastPanel=parent.querySelector('#linked-forecast');
    if(!forecastPanel){forecastPanel=document.createElement('section');forecastPanel.id='linked-forecast';live.after(forecastPanel);}
    const generation=storage.getContext().generation;
    if(forecastGeneration!==generation){
      forecastView?.close();forecastGeneration=generation;
    }
    const {pots}=rows();
    const planned=sprintTargets();
    const recorded=state.sprintLinks?.contributions;
    // Do not disable the legacy experience on a host that lacks the new writer.
    const active=pots.length>0&&!!recorded;
    if(!active)forecastView?.close();
    live.hidden=!active;
    forecastPanel.hidden=!active;
    for(const node of parent.children)if(node!==live&&node!==forecastPanel)node.hidden=active;
    if(!active)return false;
    if(!forecastView)forecastView=installForecastView({panel:forecastPanel,request:storage.forecastRequest,
      afterApply:refresh,flash});
    void forecastView.open();
    const values=recorded.contributions??[];
    const allocations=pots.map(p=>({...p,plan:Number(planned.find(x=>x.id===p.id)?.amount??0),
      actual:total(values.filter(x=>x.pot_id===p.id))}));
    const visiblePots=allocations.filter(p=>p.id!==1||p.title!=='Без цели'||pots.length===1||
      Number(p.balance)!==0||p.target>0||p.due||p.plan||p.actual);
    const currentOpen=live.querySelector('.forecast-goal-disclosure')?.open;
    const {start,end}=periodRange(state.year,state.month,state.half);
    const period=sprintDate.formatRange(start,end),future=start>businessDate();
    const plannedTotal=total(planned),actualTotal=Number(recorded.actual??0);
    const allCompleted=plannedTotal>0&&allocations.every(p=>!p.plan||completed(p));
    const canContribute=!future&&state.monthId&&recorded.can_batch!==false;
    const shortPeriod=start.getFullYear()===end.getFullYear()?sprintDateShort.formatRange(start,end):sprintDateShort.format(start)+' – '+sprintDateShort.format(end);
    live.innerHTML=`<div class="linked-pots-total"><span>Всего накоплено</span>
      <strong>${money(pots.reduce((sum,p)=>sum+Number(p.balance),0))}</strong>
      </div><details class="forecast-goal-disclosure" ${currentOpen?'open':''}><summary class="linked-current-title"><span class="linked-current-caption">Кубышки сейчас</span><span class="linked-sprint-date" title="${future?'План выбранного спринта':'Спринт'}: ${period}" aria-label="Спринт: ${period}"><span class="linked-date-short">${shortPeriod}</span><span class="linked-date-full">${period}</span></span></summary>
      <div class="linked-current-body">${future?'<p class="forecast-meta">Остатки ниже — факт. Сводка и взносы — план выбранного спринта.</p>':''}<div class="linked-current-head"><div class="linked-pot-tools"><button type="button" class="pots-quiet" data-manage="create">+ Кубышка</button>
      ${pots.length>1?`<button type="button" class="pots-quiet" data-manage="transfer"><span aria-hidden="true">⇄ </span>Перенести</button>`:''}</div>
      ${currentSprintSummary(state,total(planned),state.sprintLinks?.projection)}</div>
      ${future?'':`<section class="linked-contribution-progress" aria-label="Прогресс взносов за спринт">
        <div class="linked-contribution-body"><span class="forecast-meta">Взносы · факт / план</span>
          <strong>${plannedTotal?money(actualTotal).replace(/\s*₽$/u,'')+' / '+money(plannedTotal):money(actualTotal)+' · без плана'}${allCompleted?' <span class="pots-status done" aria-label="Все взносы по плану выполнены">✓</span>':''}</strong>
          ${plannedTotal>0?`<progress value="${Math.min(actualTotal,plannedTotal)}" max="${plannedTotal}" aria-label="Внесено за спринт"></progress>`:''}
          ${plannedTotal>0&&actualTotal>=plannedTotal&&!allCompleted?'<small class="forecast-meta">Есть невыполненные взносы</small>':''}
        </div>
        ${recorded.can_batch?`<button type="button" class="confirm-cancel" data-batch>Изменить взносы</button>`:''}
      </section>`}
      <div class="linked-pots-list">${visiblePots.map(p=>{
        const caption=goalCaption(p);
        const sprint=future?(p.plan?'План спринта: '+money(p.plan):''):
          p.plan?`Спринт: ${money(p.actual).replace(/\s*₽$/u,'')} / ${money(p.plan)}${completed(p)?' <span class="pots-status done" aria-label="План взноса выполнен">✓</span>':''}`:
          p.actual?'Внесено вне плана: '+money(p.actual):'';
        return `<button type="button" class="lilac-plan-tile linked-pot" data-pot="${p.id}" aria-label="Открыть кубышку: ${esc(p.title)}">
          <span><strong>${esc(p.title)}</strong><b>${money(p.balance)}</b></span>
          ${p.target>0&&p.goal_mode!=='payments'?`<progress value="${Math.min(p.target,p.balance)}" max="${p.target}" aria-label="Цель ${esc(p.title)}"></progress>`:''}
          ${sprint||caption||canContribute?`<small class="forecast-meta linked-pot-meta">
            ${sprint?`<span class="linked-pot-sprint">${sprint}</span>`:''}
            ${caption?`<span>${esc(caption)}</span>`:''}
            ${canContribute?`<span class="linked-pot-action">${p.plan>p.actual||!p.actual?'Внести':'Изменить'} ›</span>`:''}</small>`:''}
          </button>`;
      }).join('')}</div></div></details>`;
    live.onclick=e=>{
      if(e.target.closest('[data-batch]')){openBatch(visiblePots,allocations,recorded.month_revision);return;}
      const manage=e.target.closest('[data-manage]');
      if(manage){
        openGoalManager(manage.dataset.manage,pots);
        return;
      }
      const hit=e.target.closest('[data-pot]');
      if(!hit||!state.monthId)return;
      const pot=pots.find(x=>String(x.id)===hit.dataset.pot);
      if(!pot)return;
      const existing=values.filter(x=>x.pot_id===pot.id);
      const need=Math.max(0,(planned.find(x=>x.id===pot.id)?.amount??0)-total(existing));
      openPot(pot,existing,need,allocations,recorded);
    };
    return true;
  }
  function openBatch(rows,allRows,revision){
    const month=state.monthId, epoch=storage.getContext().generation;
    dialogContext={month,epoch};
    dialog.innerHTML=`<form><h2 id="linked-funding-title">Взносы в спринте</h2>
      <div class="pots-allocation"><span>Кубышка</span><strong>План</strong><strong>Факт</strong>
      ${rows.map(r=>`<span>${esc(r.title)}</span>${amountField('p'+r.id,r.plan||'','План: '+r.title)}
        ${amountField('a'+r.id,r.actual||'','Факт: '+r.title)}`).join('')}</div>
      <button type="button" class="pots-quiet" data-copy-plan>Заполнить по плану</button>
      <p role="alert"></p><div class="confirm-btns"><button type="button" class="confirm-cancel" data-close>Отмена</button>
      <button class="confirm-ok" type="submit">Сохранить</button></div></form>`;
    const form=dialog.firstElementChild, submit=form.querySelector('button[type=submit]'), hint=form.querySelector('p');
    const draw=prepareAmounts(dialog,'Взносы');
    const copy=form.querySelector('[data-copy-plan]');
    form.querySelector('[data-close]').onclick=()=>dialog.close();
    copy.onclick=()=>{
      for(const row of rows){
        const {value}=form.elements['p'+row.id], fact=form.elements['a'+row.id];
        fact.value=Math.max(Number(fact.value),Number(value))||'';
      }
      draw();
    };
    form.onsubmit=async e=>{
      e.preventDefault();
      if(submit.disabled||storage.getContext().generation!==epoch||state.monthId!==month)return;
      const data=allRows.map(r=>({id:r.id,
        plan:Number(form.elements['p'+r.id]?.value??r.plan),
        actual:Number(form.elements['a'+r.id]?.value??r.actual)}));
      if(data.some(r=>[r.plan,r.actual].some(v=>!Number.isFinite(v)||v<0))){hint.textContent='Укажите неотрицательные суммы.';return;}
      const setPlan=data.some((r,i)=>r.plan!==allRows[i].plan);
      if(!setPlan&&data.every((r,i)=>r.actual===allRows[i].actual)){dialog.close();return;}
      const buttons=[...form.querySelectorAll('button:not([data-close])')]; buttons.forEach(b=>b.disabled=true);
      try{
        await storage.writePotBatch({month,revision,rows:data,setPlan});
        if(storage.getContext().generation!==epoch||state.monthId!==month)return;
        dialog.close();await refresh();flash('Взносы сохранены');
      }catch(error){if(dialog.open&&dialog.firstElementChild===form)hint.textContent=error.message;}
      finally{buttons.forEach(b=>b.disabled=false);}
    };
    dialog.showModal();
  }
  function openGoalManager(action,pots) {
    const month=state.monthId, epoch=storage.getContext().generation, transfer=action==='transfer';
    if(!['create','transfer'].includes(action)||(transfer&&pots.length<2))return;
    dialogContext={month,epoch};
    const title=transfer?'Перенести':'Новая кубышка';
    const options=pots.map(p=>`<option value="${p.id}">${esc(p.title)} · ${money(p.balance)}</option>`).join('');
    dialog.innerHTML=`<form><h2 id="linked-funding-title">${title}</h2>
      ${transfer?`<label>Откуда<select name="from">${options}</select></label><label>Куда<select name="to">${options}</select></label>
        ${amountField('sum','','Сумма переноса')}`:
        goalFields()+`<div class="pots-goal-field"><span>Стартовая сумма</span>${amountField('opening','','Стартовая сумма')}</div>`}
      <p role="alert"></p><div class="confirm-btns"><button type="button" class="confirm-cancel" data-close>Отмена</button>
      <button class="confirm-ok" type="submit">${transfer?'Перенести':'Сохранить'}</button></div></form>`;
    const form=dialog.firstElementChild, submit=form.querySelector('button[type=submit]'), hint=form.querySelector('p');
    const draw=prepareAmounts(dialog,title);
    if(!transfer)bindGoalClear(form,draw);
    form.querySelector('[data-close]').onclick=()=>dialog.close();
    if(transfer)form.elements.to.selectedIndex=1;
    form.onsubmit=async e=>{
      e.preventDefault();
      if(submit.disabled||storage.getContext().generation!==epoch||state.monthId!==month)return;
      const data=transfer?{from:Number(form.elements.from.value),to:Number(form.elements.to.value),amount:Number(form.elements.sum.value)}:
        {title:form.elements.title.value.trim(),target:Number(form.elements.target.value)||null,due:form.elements.due.value||null};
      if(!transfer&&form.elements.goal_mode.value==='payments')data.goal_mode='payments';
      if(!transfer&&Number(form.elements.opening.value))data.opening_balance=Number(form.elements.opening.value);
      if(transfer&&(data.from===data.to||data.amount<=0)){hint.textContent='Выберите разные кубышки и укажите сумму.';return;}
      submit.disabled=true;
      try{
        await storage.writePotGoal(action,data);
        if(storage.getContext().generation!==epoch||state.monthId!==month)return;
        dialog.close();await refresh();
        flash(transfer?'Деньги перенесены':'Кубышка сохранена');
      }catch(error){if(dialog.open&&dialog.firstElementChild===form)hint.textContent=error.message;}
      finally{submit.disabled=false;}
    };
    dialog.showModal();
  }
  function openPot(pot,existing,need,allocations,recorded){
    const month=state.monthId, epoch=storage.getContext().generation;
    dialogContext={month,epoch};
    const selected=allocations.find(p=>p.id===pot.id);
    const future=periodRange(state.year,state.month,state.half).start>businessDate();
    const editable=!!(!future&&recorded?.can_batch&&selected);
    const opening=Number(pot.opening_balance??0);
    const {start,end}=periodRange(state.year,state.month,state.half);
    dialog.innerHTML=`<form><div class="linked-pot-dialog-head"><h2 id="linked-funding-title">${esc(pot.title)}</h2><button class="pots-quiet" type="button" data-close aria-label="Закрыть">×</button></div>
      <div class="pots-goal-top"><span>Накоплено сейчас</span><strong class="linked-pots-balance">${money(pot.balance)}</strong></div>
      ${selected?`<section class="linked-pot-section">
        <h3>${future?'План спринта':'Спринт'} · ${sprintDate.formatRange(start,end)}</h3>
        <div class="pots-pair">
          <div class="pots-goal-field"><span>План</span>${editable?amountField('plan',selected.plan,'План спринта'):money(selected.plan)}</div>
          ${future?'':`<div class="pots-goal-field"><span>Факт</span>${editable?amountField('fact',selected.actual,'Факт спринта'):money(selected.actual)}</div>`}
        </div>
        ${editable?`<button type="button" class="confirm-cancel" data-update-sprint>Сохранить спринт</button>`:''}
        ${!future&&recorded.can_batch!==false?`${amountField('sum',need||'','Сумма взноса')}
        <button class="confirm-ok" type="button" data-deposit>Внести</button>`:''}
        ${!future&&existing.length?`<details><summary>Взносы</summary><ul class="linked-fundings">${existing.map((x,i)=>`<li><span>Взнос</span><b>${money(x.amount)}</b>
          <button type="button" class="confirm-cancel" data-undo="${i}" aria-label="Отменить взнос ${money(x.amount)}">↶</button></li>`).join('')}</ul></details>`:''}
        </section>`:''}
      <details class="linked-pot-section" ${selected?'':'open'}><summary>Общая цель</summary>
        ${goalFields(pot)}
        <button type="button" class="confirm-cancel" data-update-goal>Сохранить цель</button>
      </details>
      <details class="linked-pot-section"><summary>Стартовая сумма</summary>
        ${amountField('opening',opening,'Стартовая сумма')}
        <small data-opening-preview hidden></small>
        <button type="button" class="confirm-cancel" data-update-opening>Сохранить стартовую сумму</button>
        ${opening>0?'<button type="button" class="pots-quiet" data-reset-opening>Сбросить без изменения остатка</button>':''}
      </details>
      <details class="linked-pot-section"><summary>Корректировка остатка</summary>
        <div class="pots-goal-field"><span>Уже накоплено</span>${amountField('balance',pot.balance,'Уже накоплено')}</div>
        <small>Без изменения взносов за спринт.</small>
        <div class="confirm-btns"><button type="button" class="confirm-cancel" data-zero>Обнулить</button>
          <button type="button" class="confirm-ok" data-update-balance>Сохранить остаток</button></div>
      </details>
      <p role="alert"></p></form>`;
    const form=dialog.firstElementChild, hint=form.querySelector('p');
    const draw=prepareAmounts(dialog,pot.title);
    bindGoalClear(form,draw);
    form.querySelector('[data-close]').onclick=()=>dialog.close();
    const readAmount=name=>Number(form.elements[name].value);
    const valid=n=>Number.isFinite(n)&&n>=0&&n<=1e12&&Math.round(n*100)/100===n;
    let busy=false;
    async function write(operation,notice){
      if(busy||state.monthId!==month||storage.getContext().generation!==epoch)return;
      const actions=[...form.querySelectorAll('button:not([data-close])')];
      busy=true;actions.forEach(b=>b.disabled=true);
      try{
        await operation();
        if(storage.getContext().generation!==epoch||state.monthId!==month)return;
        dialog.close();await refresh();
        flash(notice);
      }catch(error){if(dialog.open&&dialog.firstElementChild===form)hint.textContent=error.message;}
      finally{busy=false;actions.forEach(b=>b.disabled=false);}
    }
    form.onsubmit=event=>event.preventDefault();
    const deposit=form.querySelector('[data-deposit]');
    if(deposit)deposit.onclick=()=>{
      const amount=readAmount('sum');
      if(!valid(amount)||amount<=0){hint.textContent='Укажите сумму.';return;}
      write(()=>storage.writePotContribution({month,pot:pot.id,amount}),'Взнос записан');
    };
    for(const action of form.querySelectorAll('[data-undo]'))
      action.onclick=()=>write(()=>storage.writePotContribution({month,contribution:existing[Number(action.dataset.undo)].id}),'Взнос отменён');
    const saveSprint=form.querySelector('[data-update-sprint]');
    if(saveSprint)saveSprint.onclick=()=>{
      const plan=readAmount('plan'),actual=readAmount('fact');
      if(!valid(plan)||!valid(actual)){hint.textContent='Укажите неотрицательные суммы.';return;}
      const setPlan=plan!==selected.plan;
      if(!setPlan&&actual===selected.actual){dialog.close();return;}
      const data=allocations.map(r=>({id:r.id,plan:r.id===pot.id?plan:r.plan,actual:r.id===pot.id?actual:r.actual}));
      write(()=>storage.writePotBatch({month,revision:recorded.month_revision,rows:data,setPlan}),'Спринт сохранён');
    };
    form.querySelector('[data-update-goal]').onclick=()=>{
      if(!form.elements.title.reportValidity()||!form.elements.due.reportValidity())return;
      const target=readAmount('target');
      if(!valid(target)){hint.textContent='Проверьте целевую сумму.';return;}
      const data={id:pot.id,title:form.elements.title.value.trim(),target:target||null,due:form.elements.due.value||null};
      if(form.elements.goal_mode.value==='payments'||pot.goal_mode==='payments')data.goal_mode=form.elements.goal_mode.value;
      write(()=>storage.writePotGoal('edit',data),'Цель сохранена');
    };
    const openingPreview=form.querySelector('[data-opening-preview]');
    form.elements.opening.addEventListener('input',()=>{
      const next=readAmount('opening');
      openingPreview.hidden=next===opening;
      openingPreview.textContent='Новый остаток: '+money(Number(pot.balance)+next-opening);
    });
    form.querySelector('[data-update-opening]').onclick=()=>{
      const amount=readAmount('opening');
      if(!valid(amount)){hint.textContent='Проверьте стартовую сумму.';return;}
      if(amount===opening){dialog.close();return;}
      if(Number(pot.balance)+amount-opening<0){hint.textContent='Остаток станет отрицательным. Чтобы обнулить только стартовую сумму, нажмите «Сбросить без изменения остатка».';return;}
      write(()=>storage.writePotGoal('set_opening',{id:pot.id,expected_opening_balance:opening,opening_balance:amount}),'Стартовая сумма сохранена');
    };
    const resetOpening=form.querySelector('[data-reset-opening]');
    if(resetOpening)resetOpening.onclick=()=>{
      if(!window.confirm(`Стартовая сумма станет 0 ₽. Накоплено останется ${money(pot.balance)}. Сбросить?`))return;
      write(()=>storage.writePotGoal('reset_opening',{id:pot.id,expected_opening_balance:opening,opening_balance:0}),'Стартовая сумма сброшена');
    };
    form.querySelector('[data-zero]').onclick=()=>{form.elements.balance.value='0';draw();};
    form.querySelector('[data-update-balance]').onclick=()=>{
      const balance=readAmount('balance');
      if(!valid(balance)){hint.textContent='Проверьте остаток.';return;}
      if(balance===Number(pot.balance)){dialog.close();return;}
      if(!window.confirm(`Изменить остаток с ${money(pot.balance)} на ${money(balance)}? Взносы и история не изменятся.`))return;
      write(()=>storage.writePotGoal('adjust_balance',{id:pot.id,expected_balance:Number(pot.balance),balance}),'Остаток уточнён');
    };
    dialog.showModal();
  }
  return {render,renderSavings};

}
