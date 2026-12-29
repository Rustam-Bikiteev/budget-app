import {replanForecast} from '../shared/forecast-replan.mjs';
import {emptyAnnualRow} from '../shared/forecast.mjs';
import {amountField,prepareAmounts,goalCaption} from './amount-fields.mjs?v=4';

const fmt=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
const rub=n=>fmt.format(n)+' ₽';
const beforeAfter=(g,label='')=>`<div class="replan-line replan-goal-amounts"><span>${label}${rub(g.before)} →</span><b>${rub(g.after)}</b></div>`;
const signed=n=>n>0?'+'+rub(n):n<0?'−'+rub(-n):rub(0);
const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const date=v=>new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',year:'numeric'}).format(new Date(v+'T12:00:00'));
const sprint=s=>date(s.start);
const selectOptions=(choices,value)=>choices.map(([id,title])=>`<option value="${id}" ${String(id)===String(value)?'selected':''}>${esc(title)}</option>`).join('');
const soft=(title,value)=>`<div class="replan-line"><span>${esc(title)}</span><b>${esc(value)}</b></div>`;
const radio=(name,choices,selected)=>`<div class="replan-segments" role="group" aria-label="${name==='mode'?'Действие':name==='unit'?'Единица распределения':'Спринты'}">${choices.map(([id,label])=>`<label><input type="radio" name="${name}" value="${id}" ${id===selected?'checked':''}><span>${label}</span></label>`).join('')}</div>`;

