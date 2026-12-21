import {amountField,prepareAmounts} from './amount-fields.mjs';
import {esc} from '../shared/core.js';

const rubles=new Intl.NumberFormat('ru-RU',{style:'currency',currency:'RUB',maximumFractionDigits:2,minimumFractionDigits:0});
const money=n=>rubles.format(Number(n)||0);
const total=rows=>rows.reduce((sum,row)=>sum+Number(row.amount),0);

export function installSprintLinks({state,storage,refresh,flash}) {
  const panel=document.querySelector('#linked-sprint-plan');
  const control=document.querySelector('#linked-pot-funding');
  const button=control.querySelector('button');
  const dialog=document.querySelector('#linked-funding-dialog');
  const legacySaved=document.querySelector('#saved-inp');
  const toSavings=document.createElement('button');
  toSavings.type='button'; toSavings.className='linked-savings-link';
  toSavings.setAttribute('aria-label','Открыть кубышки');
  toSavings.hidden=true;
  toSavings.onclick=()=>document.querySelector('.lilac-bottom-nav [data-page=savings]').click();
  legacySaved.after(toSavings);
  let dialogContext;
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
  function render(){
    const {projection,unavailable}=state.sprintLinks??{};
    panel.hidden=!projection&&!unavailable;
    const fields=[
      ['Поступления',projection?.plannedIncome],['Платежи',projection?.mandatoryPlan],['На жизнь',projection?.livingPlan],
      ['В кубышки',projection?total(projection.potTargets):0],
      ...(projection?.paymentForecast?[['Из кубышки',projection.paymentForecast.amount]]:[]),
    ];
    panel.innerHTML=projection?'<summary>План спринта</summary><dl>'+fields.map(([title,value])=>
      `<div><dt>${title}</dt><dd>${money(value)}</dd></div>`).join('')+'</dl>':
      unavailable?'<summary>План и кубышки недоступны</summary>':'';
    const {pots,fundings,available}=rows();
    const active=!!(pots.length&&state.sprintLinks?.contributions);
    legacySaved.disabled=active;
    legacySaved.hidden=active;
    toSavings.hidden=!active;
    toSavings.textContent=money(state.saved);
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
    const {pots}=rows();
    const planned=state.sprintLinks?.projection?.potTargets??[];
    const recorded=state.sprintLinks?.contributions;
    // Do not disable the legacy experience on a host that lacks the new writer.
    const active=pots.length>0&&!!recorded;
    live.hidden=!active;
    for(const node of parent.children) if(node!==live) node.hidden=active;
    if(!active)return false;
    const values=recorded.contributions??[];
    live.innerHTML=`<div class="lilac-asset linked-pots-total"><span>Всего накоплено</span>
      <strong>${money(pots.reduce((sum,p)=>sum+Number(p.balance),0))}</strong></div>
      <div class="linked-pots-list">${pots.map(p=>{
        const plan=planned.find(x=>x.id===p.id)?.amount??0;
        const actual=total(values.filter(x=>x.pot_id===p.id));
        const icon=actual>0?(actual>=plan?'✓':'◐'):'';
        const label=actual>0?(actual>=plan?'Взнос внесён':'Взнос частичный'):'';
        return `<button type="button" class="lilac-plan-tile linked-pot" data-pot="${p.id}" aria-label="Внести: ${esc(p.title)}">
          <span><strong>${esc(p.title)}</strong><b>${money(p.balance)}</b></span>
          ${p.target>0?`<progress value="${Math.min(p.target,p.balance)}" max="${p.target}" aria-label="Цель ${esc(p.title)}"></progress>`:''}
          ${actual||plan?`<span class="linked-pot-progress"><i aria-label="${label}">${icon}</i>${money(actual)}${plan?' / '+money(plan):''}</span>`:''}
          </button>`;
      }).join('')}</div>`;
    live.onclick=e=>{
      const hit=e.target.closest('[data-pot]');
      if(!hit||!state.monthId)return;
      const pot=pots.find(x=>String(x.id)===hit.dataset.pot);
      if(!pot)return;
      const existing=values.filter(x=>x.pot_id===pot.id);
      const need=Math.max(0,(planned.find(x=>x.id===pot.id)?.amount??0)-total(existing));
      openContribution(pot,existing,need);
    };
    return true;
  }
  function openContribution(pot,existing,need){
    const month=state.monthId, epoch=storage.getContext().generation;
    dialogContext={month,epoch};
    dialog.innerHTML=`<form><h2 id="linked-funding-title">${esc(pot.title)}</h2>
      <strong class="linked-pots-balance">${money(pot.balance)}</strong>
      ${amountField('sum',need||'','Сумма взноса')}
      ${existing.length?`<ul class="linked-fundings">${existing.map((x,i)=>`<li><span>Взнос</span><b>${money(x.amount)}</b>
        <button type="button" class="confirm-cancel" data-undo="${i}" aria-label="Отменить взнос ${money(x.amount)}">↶</button></li>`).join('')}</ul>`:''}
      <p role="alert"></p><div class="confirm-btns"><button type="button" class="confirm-cancel" data-close>Закрыть</button>
      <button class="confirm-ok" type="submit">Внести</button></div></form>`;
    const form=dialog.querySelector('form'), hint=form.querySelector('p');
    prepareAmounts(dialog,pot.title);
    form.querySelector('[data-close]').onclick=()=>dialog.close();
    let busy=false;
    async function write(fields){
      if(busy||state.monthId!==month||storage.getContext().generation!==epoch)return;
      const actions=[...form.querySelectorAll('button:not([data-close])')];
      busy=true;actions.forEach(b=>b.disabled=true);
      try{
        await storage.writePotContribution({month,...fields});
        if(storage.getContext().generation!==epoch||state.monthId!==month)return;
        dialog.close();await refresh();
        flash(fields.contribution?'Взнос отменён':'Взнос записан');
      }catch(error){if(dialog.open&&dialog.firstElementChild===form)hint.textContent=error.message;}
      finally{busy=false;actions.forEach(b=>b.disabled=false);}
    }
    form.onsubmit=event=>{
      event.preventDefault();
      const amount=Number(form.elements.sum.value);
      if(!Number.isFinite(amount)||amount<=0){hint.textContent='Укажите сумму.';return;}
      write({pot:pot.id,amount});
    };
    for(const action of form.querySelectorAll('[data-undo]'))
      action.onclick=()=>write({contribution:existing[Number(action.dataset.undo)].id});
    dialog.showModal();
  }
  return {render,renderSavings};

}
