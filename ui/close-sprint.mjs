import {state,cats,$,esc,flash,runSaveAction,inlineHandlers} from '../shared/core.js';
import {businessDate,initialPeriod,shiftPeriod,periodRange} from '../shared/domain.mjs';
import {closeReview,reconcileClosure} from '../shared/close-sprint.mjs';
import {bindAmountPad} from './amount-pad.mjs';

const rub=n=>new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2}).format(n)+' ₽';
const date=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short'});
const same=(a,b)=>a&&b&&['year','month','half'].every(k=>a[k]===b[k]);

export function installCloseSprintCard({categories,submit}) {
  const host=document.querySelector('.lilac-analytics');
  const panel=document.createElement('details');
  panel.className='close-sprint-preview';panel.hidden=true;
  let review,period,busy=false;
  host.prepend(panel);
  function openPeriod(previous,model){
    period=previous;review=model;busy=false;
    const {start,end}=periodRange(period.year,period.month,period.half);
    const unpaidRows=(rows,group)=>rows.map(row=>`<div class="close-sprint-row"><span>${esc(row.title)}<small>${group==='payment'?'Обязательный платёж':'Взнос в кубышку'} · ${rub(row.amount)}</small></span><select data-${group}="${esc(row.id)}" aria-label="${esc(row.title)}"><option value="">Решить</option><option value="paid">${group==='payment'?'Уже оплатили':'Уже внесли'}</option><option value="move">Перенести</option><option value="covered">Уже в новом плане</option><option value="cancel">Отменить</option></select></div>`).join('');
    panel.innerHTML=`
      <summary><span><b>Закрыть прошлый спринт</b><small>${date.formatRange(start,end)} · нужна сверка</small></span><span class="close-sprint-amount"><b>${rub(model.book)}</b><small>по учёту</small></span><i aria-hidden="true">⌄</i></summary>
      <div class="close-sprint-content">
        <div class="close-sprint-row"><span>Остаток по учёту</span><strong data-book>${rub(model.book)}</strong></div>
        <label class="close-sprint-row"><span>Фактически осталось <small>Без новых поступлений</small></span><input id="close-actual" placeholder="Указать" readonly inputmode="none" aria-haspopup="dialog" aria-label="Фактически осталось"></label>
        <div class="close-sprint-gap"><span>Невнесённые траты</span><b data-gap>—</b></div>
        <div class="close-sprint-row" data-category-row hidden><label for="close-category">Записать в категорию</label><select id="close-category" aria-label="Категория незаписанных трат"></select></div>
        ${model.payments.length||model.pots.length?`<div class="close-sprint-rule"></div><small class="close-sprint-caption">Проверить незавершённое</small>${unpaidRows(model.payments,'payment')}${unpaidRows(model.pots,'pot')}`:''}
        <div class="close-sprint-row" data-destination-row hidden><label for="close-destination">Реальный остаток</label><select id="close-destination" aria-label="Куда перенести остаток"><option value="next">В новый спринт</option>${model.destinations.map(g=>`<option value="pot-${esc(g.id)}">${esc(g.title)}</option>`).join('')}</select></div>
        <label class="close-sprint-confirm" data-transfer-confirm hidden><input type="checkbox" id="close-transferred"> Уже перевели деньги в кубышку</label>
        <p class="close-sprint-error" role="status"></p>
        <button type="button" class="close-sprint-subedit">Открыть прошлый спринт</button>
        <button type="button" class="close-sprint-submit">Закрыть спринт</button>
      </div>`;
    const category=panel.querySelector('#close-category');
    for(const c of categories())category.add(new Option(c.name,c.id,c.default,c.default));
    const actual=$('close-actual'),dest=$('close-destination'),confirm=$('close-transferred');
    const status=panel.querySelector('.close-sprint-error');
    const choices=group=>Object.fromEntries([...panel.querySelectorAll(`select[data-${group}]`)].map(el=>[el.dataset[group],el.value]));
    const rest=()=>actual.dataset.amount===undefined?null:Number(actual.dataset.amount);
    const decision=()=>reconcileClosure(model,rest(),choices('payment'),choices('pot'),dest.value,confirm.checked);
    const render=()=>{
      const d=decision(),remaining=rest();
      panel.querySelector('[data-book]').textContent=rub(d.book);
      panel.querySelector('[data-gap]').textContent=d.gap===null?'—':d.gap>=0?rub(d.gap):'+'+rub(-d.gap);
      panel.querySelector('.close-sprint-gap span').textContent=d.gap===null||d.gap>=0?'Невнесённые траты':'Необъяснённый излишек';
      panel.querySelector('[data-category-row]').hidden=d.gap<=0;
      panel.querySelector('[data-destination-row]').hidden=remaining<=0;
      panel.querySelector('[data-transfer-confirm]').hidden=remaining<=0||dest.value==='next';
      status.textContent=remaining===null?'Укажите остаток, даже если он нулевой.':d.gap<0?'Уточните поступления и уже записанные траты прошлого спринта.':remaining>0&&dest.value==='next'?'Перенос учитывается отдельно от зарплаты.':'';
      panel.querySelector('.close-sprint-submit').disabled=busy||!d.ready||d.gap>0&&!category.value;
    };
    bindAmountPad(actual,'Фактически осталось',()=>date.formatRange(start,end),amount=>{
      actual.dataset.amount=amount;actual.value=String(amount);render();
    });
    for(const el of panel.querySelectorAll('select,input[type=checkbox]'))el.addEventListener('change',render);
    dest.addEventListener('change',()=>{confirm.checked=false;render();});
    panel.querySelector('.close-sprint-subedit').onclick=()=>inlineHandlers.pickPeriod(previous.year,previous.month,previous.half);
    panel.querySelector('.close-sprint-submit').onclick=async()=>{
      const d=decision();if(busy||!d.ready)return;
      busy=true;render();
      try{
        await submit(previous,{remaining:rest(),category:category.value,destination:dest.value,confirmed_transfer:confirm.checked,payments:d.payments,pots:d.pots});
      }catch(error){if(review===model)status.textContent=error.message||'Не удалось сохранить. Обновите данные.';}
      finally{if(review===model){busy=false;panel.querySelector('.close-sprint-submit').disabled=!decision().ready;}}
    };
    panel.hidden=false;panel.open=false;render();
  }
  return {show:openPeriod,error(previous,retry){
    const {start,end}=periodRange(previous.year,previous.month,previous.half);
    panel.innerHTML=`<summary><span><b>Закрыть прошлый спринт</b><small>${date.formatRange(start,end)} · не удалось загрузить</small></span><i aria-hidden="true">↻</i></summary>`;
    panel.querySelector('summary').onclick=e=>{e.preventDefault();retry();};
    panel.hidden=false;panel.open=false;
  },hide(){panel.hidden=true;panel.open=false;panel.replaceChildren();review=period=null;},panel};
}

