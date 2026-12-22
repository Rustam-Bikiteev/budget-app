import { amountField as amount, prepareAmounts, goalCaption } from './amount-fields.mjs?v=4';
import { forecast,paymentsFor,calendarYears,annualRows,firstAnnualYear,annualEmptyRows,fillAnnualPlan } from '../shared/forecast.mjs?v=4';
import {openForecastReport} from './forecast-report.mjs?v=4';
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
  let snapshot, visible=false, selectedYear=null, goalsOpen=false;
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
  function pastCard(row) {
    const h=row.history;
    const label=row.status==='current'?'Текущий':row.status==='past'?'История':'Не запланировано';
    const value=n=>n==null?'—':rub(n);
    const pairs=[['Доход','income'],['Обязательные','mandatory'],['Жизнь','living'],['Взносы','contribution'],['Оплаты из кубышек','payment']];
    return `<details class="forecast-historical ${row.status==='current'?'forecast-current':''}">
      <summary><strong>${encRange(row)}</strong><small>${label}</small></summary>
      <div class="forecast-body">${h?`<div class="forecast-ledger"><span></span><b>План</b><span>Факт</span>${pairs.map(([title,key])=>`<span>${title}</span><b>${value(h[key+'Plan'])}</b><span>${value(h[key+'Actual'])}</span>`).join('')}</div>`:'<div class="forecast-meta">Нет записанных данных</div>'}</div>
    </details>`;
  }
  function render() {
    if(!visible||!snapshot) return;
    const {result,draft,active}=snapshot, plan=draft??active;
    const autoStarts=new Set(snapshot.autoStarts??[]);
    const goals=new Map(result.goals.map(p=>[p.id,p]));
    const years=snapshot.calendar?calendarYears(snapshot):[];
    if(years.length&&!years.includes(selectedYear))selectedYear=years.includes(Math.max(firstAnnualYear,snapshot.calendar.after.year))?Math.max(firstAnnualYear,snapshot.calendar.after.year):years.at(-1);
    const calendar=years.length?annualRows(snapshot,selectedYear):null;
    const empty=calendar?annualEmptyRows(plan,selectedYear):[];
    const goalSummary=result.goals.filter(p=>p.target>0||p.due||p.balance>0||
      (onEditGoal&&(p.id!==1||p.title!=='Без цели')));
    const warnings=result.rows.flatMap(s=>s.warnings);
    const totalNow=result.goals.reduce((sum,p)=>sum+p.balance,0);
    const periodCard=(r,i)=>{
        const s=plan[i], contributions=new Map(s.contributions.filter(x=>x.amount>0).map(x=>[x.id,x.amount]));
        const total=Object.values(r.balances).reduce((a,b)=>a+b,0);
        const payments=r.paymentResults??paymentsFor(s).map(p=>({...p,paid:r.paid>=p.amount?p.amount:0}));
        const shown=result.goals.filter(g=>r.balances[g.id]>0||contributions.has(g.id)||payments.some(p=>p.id===g.id));
        const skipped=new Set(r.warnings.filter(w=>w.kind==='contribution').map(w=>w.id));
        const movement=g=>{
          const contribution=contributions.get(g.id);
          const outgoing=payments.filter(p=>p.id===g.id);
          const paid=outgoing.reduce((sum,p)=>sum+p.paid,0);
          const unpaid=outgoing.reduce((sum,p)=>sum+p.amount-p.paid,0);
          const items=[];
          if(contribution)items.push(`<span data-movement="contribution">+${rub(contribution)}${skipped.has(g.id)?' <small>не учтено</small>':''}</span>`);
          if(paid)items.push(`<span data-movement="payment" class="forecast-payment">−${rub(paid)}</span>`);
          if(unpaid)items.push(`<span data-movement="payment" class="forecast-payment">−${rub(unpaid)} <small>не учтено</small></span>`);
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
      };
    panel.innerHTML=`
      <div class="forecast-head"><button type="button" class="pots-quiet" data-forecast="back">К кубышкам</button>
        <span class="forecast-badge ${draft?'is-draft':''}">${draft?'Черновик':'Действующий план'}</span></div>
      ${calendar?`<div class="forecast-year-tabs" role="group" aria-label="Год">${years.map(y=>`<button type="button" class="confirm-cancel" data-forecast="year" data-year="${y}" aria-pressed="${selectedYear===y}">${y}</button>`).join('')}</div>`:''}
      <button type="button" class="forecast-primary forecast-report-top" data-forecast="report">График ↗</button>
      <div class="lilac-asset pots-total"><span>Накоплено сейчас</span><strong>${rub(totalNow)}</strong>
        <span>${range(result.start,result.end)}</span>
      </div>
      ${calendar&&empty.length?`<button type="button" class="confirm-cancel" data-forecast="fill-year">Спланировать ${selectedYear}</button>`:''}
      ${!calendar&&snapshot.rolling?`<details class="forecast-templates"><summary>Шаблоны</summary>
        <div class="forecast-toolbar">${[1,2].map(half=>`<button type="button" class="confirm-cancel" data-forecast="template"
          data-half="${half}">С ${half===1?'10-го':'25-го'}${snapshot.rolling.halves[half]?' ✓':''}</button>`).join('')}</div>
      </details>`:''}
      ${warnings.length ? `<p class="forecast-alert" role="status">${warning(warnings[0],goals).replace(/^<li>|<\/li>$/g,'')}${warnings.length>1?` · +${warnings.length-1}`:''}</p>` : ''}
      <details class="forecast-goal-disclosure" ${goalSummary.length?'':'hidden'} ${goalsOpen?'open':''}><summary>Кубышки сейчас</summary>
      <div class="forecast-goals">${goalSummary.map(g=>{
        const caption=goalCaption(g);
        const tag=onEditGoal?'button':'div';
        return `<${tag} class="forecast-goal"${onEditGoal?` type="button" data-forecast="goal-settings" data-id="${g.id}" aria-label="Настройки: ${esc(g.title)}"`:''}><div class="forecast-goal-line"><strong>${esc(g.title)}</strong><b>${rub(g.balance)}</b></div>
          ${g.target>0?`<progress value="${Math.min(g.target,g.balance)}" max="${g.target}" aria-label="Прогресс: ${esc(g.title)}"></progress>`:''}
          ${caption?`<small class="forecast-meta">${esc(caption)}</small>`:''}</${tag}>`;
      }).join('')}</div></details>
      <h2 class="forecast-title">${calendar?'Спринты':'Шесть спринтов'}</h2>
      <div class="forecast-periods">${calendar?`
        ${selectedYear===firstAnnualYear?plan.map((s,i)=>s.start<firstAnnualYear+'-01-01'?`<div class="forecast-month">Переходный спринт</div>${periodCard(result.rows[i],i)}`:'').join(''):''}
        ${calendar.map((row,i)=>`${i%2===0?`<h3 class="forecast-month">${date(row.start).toLocaleDateString('ru-RU',{month:'long'})}</h3>`:''}${row.forecastIndex!==undefined?periodCard(result.rows[row.forecastIndex],row.forecastIndex):pastCard(row)}`).join('')}`:
          result.rows.map(periodCard).join('')}</div>
      ${draft?`<div class="forecast-toolbar">${(snapshot.hasSavedDraft??!!draft)?`<button type="button" class="pots-quiet" data-forecast="discard">Отменить черновик</button>`:''}
      <button type="button" class="forecast-primary" data-forecast="apply">Применить план</button></div>`:''}
      <button type="button" class="forecast-primary forecast-report-open" data-forecast="report">График накоплений и оплат ↗</button>`;
    const goalDisclosure=panel.querySelector('.forecast-goal-disclosure');
    goalDisclosure.addEventListener('toggle',()=>{if(goalDisclosure.isConnected)goalsOpen=goalDisclosure.open;});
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
    form.refreshAmounts=prepareAmounts(dialog, dialog.querySelector('h2').textContent);
    dialog.showModal();
    return form;
  }
  function edit(i) {
    const plan=structuredClone(snapshot.draft??snapshot.active), s=plan[i];
    const fields=(title,key,row)=>`<div class="forecast-input-row"><strong>${title}</strong>${amount('a'+key,row.amount,title)}${dateField('d'+key,row.date,s,'Дата: '+title)}</div>`;
    const revision=snapshot.revision;
    let serial=0;
    const paymentRow=(g,p={amount:0,date:s.end})=>{
      const key='pay'+serial++;
      return `<div class="forecast-payment-row" data-pay-pot="${g.id}" data-pay-key="${key}">
        ${amount('a'+key,p.amount||'','Сумма оплаты: '+g.title)}
        ${dateField('d'+key,p.date,s,'Дата оплаты: '+g.title)}
        <button type="button" class="pots-quiet" data-remove-payment aria-label="Удалить оплату: ${esc(g.title)}">×</button></div>`;
    };
    function read(f) {
      const row = key=>({amount:Number(f.get('a'+key)||0),date:f.get('d'+key)});
      const payments=[...form.querySelectorAll('[data-pay-key]')].map(el=>({id:Number(el.dataset.payPot),...row(el.dataset.payKey)}))
        .filter(p=>p.amount!==0);
      return {...s,income:[row('i0'),row('i1')],mandatory:row('m'),living:row('l'),transferDate:f.get('transfer'),
        contributions:snapshot.goals.map(g=>({id:g.id,amount:Number(f.get('c'+g.id)||0)})),payment:null,payments};
    }
    const form=showDialog('Спринт · '+encRange(s),`
      <div class="forecast-edit-total"><span>Накопится</span><strong data-edit-total></strong></div>
      <details class="pots-movements" open><summary>Взносы и траты</summary>
        <div class="forecast-edit-ledger">
          <div class="forecast-edit-row forecast-edit-head"><span></span><b>Накопится</b><span>Взнос</span><span>Траты</span></div>
          ${snapshot.goals.map(g=>`<div class="forecast-edit-row" data-edit-pot="${g.id}">
            <span class="forecast-edit-name">${esc(g.title)}</span><b data-edit-balance="${g.id}"></b>
            <div class="forecast-edit-field"><span>Взнос</span>${amount('c'+g.id,s.contributions.find(c=>c.id===g.id)?.amount||'','Взнос: '+g.title)}</div>
            <div class="forecast-edit-field"><span>Траты</span><button type="button" class="pots-amount" data-toggle-payments="${g.id}" aria-expanded="false" aria-label="Траты: ${esc(g.title)}"></button></div>
            <div class="forecast-payment-editor" hidden>
              <div data-payment-list>${paymentsFor(s).filter(p=>p.id===g.id).map(p=>paymentRow(g,p)).join('')}</div>
              <button type="button" class="confirm-cancel" data-add-payment>+ Оплата</button>
            </div></div>`).join('')}
        </div>
        <label>Дата взносов ${dateField('transfer',s.transferDate,s,'Дата взносов')}</label>
      </details>
      <details><summary>Доходы и расходы</summary><div class="forecast-input-grid">
        ${fields('Поступление 1','i0',s.income[0])}${fields('Поступление 2','i1',s.income[1])}
        ${fields('Обязательные','m',s.mandatory)}${fields('На жизнь','l',s.living)}
      </div></details>`,'Сохранить черновик',async f=>{
      plan[i]=read(f);
      snapshot=await call('/v1/forecast/draft','PUT',{revision,plan});
      flash('Черновик сохранён');
    });
    function update() {
      const edited=read(new FormData(form));
      const next=plan.map((period,j)=>j===i?edited:period);
      const {balances}=forecast(next,snapshot.goals).rows[i];
      form.querySelector('[data-edit-total]').textContent=rub(Object.values(balances).reduce((a,b)=>a+b,0));
      for(const cell of form.querySelectorAll('[data-edit-balance]')) cell.textContent=rub(balances[cell.dataset.editBalance]);
      for(const cell of form.querySelectorAll('[data-toggle-payments]')){
        const total=edited.payments.filter(p=>p.id===Number(cell.dataset.togglePayments)).reduce((sum,p)=>sum+p.amount,0);
        cell.textContent=total?rub(total):'—';
      }
    }
    function add(row){
      if(form.querySelectorAll('[data-pay-key]').length>=50){
        form.querySelector('.pots-error').textContent='До 50 оплат в одном спринте.';return;
      }
      const g=snapshot.goals.find(g=>g.id===Number(row.dataset.editPot));
      row.querySelector('[data-payment-list]').insertAdjacentHTML('beforeend',paymentRow(g));
      form.refreshAmounts();update();
    }
    form.addEventListener('click',event=>{
      const toggle=event.target.closest('[data-toggle-payments]');
      if(toggle){
        const row=toggle.closest('[data-edit-pot]'), editor=row.querySelector('.forecast-payment-editor');
        editor.hidden=!editor.hidden;
        toggle.setAttribute('aria-expanded',String(!editor.hidden));
        if(!editor.hidden&&!row.querySelector('[data-pay-key]'))add(row);
        return;
      }
      const plus=event.target.closest('[data-add-payment]');
      if(plus){add(plus.closest('[data-edit-pot]'));return;}
      const remove=event.target.closest('[data-remove-payment]');
      if(remove){remove.closest('[data-pay-key]').remove();update();}
    });
    form.oninput=update;update();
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
    switch(button.dataset.forecast) {
      case 'open': await open();break;
      case 'back': visible=false;onBack();break;
      case 'year': selectedYear=Number(button.dataset.year);render();break;
      case 'edit': edit(Number(button.dataset.index));break;
      case 'goal-settings': onEditGoal?.(Number(button.dataset.id));break;
      case 'template': editTemplate(Number(button.dataset.half));break;
      case 'fill-year': editYear(selectedYear);break;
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
    visible=false;snapshot=null;goalsOpen=false;if(dialog.open)dialog.close();panel.replaceChildren();
  } };
}