// Only a preview until the user explicitly confirms. Never use live pot
// movement APIs; the caller commits this through the existing forecast draft.
export function openReplanDialog(dialog,base,year,commit){
  const plan=base.draft??base.active,goals=base.goals??base.result.goals;
  const rows=plan.filter(s=>s.year===year&&!emptyAnnualRow(s));
  if(!rows.length||!goals.length)return;
  const dates=rows.map(s=>[s.start,sprint(s)]),goalOptions=goals.map(g=>[g.id,g.title]);
  const defaultSource=goals.find(g=>rows.some(s=>s.contributions.some(c=>c.id===g.id&&c.amount>0)))?.id??goals[0].id;
  dialog.classList.add('replan-dialog');
  dialog.innerHTML=`<form class="replan-form">
    <div class="replan-heading"><div><h2 id="forecast-dialog-title">Перепланировать</h2><p class="forecast-meta">Будущие спринты · ${year}</p></div><button type="button" class="pots-quiet" data-close aria-label="Закрыть">×</button></div>
    <div class="replan-columns"><section class="replan-fields">
      <fieldset><legend>Период (начало спринта)</legend><div class="pots-pair">
        <select name="from" aria-label="С какого спринта">${selectOptions(dates,rows[0].start)}</select>
        <select name="to" aria-label="По какой спринт">${selectOptions(dates,rows.at(-1).start)}</select></div>
        ${radio('half',[['0','Все спринты'],['1','10-е'],['2','25-е']],'0')}</fieldset>
      <fieldset><legend>Кубышка</legend><select name="source" aria-label="Кубышка для перепланирования">${selectOptions(goalOptions,defaultSource)}</select>
        <p class="forecast-meta replan-source-goal"></p>
        ${radio('mode',[['stop','Прекратить'],['set','Новая сумма'],['delta','± сумма']],'stop')}
        <div class="pots-pair replan-amount" hidden><select name="direction" aria-label="Изменение взноса"><option value="decrease">Уменьшить на</option><option value="increase">Увеличить на</option></select>${amountField('change',0,'Сумма изменения взноса')}</div>
        <div class="replan-source-summary replan-line"></div>
        <label class="forecast-review replan-payments" hidden><input type="checkbox" name="cancelPayments"><span></span></label>
      </fieldset>
      <fieldset aria-label="Куда направить деньги"><div class="replan-destination-heading"><b>Куда направить деньги</b>
        ${radio('unit',[['percent','%'],['rubles','₽']],'percent')}</div>
        <div class="replan-destinations"></div>
        <button type="button" class="pots-quiet replan-add">+ Добавить направление</button>
        <div class="replan-distributed forecast-meta"></div></fieldset>
    </section>
    <section class="replan-preview"><div class="replan-summary"></div>
      <details class="replan-goals" ${matchMedia('(min-width: 760px)').matches?'open':''}><summary>Цели после изменений <small></small></summary><div class="replan-goal-list"></div><p class="forecast-meta replan-goal-note">Остаток проверяется к сроку цели, оплаты — на каждую дату графика. Только будущие операции из плана.</p></details>
      <details class="replan-breakdown"><summary>Изменения по спринтам <small></small></summary><div></div></details>
      <div class="replan-warnings" hidden></div></section></div>
    <div class="replan-footer"><p class="pots-error" role="alert"></p>
      ${base.draft?'<label class="forecast-review"><input type="checkbox" name="publishDraft"> Опубликовать также прежние изменения из черновика</label>':''}
      <label class="forecast-review replan-risk" hidden><input type="checkbox" name="acceptRisk"> Подтверждаю, несмотря на новые предупреждения</label>
      <p class="forecast-meta">Пустые спринты, факт и текущие остатки не меняются.</p></div>
      <div class="pots-actions replan-actions"><button type="button" data-close>Отмена</button><button type="submit">Применить изменения</button></div></form>`;
  const form=dialog.firstElementChild,find=selector=>form.querySelector(selector);
  const fields=form.elements,items=[];
  const refreshAmounts=prepareAmounts(dialog,'Перепланировать');
  const source=()=>Number(fields.source.value),unit=()=>fields.unit.value;
  const destinations=()=>[...goalOptions.filter(([id])=>id!==source()),['living','На жизнь']];
  const choices=(index)=>destinations().filter(([id])=>!items.some((d,i)=>i!==index&&d.id===id));
  const choiceName=id=>id==='living'?'На жизнь':goals.find(g=>g.id===id)?.title??'';
  const saveButton=find('button[type=submit]'),err=find('[role=alert]');
  let proposal=null,writing=false;
  function readItems(){
    items.forEach((d,i)=>{
      const value=fields['allocation'+i]?.value;
      if(value!==undefined)d[unit()]=value===''?0:Number(value);
    });
  }
  function drawItems(){
    find('.replan-destinations').innerHTML=items.map((d,i)=>{
      const options=choices(i),goal=goals.find(g=>g.id===d.id),label='Распределение: '+choiceName(d.id);
      return `<div class="replan-destination" data-destination="${i}"><div><select aria-label="Направление ${i+1}" data-target="${i}">${selectOptions(options,d.id)}</select>${goal&&goalCaption(goal)?`<small>${esc(goalCaption(goal))}</small>`:''}</div>
        <div class="replan-share">${unit()==='percent'? `<label><input type="number" inputmode="decimal" min="0" max="100" step="0.01" name="allocation${i}" value="${d.percent}" aria-label="${esc(label)}"><span>%</span></label>`:amountField('allocation'+i,d.rubles,label)}<small data-share-example></small></div>
        <button type="button" class="pots-quiet" data-remove="${i}" aria-label="Убрать направление ${esc(choiceName(d.id))}">×</button></div>`;
    }).join('');
    find('.replan-add').disabled=!choices(-1).length;
    refreshAmounts();
  }
  const resetConfirm=()=>{fields.acceptRisk.checked=false;if(fields.publishDraft)fields.publishDraft.checked=false;};
  function render(){
    proposal=null;err.textContent='';
    const mode=fields.mode.value,changeBox=find('.replan-amount');
    changeBox.hidden=mode==='stop';fields.direction.hidden=mode!=='delta';
    changeBox.classList.toggle('replan-fixed',mode==='set');
    const distributionOpen=find('.replan-distribution')?.open??matchMedia('(min-width: 760px)').matches;
    const chosen=goals.find(g=>g.id===source());
    find('.replan-source-goal').textContent=goalCaption(chosen);
    const selected=rows.filter(s=>s.start>=fields.from.value&&s.start<=fields.to.value&&(!Number(fields.half.value)||s.half===Number(fields.half.value)));
    const prior=selected.map(s=>s.contributions.find(c=>c.id===source())?.amount??0);
    const sample=prior.length?Math.min(...prior)===Math.max(...prior)?rub(prior[0]):rub(Math.min(...prior))+' – '+rub(Math.max(...prior)):'—';
    find('.replan-source-summary').innerHTML=`<span>Взнос сейчас по плану</span><b>${sample}</b>`;
    const pay=selected.flatMap(s=>(s.payments??(s.payment?[s.payment]:[])).filter(p=>p.id===source()));
    const payLabel=find('.replan-payments');payLabel.hidden=!pay.length;
    payLabel.querySelector('span').textContent=pay.length?`Отменить ${pay.length} будущих оплат из этой кубышки (${rub(pay.reduce((a,p)=>a+p.amount,0))})`:'';
    if(!pay.length)fields.cancelPayments.checked=false;
    const dest=items.map(d=>({id:d.id,value:d[unit()]}));
    try{
      proposal=replanForecast(plan,goals,{from:fields.from.value,to:fields.to.value,half:Number(fields.half.value),source:source(),
        mode:mode==='delta'?fields.direction.value:mode,value:Number(fields.change.value||0),unit:unit(),destinations:dest,cancelPayments:fields.cancelPayments.checked,year});
      const p=proposal, paymentRisk=p.goals.some(g=>g.firstRisk);
      const diffValues=p.changes.map(c=>c.after);
      if(diffValues.length)find('.replan-source-summary').innerHTML=`<span>Взнос: было → станет</span><b>${sample} → ${Math.min(...diffValues)===Math.max(...diffValues)?rub(diffValues[0]):rub(Math.min(...diffValues))+' – '+rub(Math.max(...diffValues))}</b>`;
      find('.replan-summary').innerHTML=`<div class="replan-summary-card"><small>${p.added&&!p.released?'Дополнительные взносы':paymentRisk?'Сократятся взносы в периоде':'Освободится в выбранном периоде'}</small><strong>${rub(p.released||p.added)}</strong><p class="forecast-meta">Изменится спринтов: ${p.changes.length}</p>
        <details class="replan-distribution" ${distributionOpen?'open':''}><summary>Распределение за период <small></small></summary>${p.totals.filter(t=>t.amount).map(t=>soft(choiceName(t.id),signed(t.amount))).join('')}
        ${p.unallocated?soft(paymentRisk?'Не распределено':'Свободный остаток',signed(p.unallocated)):''}
        ${p.added&&p.released?soft('Дополнительные взносы',rub(p.added)):''}
        ${p.cancelledPayments.length?soft('Отменённые будущие оплаты',String(p.cancelledPayments.length)):''}</details></div>`;
      const distributed=unit()==='percent'?fmt.format(p.released?items.reduce((a,d)=>a+d.percent,0):0)+'%':rub(p.allocated);
      find('.replan-distributed').innerHTML=`<div class="replan-line"><span>Распределено ${esc(distributed)}</span><b>${rub(p.unallocated)} ${paymentRisk?'не распределено':'свободно'}</b></div>`;
      find('.replan-destinations').querySelectorAll('[data-share-example]').forEach((el,i)=>{
        const vals=p.changes.filter(c=>c.released>0).map(c=>c.parts[i]??0);
        el.textContent=!vals.length?'':Math.min(...vals)===Math.max(...vals)?signed(vals[0]) : signed(Math.min(...vals))+' – '+signed(Math.max(...vals));
      });
      const expanded=new Set([...find('.replan-goal-list').querySelectorAll('details[open]')].map(el=>el.dataset.goalPayments));
      const assessed=p.goals.filter(g=>g.firstRisk||!g.past&&!g.partial);
      const confirmed=assessed.filter(g=>g.reached).length;
      find('.replan-goals > summary small').textContent=p.goals.length?`${confirmed} из ${p.goals.length} по плану`:'';
      find('.replan-goal-list').innerHTML=p.goals.length?p.goals.map(g=>{
        const risk=g.firstRisk,byPayments=g.mode==='payments';
        const status=risk?'Риск оплаты':g.noSchedule?(g.previousPayments?'График оплат отменён':'Нет запланированных оплат'):byPayments?(g.payments.length===1?'✓ Оплата обеспечена':`✓ ${g.payments.length} из ${g.payments.length} оплат обеспечены`):
          g.past?'Срок до прогноза':g.partial?'До конца горизонта':g.reached?'✓ Успеваем':g.targetBy?'Цель достигалась ранее':'Не хватает '+rub(g.shortfall);
        const color=risk?'replan-warn':g.past||g.partial?'':g.reached?'replan-ok':'replan-warn';
        const progress=g.target?Math.max(0,Math.min(100,g.after/g.target*100)):0;
        const riskBox=risk?`<div class="replan-payment-risk"><div class="replan-line"><b>${date(risk.date)} · не хватает</b><b class="replan-warn">${rub(risk.deficit)}</b></div>
          ${soft('Оплата',rub(risk.amount))}${soft('Доступно к оплате',rub(risk.available))}${g.endDeficit?soft('Дефицит к '+date(g.paymentHorizon),rub(g.endDeficit)):''}</div>`:'';
        const schedule=g.payments.length?`<details class="replan-payment-list" data-goal-payments="${g.id}" ${expanded.has(String(g.id))?'open':''}><summary>График оплат · ${rub(g.paymentTotal)}</summary>
          ${g.payments.map(p=>`<div class="replan-payment-entry"><div class="replan-line"><span>${date(p.date)}</span><b>${rub(p.amount)}</b></div><small class="${p.deficit?'replan-warn':'replan-ok'}">${p.deficit?'Дефицит на дату: '+rub(p.deficit):'✓ Обеспечена по плану'}</small></div>`).join('')}
          <p class="forecast-meta">График до ${date(g.paymentHorizon)} ${risk?'Неоплаченные суммы учтены как обязательства. ':''}Учитываются только внесённые оплаты.</p></details>`:'';
        const balance=byPayments?`<small>Накопить и потратить · по графику</small>${risk?'':beforeAfter(g,'Остаток на '+date(g.cutoff)+': ')}`:
          `<small>${rub(g.target)} · ${g.past?'текущий остаток · срок '+date(g.due):g.due&&!g.partial?'до '+date(g.due):'прогноз на '+date(g.cutoff)}${g.partial&&g.due?' · срок '+date(g.due):''}</small>
          ${beforeAfter(g)}<progress class="${g.balanceReached?'':'replan-progress-partial'}" value="${progress}" max="100" aria-label="План достижения: ${esc(g.title)}"></progress>${risk&&!g.past&&!g.partial?`<small class="${g.balanceReached?'replan-ok':'replan-warn'}">${g.balanceReached?'Целевой остаток обеспечен':'До целевого остатка не хватает '+rub(g.shortfall)}</small>`:''}`;
        return `<div class="replan-goal" data-goal-id="${g.id}"><div class="replan-line"><b>${esc(g.title)}</b><small class="${color}">${esc(status)}</small></div>${balance}${riskBox}${schedule}</div>`;
      }).join(''):'<p class="forecast-meta">У кубышек нет заданных целей и будущих оплат.</p>';
      find('.replan-breakdown summary small').textContent=String(p.changes.length);
      find('.replan-breakdown>div').innerHTML=p.changes.map(c=>`<div class="replan-breakdown-row"><div class="replan-line"><span>${sprint(c)}</span><b>${rub(c.before)} → ${rub(c.after)}</b></div>${c.parts.map((v,i)=>v?soft(choiceName(items[i].id),signed(v)):'').join('')}${c.unallocated?soft('Свободно',signed(c.unallocated)):''}</div>`).join('')||'<p class="forecast-meta">Нет изменений.</p>';
      const warns=find('.replan-warnings');warns.hidden=!p.warnings.length;
      warns.innerHTML=p.warnings.length?`<strong>Новые или увеличившиеся нехватки</strong><ul>${p.warnings.map(w=>`<li>${date(w.date)} · ${esc(w.kind==='cash'?'На расходы':(w.kind==='payment'?'Оплата: ':'Взнос: ')+choiceName(w.id))} — ${rub(w.amount)}${w.previous?' (было '+rub(w.previous)+')':''}</li>`).join('')}</ul>`:'';
      find('.replan-risk').hidden=!p.warnings.length;
      saveButton.disabled=writing||!p.changes.length||(p.warnings.length&&!fields.acceptRisk.checked)||!!(fields.publishDraft&&!fields.publishDraft.checked);
      if(!p.changes.length)err.textContent='Выбранные параметры не меняют будущий план.';
    }catch(error){
      err.textContent=error.message;saveButton.disabled=true;
      find('.replan-summary').innerHTML='<p class="forecast-meta">Проверьте параметры распределения.</p>';
      find('.replan-goal-list').innerHTML='';find('.replan-goals > summary small').textContent='';
      find('.replan-breakdown>div').innerHTML='';find('.replan-breakdown summary small').textContent='';
      find('.replan-warnings').hidden=true;find('.replan-risk').hidden=true;find('.replan-distributed').textContent='';
      find('.replan-destinations').querySelectorAll('[data-share-example]').forEach(el=>el.textContent='');
    }
  }
  form.addEventListener('input',event=>{
    if(event.target.matches('input[type=radio],select,input[type=checkbox]'))return;
    if(event.target.name?.startsWith('allocation'))readItems();
    resetConfirm();render();
  });
  form.addEventListener('change',event=>{
    const target=event.target;
    if(target.name==='acceptRisk'||target.name==='publishDraft'){render();return;}
    if(target.name==='unit'){
      // Do not reinterpret a percentage as roubles (or vice versa).
      drawItems();
    }else if(target.name==='source'){
      const i=items.findIndex(d=>d.id===source());if(i!==-1)items.splice(i,1);
      fields.cancelPayments.checked=false;drawItems();
    }else if(target.matches('[data-target]')){
      const i=Number(target.dataset.target),next=target.value==='living'?'living':Number(target.value);
      items[i].id=next;drawItems();
    }else if(['from','to','half'].includes(target.name))fields.cancelPayments.checked=false;
    else if(target.name?.startsWith('allocation'))readItems();
    resetConfirm();render();
  });
  form.addEventListener('click',event=>{
    const button=event.target.closest('button');
    if(!button||writing)return;
    if(button.hasAttribute('data-close'))dialog.close();
    if(button.classList.contains('replan-add')){
      const option=choices(-1)[0];if(option){items.push({id:option[0],percent:0,rubles:0});drawItems();resetConfirm();render();}
    }else if(button.hasAttribute('data-remove')){
      items.splice(Number(button.dataset.remove),1);drawItems();resetConfirm();render();
    }
  });
  const preventClose=event=>{if(writing)event.preventDefault();};
  dialog.addEventListener('cancel',preventClose);
  dialog.addEventListener('close',()=>{dialog.classList.remove('replan-dialog');dialog.removeEventListener('cancel',preventClose);},{once:true});
  form.onsubmit=async event=>{
    event.preventDefault();
    if(writing||saveButton.disabled||!proposal)return;
    writing=true;const intended=proposal;
    const controls=[...form.querySelectorAll('button,input,select')].filter(el=>!el.disabled);
    controls.forEach(el=>el.disabled=true);
    let failure;
    try{await commit(intended.plan);if(dialog.open)dialog.close();}
    catch(error){failure=error.message;}
    finally{writing=false;controls.forEach(el=>el.disabled=false);if(dialog.open){render();if(failure)err.textContent=failure;}}
  };
  drawItems();render();dialog.showModal();
}