// A previous snapshot is staged, never published over the current editor.
// Only load it on the live current sprint and when the previous revision changes.
export function installCloseSprint({storage,refresh}) {
  let key=null,token=0,current=null;
  const card=installCloseSprintCard({categories:()=>cats,submit:async(previous,values)=>{
    const captured=key;
    if(!current||captured===null||!same(state,initialPeriod(businessDate(),'cloud')))throw new Error('Спринт изменился. Обновите данные.');
    const data={...values,previous_id:previous.id,previous_revision:previous.revision,
      next_id:current.id,next_revision:current.revision};
    const saved=await runSaveAction(async()=>{await storage.closeSprint(data);return true;});
    if(saved!==true)throw new Error('Не удалось закрыть. Обновите данные и повторите сверку.');
    if(captured===key){card.hide();try{await refresh();flash('Спринт закрыт');}catch{flash('Закрыто. Обновите данные для новых сумм.',true);}}
  }});
  function render(){
    const now=initialPeriod(businessDate(),'cloud'),previousPeriod=shiftPeriod(now,-1);
    current=state.allMonths.find(m=>same(m,now));
    const previous=state.allMonths.find(m=>same(m,previousPeriod));
    const live=same(state,now)&&current&&previous&&Object.hasOwn(previous,'closed_revision')
      &&(previous.closed_revision==null||Number(previous.closed_revision)!==Number(previous.revision));
    if(!live){if(key!==null){key=null;token++;card.hide();}return;}
    const generation=storage.getContext().generation;
    const nextKey=JSON.stringify([generation,previous.id,previous.revision,current.id]);
    if(nextKey===key)return;
    key=nextKey;const epoch=++token;card.hide();
    storage.getSnapshot(previousPeriod).then(snapshot=>{
      if(epoch!==token||generation!==storage.getContext().generation||key!==nextKey)return;
      const row=snapshot.months.find(m=>m.id===previous.id);
      if(!row||row.revision!==previous.revision||snapshot.links?.unavailable){card.error(previous,()=>{key=null;render();});return;}
      card.show(row,closeReview(row,snapshot.entries,snapshot.links));
    }).catch(()=>{if(epoch===token&&generation===storage.getContext().generation)card.error(previous,()=>{key=null;render();});});
  }
  return {render};
}
