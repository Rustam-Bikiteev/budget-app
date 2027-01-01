import {state,cats,$,esc,flash,runSaveAction,inlineHandlers} from '../shared/core.js';
import {businessDate,initialPeriod,shiftPeriod,periodRange} from '../shared/domain.mjs';
import {closeReview,reconcileClosure,planDestination} from '../shared/close-sprint.mjs';
import {bindAmountPad} from './amount-pad.mjs';

const rub=n=>new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2}).format(n)+' ₽';
const date=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short'});
const same=(a,b)=>a&&b&&['year','month','half'].every(k=>a[k]===b[k]);

export function installCloseSprintCard({categories,submit}) {
  const host=document.querySelector('.lilac-analytics');
  const panel=document.createElement('details');
  panel.className='close-sprint-preview';panel.hidden=true;
  const periodButton=$('month-label');
  const flag=document.createElement('span');flag.className='close-sprint-flag';flag.hidden=true;flag.textContent='!';
  flag.title='Нужно закрыть прошлый спринт';flag.setAttribute('aria-label','Нужно закрыть прошлый спринт');
  periodButton.append(flag);
  let review,period,busy=false;
  host.prepend(panel);
  function openPeriod(previous,model){
    period=previous;review=model;busy=false;
    const {start,end}=periodRange(period.year,period.month,period.half);
    const unpaidRows=(rows,group)=>rows.map(row=>`<div class="close-sprint-row"><span>${esc(row.title)}<small>${group==='payment'?'Обязательный платёж':'Взнос в кубышку'} · ${rub(row.amount)}</small></span><select data-${group}="${esc(row.id)}" aria-label="${esc(row.title)}"><option value="">Решить</option><option value="paid">${group==='payment'?'Уже оплатили':'Уже внесли'}</option><option value="move">Перенести</option><option value="covered">Уже в новом плане</option><option value="cancel">Отменить</option></select></div>`).join('');
    const pending=[...model.payments,...model.pots],count=pending.length,unresolvedTotal=pending.reduce((sum,row)=>sum+row.amount,0);
    panel.innerHTML=`
      <summary><span><b>Закрыть прошлый спринт</b><small>${date.formatRange(start,end)} · нужна сверка</small></span><span class="close-sprint-amount"><b>${rub(model.book)}</b><small>до сверки</small></span><i aria-hidden="true">⌄</i></summary>
      <div class="close-sprint-content close-sprint-simple">
        <h3>Как закрыть?</h3>
        <div class="close-sprint-modes" role="group" aria-label="Как закрыть спринт">
          <button type="button" class="close-sprint-zero" data-close-mode="zero" aria-pressed="false">Закрыть в ноль<small>Всё потрачено</small></button>
          <button type="button" data-close-mode="pot" aria-pressed="false" ${model.destinations.length?'':'disabled'}>В кубышку<small>Отложить остаток</small></button>
          <button type="button" data-close-mode="plan" aria-pressed="false">В следующий спринт<small>Добавить в план</small></button>
        </div>
        <section class="close-sprint-reconcile" hidden>
          ${count?`<div class="close-sprint-pending"><div><b>Незавершённое · ${rub(unresolvedTotal)}</b><small>${count} поз. · <span data-resolved>0 решено</span></small></div>
          <select id="close-bulk" aria-label="Что сделать с незавершёнными позициями"><option value="">Выбрать действие</option><option value="paid">Уже всё выполнено</option><option value="move">Перенести всё</option><option value="covered">Всё уже в новом плане</option><option value="cancel">Отменить всё</option><option value="custom">Настроить отдельно</option></select></div>
          <details class="close-sprint-unpaid"><summary>Посмотреть позиции</summary>${unpaidRows(model.payments,'payment')}${unpaidRows(model.pots,'pot')}</details>`:''}
          <div class="close-sprint-balances"><div class="close-sprint-book"><span>По учёту</span><strong data-book>${rub(model.book)}</strong></div>
          <div class="close-sprint-cash" hidden><label class="close-sprint-cash-field"><span>Реально осталось</span><input id="close-actual" placeholder="Указать" readonly inputmode="none" aria-haspopup="dialog" aria-label="Фактически осталось" aria-describedby="close-cash-note"><small id="close-cash-note">Без новых поступлений</small></label>
          <button type="button" class="close-sprint-whole pots-quiet">Весь остаток по учёту</button></div></div>
          <div class="close-sprint-row" data-destination-row hidden><label for="close-destination">Куда направить</label><select id="close-destination" aria-label="Куда перенести остаток"></select></div>
          <label class="close-sprint-confirm" data-transfer-confirm hidden><input type="checkbox" id="close-transferred"> Уже перевели деньги в кубышку</label>
        </section>
        <section class="close-sprint-result" hidden>
          <h3>После закрытия</h3>
          <div class="close-sprint-gap"><span>Невнесённые траты</span><b data-gap>—</b></div>
          <div class="close-sprint-row" data-category-row hidden><label for="close-category">Записать в категорию</label><select id="close-category" aria-label="Категория незаписанных трат"></select></div>
          <p class="close-sprint-outcome" aria-live="polite"></p>
        </section>
        <p class="close-sprint-error" role="status"></p>
        <button type="button" class="close-sprint-subedit">Открыть прошлый спринт</button>
        <button type="button" class="close-sprint-submit">Закрыть спринт</button>
      </div>`;
    const category=panel.querySelector('#close-category');
    for(const c of categories())category.add(new Option(c.name,c.id,c.default,c.default));
    const actual=$('close-actual'),dest=$('close-destination'),confirm=$('close-transferred');
    const status=panel.querySelector('.close-sprint-error'),bulk=panel.querySelector('#close-bulk'),unpaid=panel.querySelector('.close-sprint-unpaid');
    const pendingSelects=[...panel.querySelectorAll('select[data-payment],select[data-pot]')];
    const modes=[...panel.querySelectorAll('[data-close-mode]')];
    let mode='';
    const choices=group=>Object.fromEntries([...panel.querySelectorAll(`select[data-${group}]`)].map(el=>[el.dataset[group],el.value]));
    const rest=()=>actual.dataset.amount===undefined?null:Number(actual.dataset.amount);
    const destination=()=>mode==='zero'?'next':dest.value;
    const decision=()=>reconcileClosure(model,rest(),choices('payment'),choices('pot'),destination(),confirm.checked);
    const render=()=>{
      const d=decision(),remaining=rest(),entry=(model.planEntries??[]).find(e=>planDestination(e)===dest.value);
      panel.querySelector('[data-book]').textContent=rub(d.book);
      if(bulk)panel.querySelector('[data-resolved]').textContent=pendingSelects.filter(s=>s.value).length+' из '+pendingSelects.length+' решено';
      panel.querySelector('.close-sprint-reconcile').hidden=!mode;
      panel.querySelector('.close-sprint-cash').hidden=!mode||mode==='zero';
      const whole=panel.querySelector('.close-sprint-whole');whole.disabled=!d.resolved||d.book<=0;whole.hidden=d.resolved&&remaining===d.book;
      whole.textContent=d.resolved&&d.book>0?'Осталось '+rub(d.book)+' (по учёту)':'Весь остаток по учёту';
      panel.querySelector('[data-destination-row]').hidden=!mode||mode==='zero';
      panel.querySelector('[data-transfer-confirm]').hidden=mode!=='pot'||!(remaining>0)||!dest.value;
      panel.querySelector('.close-sprint-result').hidden=!mode||remaining===null||!d.resolved;
      panel.querySelector('[data-gap]').textContent=d.gap===null?'—':d.gap>=0?rub(d.gap):'+'+rub(-d.gap);
      panel.querySelector('.close-sprint-gap span').textContent=d.gap===null||d.gap>=0?'Невнесённые траты':'Излишек без источника';
      const needsCategory=d.gap>0||mode==='plan'&&dest.value==='next-plan'&&remaining>0;
      panel.querySelector('[data-category-row]').hidden=!needsCategory;
      panel.querySelector('[data-category-row] label').textContent=dest.value==='next-plan'&&d.gap>0?'Категория трат и новой статьи':dest.value==='next-plan'?'Категория новой статьи':'Категория неразнесённых трат';
      const outcome=panel.querySelector('.close-sprint-outcome');
      outcome.textContent=remaining===0?'Остаток прошлого спринта: 0 ₽.':remaining>0&&entry?`План «${entry.title}»: ${rub(entry.planned)} → ${rub(Math.max(entry.planned,entry.actual)+remaining)}. Факт не меняется.`:remaining>0&&dest.value==='next-plan'?`Новая статья «Перенос прошлого спринта»: ${rub(remaining)}. Факт 0 ₽.`:remaining>0&&dest.value==='next'?`В новый спринт: +${rub(remaining)} свободных средств.`:remaining>0&&dest.value.startsWith('pot-')?`В кубышку «${dest.selectedOptions[0]?.textContent}»: +${rub(remaining)}.`:'';
      status.textContent=!mode?'Выберите способ закрытия.':!d.resolved?'Решите, что сделать с незавершёнными позициями.':remaining===null?'Укажите реальный остаток.':d.gap<0?'Уточните прошлые поступления и траты. Остаток не может быть больше учётного.':mode!=='zero'&&remaining===0?'Для нуля выберите «Закрыть в ноль».':mode!=='zero'&&!dest.value?'Выберите назначение.':'';
      panel.querySelector('.close-sprint-submit').disabled=busy||!mode||!d.ready||mode!=='zero'&&!(remaining>0)||needsCategory&&!category.value;
    };
    const setAmount=amount=>{actual.dataset.amount=amount;actual.value=String(amount);confirm.checked=false;render();};
    function selectMode(next){
      if(mode===next)return;
      const previousMode=mode;mode=next;
      for(const button of modes)button.setAttribute('aria-pressed',String(button.dataset.closeMode===mode));
      dest.replaceChildren();confirm.checked=false;
      if(mode==='pot'){
        dest.add(new Option('Выберите кубышку',''));
        for(const g of model.destinations)dest.add(new Option(g.title,'pot-'+g.id));
      }else if(mode==='plan'){
        dest.add(new Option('Выберите статью',''));
        for(const e of model.planEntries??[])dest.add(new Option(e.title+' · '+rub(e.planned),planDestination(e)));
        dest.add(new Option('Новая статья «Перенос прошлого спринта»','next-plan'));
        dest.add(new Option('Без распределения · свободно','next'));
      }
      if(mode==='zero')setAmount(0);
      else{if(previousMode==='zero'){delete actual.dataset.amount;actual.value='';}render();}
    }
    modes.forEach(b=>b.onclick=()=>selectMode(b.dataset.closeMode));
    bindAmountPad(actual,'Фактически осталось',()=>date.formatRange(start,end),setAmount);
    panel.querySelector('.close-sprint-whole').onclick=()=>{const d=decision();if(d.resolved&&d.book>0)setAmount(d.book);};
    if(bulk)bulk.onchange=()=>{
      if(bulk.value==='custom')unpaid.open=true;
      else if(bulk.value){pendingSelects.forEach(s=>s.value=bulk.value);unpaid.open=false;}
      else unpaid.open=true;
      render();
    };
    for(const el of pendingSelects)el.onchange=()=>{if(bulk)bulk.value='custom';render();};
    dest.onchange=()=>{confirm.checked=false;render();};confirm.onchange=category.onchange=render;
    panel.querySelector('.close-sprint-subedit').onclick=()=>inlineHandlers.pickPeriod(previous.year,previous.month,previous.half);
    panel.querySelector('.close-sprint-submit').onclick=async()=>{
      const d=decision();if(busy||panel.querySelector('.close-sprint-submit').disabled||!d.ready)return;
      busy=true;render();let writeError='';
      try{
        await submit(previous,{remaining:rest(),category:category.value,destination:destination(),confirmed_transfer:confirm.checked,payments:d.payments,pots:d.pots});
      }catch(error){writeError=error.message||'Не удалось сохранить. Обновите данные.';}
      finally{if(review===model){busy=false;render();if(writeError)status.textContent=writeError;}}
    };
    flag.hidden=false;panel.hidden=false;panel.open=false;render();
  }
  return {show:openPeriod,error(previous,retry){
    const {start,end}=periodRange(previous.year,previous.month,previous.half);
    panel.innerHTML=`<summary><span><b>Закрыть прошлый спринт</b><small>${date.formatRange(start,end)} · не удалось загрузить</small></span><i aria-hidden="true">↻</i></summary>`;
    panel.querySelector('summary').onclick=e=>{e.preventDefault();retry();};
    flag.hidden=false;panel.hidden=false;panel.open=false;
  },hide(){flag.hidden=true;panel.hidden=true;panel.open=false;panel.replaceChildren();review=period=null;},panel};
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
      card.show(row,closeReview(row,snapshot.entries,snapshot.links,state.entries));
    }).catch(()=>{if(epoch===token&&generation===storage.getContext().generation)card.error(previous,()=>{key=null;render();});});
  }
  return {render};
}
