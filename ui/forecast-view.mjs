import { amountField as amount, prepareAmounts, goalCaption } from './amount-fields.mjs?v=2';
import { forecast } from '../shared/forecast.mjs';
const fmt = new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
const days = new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',year:'numeric'});
const short = new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short'});
const date = value=>new Date(value+'T12:00:00');
const pretty = value=>short.format(date(value));
const range = (start,end)=>days.formatRange(date(start),date(end));
const rub = value=>fmt.format(value)+' ₽';
const esc = value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
const dateField = (name,value,s,label)=>`<input name="${name}" type="date" min="${s.start}" max="${s.end}" value="${value}" aria-label="${esc(label)}" required>`;

export function installForecastView({panel,request,onBack,afterApply,flash,onEditGoal}) {
  let snapshot, visible=false;
  const details = new Set();
  const dialog = document.createElement('dialog');
  dialog.className='pots-dialog forecast-dialog';
  dialog.setAttribute('aria-labelledby','forecast-dialog-title');
  document.body.append(dialog);

  async function call(path='/v1/forecast', method='GET', body) {
    // A caller provides either the offline demo or a family-scoped transport.
    const response=await request(new Request('https://budget-demo.invalid'+path,{ method,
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
    return `<li>${pretty(w.date)} · ${esc(title)} · ${w.kind==='payment'?'Оплата':'Взнос'}: −${rub(w.amount)}</li>`;
  }
  function render() {
    if(!visible||!snapshot) return;
    const {result,draft,active}=snapshot, plan=draft??active;
    const autoStarts=new Set(snapshot.autoStarts??[]);
    const goals=new Map(result.goals.map(p=>[p.id,p]));
    const goalSummary=result.goals.filter(p=>p.target>0||p.due||p.balance>0||
      (onEditGoal&&(p.id!==1||p.title!=='Без цели')));
    const warnings=result.rows.flatMap(s=>s.warnings);
    const totalNow=result.goals.reduce((sum,p)=>sum+p.balance,0);
    panel.innerHTML=`
      <div class="forecast-head"><button type="button" class="pots-quiet" data-forecast="back">К кубышкам</button>
        <span class="forecast-badge ${draft?'is-draft':''}">${draft?'Черновик':'Действующий план'}</span></div>
      <div class="lilac-asset pots-total"><span>Накоплено сейчас</span><strong>${rub(totalNow)}</strong>
        <span>${range(result.start,result.end)}</span>
      </div>
      ${snapshot.rolling?`<details class="forecast-templates"><summary>Шаблоны</summary>
        <div class="forecast-toolbar">${[1,2].map(half=>`<button type="button" class="confirm-cancel" data-forecast="template"
          data-half="${half}">С ${half===1?'10-го':'25-го'}${snapshot.rolling.halves[half]?' ✓':''}</button>`).join('')}</div>
      </details>`:''}
      ${warnings.length ? `<p class="forecast-alert" role="status">${warning(warnings[0],goals).replace(/^<li>|<\/li>$/g,'')}${warnings.length>1?` · +${warnings.length-1}`:''}</p>` : ''}
      <h2 class="forecast-title" ${goalSummary.length?'':'hidden'}>Кубышки сейчас</h2>
      <div class="forecast-goals">${goalSummary.map(g=>{
        const caption=goalCaption(g);
        const tag=onEditGoal?'button':'div';
        return `<${tag} class="forecast-goal"${onEditGoal?` type="button" data-forecast="goal-settings" data-id="${g.id}" aria-label="Настройки: ${esc(g.title)}"`:''}><div class="forecast-goal-line"><strong>${esc(g.title)}</strong><b>${rub(g.balance)}</b></div>
          ${g.target>0?`<progress value="${Math.min(g.target,g.balance)}" max="${g.target}" aria-label="Прогресс: ${esc(g.title)}"></progress>`:''}
          ${caption?`<small class="forecast-meta">${esc(caption)}</small>`:''}</${tag}>`;
      }).join('')}</div>
      <h2 class="forecast-title">Шесть спринтов</h2>
      <div class="forecast-periods">${result.rows.map((r,i)=>{
        const s=plan[i], contributions=new Map(s.contributions.filter(x=>x.amount>0).map(x=>[x.id,x.amount]));
        const total=Object.values(r.balances).reduce((a,b)=>a+b,0);
        const shown=result.goals.filter(g=>r.balances[g.id]>0||contributions.has(g.id)||s.payment?.id===g.id);
        const skipped=new Set(r.warnings.filter(w=>w.kind==='contribution').map(w=>w.id));
        const movement=g=>{
          const contribution=contributions.get(g.id);
          const payment=s.payment?.id===g.id?s.payment.amount:0;
          const items=[];
          if(contribution)items.push(`<span data-movement="contribution">+${rub(contribution)}${skipped.has(g.id)?' <small>не учтено</small>':''}</span>`);
          if(payment)items.push(`<span data-movement="payment" class="forecast-payment">−${rub(payment)}${!r.paid?' <small>не учтено</small>':''}</span>`);
          return items.join('')||'—';
        };
        return `<details data-period="${i}" ${details.has(i)?'open':''}>
          <summary><strong>${encRange(s)}</strong>${autoStarts.has(s.start)?'<small>Из шаблона</small>':''}</summary>
          <div class="forecast-body">
          <div class="forecast-edit-total"><span>К концу спринта</span><strong class="forecast-period-total">${rub(total)}</strong></div>
          <div class="forecast-ledger">
            <span></span><b>Накопится</b><span>Движение</span>
            ${shown.map(g=>`<span>${esc(g.title)}</span><b data-balance="${g.id}">${r.balances[g.id]>0?rub(r.balances[g.id]):'—'}</b>
              <span data-movements="${g.id}">${movement(g)}</span>`).join('')}
          </div><dl>
            <div><dt>Всего взносов</dt><dd>${rub(r.contributed)}</dd></div>
            ${r.contributed!==r.planned?`<div><dt>Взносы по плану</dt><dd>${rub(r.planned)}</dd></div>`:''}
            ${r.paid?`<div><dt>Оплаты из кубышек</dt><dd>${rub(r.paid)}</dd></div>`:''}
            <div><dt>Свободно</dt><dd>${rub(r.closing)}</dd></div></dl>
          ${r.warnings.length?`<ul class="forecast-warnings">${r.warnings.map(x=>warning(x,goals)).join('')}</ul>`:''}
          <button type="button" class="pots-quiet" data-forecast="edit" data-index="${i}">Изменить спринт</button></div></details>`;
      }).join('')}</div>
      ${draft?`<div class="forecast-toolbar">${(snapshot.hasSavedDraft??!!draft)?`<button type="button" class="pots-quiet" data-forecast="discard">Отменить черновик</button>`:''}
      <button type="button" class="forecast-primary" data-forecast="apply">Применить план</button></div>`:''}`;
    panel.querySelectorAll('details[data-period]').forEach(el=>el.addEventListener('toggle',()=>{
      if (!el.isConnected) return;
      if(el.open) details.add(Number(el.dataset.period));else details.delete(Number(el.dataset.period));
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
  function edit(i) {
    const plan=structuredClone(snapshot.draft??snapshot.active), s=plan[i];
    const fields=(title,key,row)=>`<div class="forecast-input-row"><strong>${title}</strong>${amount('a'+key,row.amount,title)}${dateField('d'+key,row.date,s,'Дата: '+title)}</div>`;
    const revision=snapshot.revision;
    function read(f) {
      const row = key=>({amount:Number(f.get('a'+key)||0),date:f.get('d'+key)});
      return {...s,income:[row('i0'),row('i1')],mandatory:row('m'),living:row('l'),transferDate:f.get('transfer'),
        contributions:snapshot.goals.map(g=>({id:g.id,amount:Number(f.get('c'+g.id)||0)})),
        payment:Number(f.get('aw'))>0&&f.get('pot')?{id:Number(f.get('pot')),...row('w')}:null};
    }
    const form=showDialog('Спринт · '+encRange(s),`
      <div class="forecast-edit-total"><span>Накопится</span><strong data-edit-total></strong></div>
      <details class="pots-movements" open><summary>Взносы</summary>
        <div class="forecast-ledger">
        <span></span><b>Накопится</b><span>Взнос</span>
        ${snapshot.goals.map(g=>`<span>${esc(g.title)}</span><b data-edit-balance="${g.id}"></b>
          <div>${amount('c'+g.id,s.contributions.find(c=>c.id===g.id)?.amount||'','Взнос: '+g.title)}</div>`).join('')}</div>
        <label>Дата взносов ${dateField('transfer',s.transferDate,s,'Дата взносов')}</label>
      </details>
      <details><summary>Доходы и расходы</summary><div class="forecast-input-grid">
        ${fields('Поступление 1','i0',s.income[0])}${fields('Поступление 2','i1',s.income[1])}
        ${fields('Обязательные','m',s.mandatory)}${fields('На жизнь','l',s.living)}
      </div></details>
      <details class="pots-movements"><summary>Оплата из кубышки</summary>
        <label>Кубышка <select name="pot" aria-label="Кубышка для оплаты"><option value="">Не запланирована</option>
        ${snapshot.goals.map(g=>`<option value="${g.id}" ${s.payment?.id===g.id?'selected':''}>${esc(g.title)}</option>`).join('')}</select></label>
        ${fields('Оплата','w',s.payment??{amount:0,date:s.end})}</details>`,'Сохранить черновик',async f=>{
      const next=read(f);
      if(Number(f.get('aw'))>0&&!next.payment) throw new Error('Выберите кубышку для оплаты.');
      plan[i]=next;
      snapshot=await call('/v1/forecast/draft','PUT',{revision,plan});
      flash('Черновик сохранён');
    });
    function update() {
      const next=plan.map((period,j)=>j===i?read(new FormData(form)):period);
      const {balances}=forecast(next,snapshot.goals).rows[i];
      form.querySelector('[data-edit-total]').textContent=rub(Object.values(balances).reduce((a,b)=>a+b,0));
      for(const cell of form.querySelectorAll('[data-edit-balance]')) cell.textContent=rub(balances[cell.dataset.editBalance]);
    }
    form.oninput=update;update();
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
    switch(button.dataset.forecast) {
      case 'open': await open();break;
      case 'back': visible=false;onBack();break;
      case 'edit': edit(Number(button.dataset.index));break;
      case 'goal-settings': onEditGoal?.(Number(button.dataset.id));break;
      case 'template': editTemplate(Number(button.dataset.half));break;
      case 'discard':
        try {snapshot=await call('/v1/forecast/draft','PUT',{revision:snapshot.revision,plan:null});render();}
        catch(e){flash(e.message,true);}
        break;
      case 'apply': {
        const {revision,draft,needsSave}=snapshot;
        showDialog('Применить прогноз?', '<p>Изменятся планы на шесть будущих спринтов. Фактические суммы и балансы кубышек не изменятся.</p>', 'Применить',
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
  async function open(){
    try{snapshot=await call();visible=true;render();window.scrollTo(0,0);}
    catch(e){flash(e.message,true);}
  }
  async function reload(){
    const previous=snapshot;
    try{
      const data=await call();
      if(visible&&snapshot===previous){snapshot=data;render();}
    }catch(e){if(visible)flash(e.message,true);}
  }
  return { get visible(){return visible;}, render, open, reload, close(){
    visible=false;snapshot=null;if(dialog.open)dialog.close();panel.replaceChildren();
  } };
}
