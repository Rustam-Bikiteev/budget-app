import { amountField as currency, prepareAmounts, goalCaption, goalFields, bindGoalClear } from '../ui/amount-fields.mjs?v=4';
import { installForecastView, currentSprintSummary, installSavingsTabs, renderActualPotGoals, contributionTile } from '../ui/forecast-view.mjs?v=17';

const fmt = new Intl.NumberFormat('ru-RU', { maximumFractionDigits:2 });
const rup = value => fmt.format(value) + ' ₽';
const enc = value => String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
function status({plan,actual}) {
  if (actual > 0 && actual >= plan) return '<span class="pots-status done" role="img" aria-label="Взнос внесён">✓</span>';
  if (actual > 0) return '<span class="pots-status partial" role="img" aria-label="Взнос частичный">◐</span>';
  return '';
}

export function installPotsView({model,forecastRequest,state,loadCurrentMonth,loadAll,route,flash}) {
  const panel = document.querySelector('.lilac-savings-page');
  const dialog = document.createElement('dialog');
  dialog.className='pots-dialog';
  dialog.setAttribute('aria-labelledby','pots-dialog-title');
  document.body.append(dialog);
  document.documentElement.dataset.pots='true';
  document.title = 'Бюджет · Кубышки · Демо';
  const gift = document.createElement('label');
  gift.className='quick-source pots-purchase-source';
  gift.innerHTML='<span>Источник оплаты</span><select id="q-purchase-pot" onchange="updateQuickSource()"></select>';
  document.getElementById('q-purchase-fields').append(gift);
  document.getElementById('saved-inp').disabled=true;
  const opened = new Map();
  const current=document.createElement('div'), forecastPanel=document.createElement('section');
  current.id='demo-current-pots';forecastPanel.id='linked-forecast';panel.replaceChildren(current,forecastPanel);
  const tabsEnabled=new URLSearchParams(location.search).get('cashback')==='1'||document.documentElement.hasAttribute('data-portable-cashback');
  const tabs=tabsEnabled?installSavingsTabs(panel,current,forecastPanel):null;
  let actualGoals=[];
  const updateActualGoals=()=>renderActualPotGoals(current,actualGoals);
  const forecast=installForecastView({panel:forecastPanel,request:forecastRequest,afterApply:loadAll,flash,goalCursor:tabsEnabled,onGoalProgress:goals=>{actualGoals=goals;updateActualGoals();}});

  function card(p, allocation) {
    const progress = p.target&&p.goal_mode!=='payments' ? Math.min(100, 100*p.balance/p.target) : null;
    const caption=goalCaption(p);
    return `<button class="pots-card${tabsEnabled?' linked-pot lilac-plan-tile':''}" type="button" data-goal="${p.id}" aria-label="Открыть кубышку: ${enc(p.title)}">
      <span class="pots-card-head"><strong>${enc(p.title)}</strong><b>${rup(p.balance)}</b></span>
      ${progress !== null ? `<progress value="${progress}" max="100" aria-label="Прогресс: ${enc(p.title)}"></progress>` : ''}
      ${tabsEnabled&&p.target?`<span class="linked-goal-remaining forecast-meta" data-actual-goal="${p.id}" hidden></span>`:''}
      ${tabsEnabled?`<small class="forecast-meta linked-pot-meta">${caption?`<span class="linked-pot-caption">${enc(caption)}</span>`:''}${allocation&&(allocation.plan||allocation.actual)?`<span class="linked-pot-sprint">Спринт: ${rup(allocation.actual).replace(/\s*₽$/u,'')} / ${rup(allocation.plan)} ${status(allocation)}</span>`:''}<span class="linked-pot-action">${allocation?.plan>allocation?.actual||!allocation?.actual?'Внести':'Изменить'} ›</span></small>`:caption?`<span class="pots-card-meta">${enc(caption)}</span>`:''}
    </button>`;
  }
  function render() {
    const currentOpen=current.querySelector('.forecast-goal-disclosure')?.open??!!tabs;
    const goals=model.list(), now=model.summary(state.monthId), mid=state.monthId, allocations=model.allocations(mid);
    current.innerHTML=`
      <div class="${tabsEnabled?'linked-pots-total':'lilac-asset pots-total'}"><span>Всего накоплено</span><strong id="pots-total">${rup(goals.reduce((sum,p)=>sum+p.balance,0))}</strong>
      </div><details class="forecast-goal-disclosure" ${currentOpen?'open':''}><summary>Кубышки сейчас</summary>
      <div class="${tabsEnabled?'linked-current-head':'pots-heading'}"><div class="linked-pot-tools">${tabsEnabled?'':'<h2>Кубышки</h2>'}<button type="button" class="pots-quiet" data-action="add">+ Кубышка</button></div>
      ${tabsEnabled&&mid?currentSprintSummary(state,now.plan,{plannedIncome:state.allMonths.find(p=>p.id===mid)?.forecastIncome}):''}</div>
      ${!tabsEnabled&&mid?currentSprintSummary(state,now.plan,{plannedIncome:state.allMonths.find(p=>p.id===mid)?.forecastIncome}):''}
      ${tabsEnabled&&mid?contributionTile(now.actual,now.plan,now.plan>0&&allocations.every(a=>!a.plan||a.actual>=a.plan),true,'data-action="allocate"'):''}
      <div class="${tabsEnabled?'linked-pots-list':'pots-list'}">${goals.map(p=>card(p,allocations.find(a=>a.id===p.id))).join('')}</div>
      ${tabsEnabled?'':`<details class="pots-sprint" ${opened.get(mid)?'open':''}>
        <summary><span>Взносы в спринте</span><small>${mid ? `${rup(now.actual)} из ${rup(now.plan)}` : 'Спринт не создан'}</small></summary>
        ${mid? `<div class="pots-sprint-inner"><table aria-label="Взносы в спринте"><thead><tr><th>Кубышка</th><th>План</th><th>Факт</th></tr></thead>
        <tbody>${allocations.map(x=>`<tr><th scope="row"><button type="button" class="pots-quiet pots-row-name" data-goal="${x.id}">${enc(x.title)}</button></th><td>${x.plan?rup(x.plan):'—'}</td><td><button type="button" data-goal="${x.id}" aria-label="Внести: ${enc(x.title)}" class="pots-quiet pots-row-fact">${x.actual?rup(x.actual):'<span aria-hidden="true">＋</span>'} ${status(x)}</button></td></tr>`).join('')}</tbody></table>
        <button type="button" data-action="allocate" class="pots-quiet">Изменить план</button></div>` : '<p class="pots-muted">Нет спринта</p>'}
      </details>`}</details>`;
    current.querySelector('.pots-sprint')?.addEventListener('toggle', e => {
      if (e.currentTarget.isConnected) opened.set(mid,e.currentTarget.open);
    });
    updateActualGoals();
    void forecast.open();
  }
  function summary() {
    const mid=state.monthId, total=model.summary(mid);
    const legend = [...document.querySelectorAll('#h-legend dt')].find(el=>el.textContent.trim()==='Отложено');
    if (legend) {
      const button = document.createElement('button');
      button.type='button';button.className='pots-link';button.textContent='Отложено';
      button.addEventListener('click',()=>route('savings'));
      legend.replaceChildren(legend.querySelector('i'),button);
    }
    const inflow = state.allMonths.find(p=>p.id === mid)?.forecastIncome;
    const hint = document.getElementById('lilac-available-note');
    if(inflow && state.income===0 && hint) hint.textContent='Поступления по плану: '+rup(inflow)+'. В остаток попадут после внесения факта.';
    const group = document.querySelector('#lilac-stat-pills');
    group?.querySelector('#pots-home')?.remove();
    if (group && mid) {
      const tile = document.createElement('button');
      tile.type='button';tile.className=tabsEnabled?'linked-savings-link':'pots-home';tile.id='pots-home';
      tile.innerHTML=tabsEnabled?`<b>${rup(total.actual)}</b>`:`<span>Отложено</span><b>${rup(total.actual)}</b>`;
      tile.setAttribute('aria-label','Отложено: '+rup(total.actual)+'. Открыть накопления');
      tile.addEventListener('click',()=>route('savings'));
      if(tabsEnabled){
        const input=document.getElementById('saved-inp');input.hidden=true;
        input.closest('.budget-field').querySelector('label').removeAttribute('for');input.after(tile);
      }else group.append(tile);
    }
  }

  function sheet(title, body, save, primary='Сохранить') {
    dialog.innerHTML = `<form><h2 id="pots-dialog-title">${enc(title)}</h2>${body}
      <p class="pots-error" role="alert"></p>
      <div class="pots-actions"><button type="button" data-close>Отмена</button><button type="submit">${primary}</button></div>
    </form>`;
    const form = dialog.querySelector('form');
    form.querySelector('[data-close]').onclick = () => dialog.close();
    form.onsubmit = async event => {
      event.preventDefault();
      try {
        save(new FormData(form));
        dialog.close();
        await loadCurrentMonth();
        render();
        flash('Демо обновлено');
      } catch(error) {
        if (dialog.open) form.querySelector('.pots-error').textContent=error.message;
        else flash(error.message,true);
      }
    };
    const refresh = prepareAmounts(dialog,title);
    if(!dialog.open) dialog.showModal();
    return {form,refresh};
  }
  function openGoal(id) {
    const p=model.list().find(row=>row.id===id), mid=state.monthId;
    if(!mid) {editGoal(id);return;}
    const r=model.allocations(mid).find(row=>row.id===id);
    const {form} = sheet(p.title,`
      <div class="pots-goal-top"><strong>${rup(p.balance)}</strong>
        <button type="button" class="pots-quiet" data-settings>Настройки</button></div>
      <div class="pots-goal-fact"><span>Взнос</span><span>${status(r)} ${rup(r.actual)}${r.plan?' / '+rup(r.plan):''}</span></div>
      ${currency('deposit',Math.max(0,Math.round((r.plan-r.actual)*100)/100)||'','Сумма взноса')}`,
      f=>{
        if(state.monthId!==mid) throw new Error('Спринт изменился.');
        const added=Number(f.get('deposit'));
        if(!added) throw new Error('Укажите сумму взноса.');
        const current=model.allocations(mid).find(row=>row.id===id);
        model.setAllocations(mid,[{...current,actual:Math.round((current.actual+added)*100)/100}]);
      },'Внести');
    form.querySelector('[data-settings]').onclick=()=>editGoal(id);
  }
  function editGoal(id) {
    const p=model.list().find(row=>row.id===id);
    if(!p)return;
    const {form,refresh}=sheet(p.title,`
      ${goalFields(p)}
      <label>Остаток${currency('balance',p.balance,'Фактический остаток')}</label>`,
      f=>model.saveGoal(id,{title:f.get('title'),balance:f.get('balance')??p.balance,target:f.get('target'),due:f.get('due'),goal_mode:f.get('goal_mode'),period:state.monthId}));
    bindGoalClear(form,refresh);
  }
  function editAllocations() {
    const mid=state.monthId;
    if (!mid) return;
    const rows=model.allocations(mid);
    const {form,refresh} = sheet('Взносы',`
      <div class="pots-allocation"><span>Кубышка</span><b>План, ₽</b><b>Факт, ₽</b>
      ${rows.map(r=>`<span>${enc(r.title)}</span>${currency('p'+r.id,r.plan||'','План: '+r.title)}
        ${currency('a'+r.id,r.actual||'','Факт: '+r.title)}`).join('')}</div>
      <button type="button" class="pots-quiet" data-copy-plan>Заполнить по плану</button>`,
      f=>{
        if (state.monthId!==mid) throw new Error('Спринт изменился. Откройте настройки заново.');
        model.setAllocations(mid,rows.map(r=>({id:r.id,plan:f.get('p'+r.id),actual:f.get('a'+r.id)})));
      });
    form.querySelector('[data-copy-plan]').onclick=()=>{
      for (const r of rows) {
        const fact=form.elements['a'+r.id];
        fact.value=Math.max(Number(fact.value),Number(form.elements['p'+r.id].value))||'';
      }
      refresh();
    };
  }
  panel.addEventListener('click', event=>{
    const button=event.target.closest('button');
    if (!button) return;
    if (button.dataset.goal) openGoal(Number(button.dataset.goal));
    if (button.dataset.action==='allocate') editAllocations();
    if (button.dataset.action==='add'){
      const {form,refresh}=sheet('Новая кубышка',goalFields(),f=>model.addGoal(f.get('title'),{target:f.get('target'),due:f.get('due'),goal_mode:f.get('goal_mode')}));
      bindGoalClear(form,refresh);
    }
  });
  return {render,summary};
}
