import { amountField as currency, prepareAmounts } from '../ui/amount-fields.mjs';
import { installForecastView } from './forecast-view.mjs';

const fmt = new Intl.NumberFormat('ru-RU', { maximumFractionDigits:2 });
const day = new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',year:'numeric'});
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
  const css = document.createElement('link');
  css.rel = 'stylesheet'; css.href = 'pots.css';
  if (!document.documentElement.hasAttribute('data-portable-pots')) document.head.append(css);
  document.documentElement.dataset.pots='true';
  document.title = 'Бюджет · Кубышки · Демо';
  const gift = document.createElement('label');
  gift.className='quick-source pots-purchase-source';
  gift.innerHTML='<span>Источник оплаты</span><select id="q-purchase-pot" onchange="updateQuickSource()"></select>';
  document.getElementById('q-purchase-fields').append(gift);
  document.getElementById('saved-inp').disabled=true;
  const opened = new Map();
  const forecast = installForecastView({panel,request:forecastRequest,onBack:render,afterApply:loadAll,flash});

  function card(p, allocation) {
    const progress = p.target ? Math.min(100, 100*p.balance/p.target) : null;
    const deadline = p.due ? day.format(new Date(p.due+'T12:00:00')) : '';
    return `<button class="pots-card" type="button" data-goal="${p.id}" aria-label="Открыть кубышку: ${enc(p.title)}">
      <span class="pots-card-head"><strong>${enc(p.title)}</strong><b>${rup(p.balance)}</b></span>
      ${progress !== null ? `<progress value="${progress}" max="100" aria-label="Прогресс: ${enc(p.title)}"></progress>` : ''}
      ${p.target || deadline ? `<span class="pots-card-meta">${p.target?`Цель: ${rup(p.target)}`:''}${p.target&&deadline?' · ':''}${deadline?'до '+enc(deadline):''}</span>`:''}
      ${(allocation?.plan || allocation?.actual) ? `<span class="pots-card-plan">${status(allocation)} ${rup(allocation.actual)} / ${rup(allocation.plan)}</span>`:''}
    </button>`;
  }
  function render() {
    if(forecast.visible){forecast.render();return;}
    const goals=model.list(), now=model.summary(state.monthId), mid=state.monthId, allocations=model.allocations(mid);
    panel.innerHTML=`
      <div class="lilac-asset pots-total"><span>Всего накоплено</span><strong id="pots-total">${rup(goals.reduce((sum,p)=>sum+p.balance,0))}</strong>
      <button type="button" class="pots-quiet forecast-open" data-forecast="open">План вперёд</button></div>
      <div class="pots-heading"><h2>Кубышки</h2><button type="button" class="pots-quiet" data-action="add">+ Кубышка</button></div>
      <div class="pots-list">${goals.map((p,i)=>card(p,allocations[i])).join('')}</div>
      <details class="pots-sprint" ${opened.get(mid)?'open':''}>
        <summary><span>Взносы в спринте</span><small>${mid ? `${rup(now.actual)} из ${rup(now.plan)}` : 'Спринт не создан'}</small></summary>
        ${mid? `<div class="pots-sprint-inner"><table aria-label="Взносы в спринте"><thead><tr><th>Кубышка</th><th>План</th><th>Факт</th></tr></thead>
        <tbody>${allocations.map(x=>`<tr><th scope="row"><button type="button" class="pots-quiet pots-row-name" data-goal="${x.id}">${enc(x.title)}</button></th><td>${x.plan?rup(x.plan):'—'}</td><td><button type="button" data-goal="${x.id}" aria-label="Внести: ${enc(x.title)}" class="pots-quiet pots-row-fact">${x.actual?rup(x.actual):'<span aria-hidden="true">＋</span>'} ${status(x)}</button></td></tr>`).join('')}</tbody></table>
        <button type="button" data-action="allocate" class="pots-quiet">Изменить план</button></div>` : '<p class="pots-muted">Нет спринта</p>'}
      </details>`;
    panel.querySelector('details').addEventListener('toggle', e => {
      if (e.currentTarget.isConnected) opened.set(mid,e.currentTarget.open);
    });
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
      tile.type='button';tile.className='pots-home';tile.id='pots-home';
      tile.innerHTML=`<span>Отложено</span><b>${rup(total.actual)}</b>`;
      tile.addEventListener('click',()=>route('savings'));
      group.append(tile);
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
    sheet(p.title,`
      <label>Название <input name="title" maxlength="60" required value="${enc(p.title)}"></label>
      <label>Остаток${currency('balance',p.balance,'Фактический остаток')}</label>
      <div class="pots-pair">
        <label>Цель${currency('target',p.target || '', 'Целевая сумма')}</label>
        <label>Срок<input type="date" name="due" value="${enc(p.due)}"></label>
      </div>`,
      f=>model.saveGoal(id,{title:f.get('title'),balance:f.get('balance'),target:f.get('target'),due:f.get('due'),period:state.monthId}));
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
    if (button.dataset.action==='add')
      sheet('Новая кубышка','<label>Название <input name="title" maxlength="60" required></label>',f=>model.addGoal(f.get('title')));
  });
  return {render,summary};
}
