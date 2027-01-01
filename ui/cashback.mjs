import { CASHBACK_BANKS,CASHBACK_CATEGORIES,calendarMonth,shiftCashbackMonth,monthLabel,groupCashback,validateCashbackCard,cashbackCategorySuggestions } from '../shared/cashback.mjs';
import { businessDate } from '../shared/domain.mjs';
import { esc } from '../shared/core.js';

const percent=n=>new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2}).format(n)+'%';
const attr=value=>esc(String(value??''));
const choices=(values,selected)=>[...new Set([...values,selected].filter(Boolean))].map(value=>`<option value="${attr(value)}"${value===selected?' selected':''}>${esc(value)}</option>`).join('');

export function installCashback({store,root}) {
  let current=calendarMonth(businessDate()), month=current, view='bank', owner='all', cards=[], query='', revision=0, editing=null, editingRow=null, undo=null, writing=false, active=false, scope=0, loaded=false;
  const section=document.createElement('section');
  section.className='lilac-only cashback-page';
  section.innerHTML=`
    <div class="cashback-toolbar">
      <div class="cashback-month" role="group" aria-label="Период кэшбэка" id="cb-month"></div>
      <button type="button" class="cashback-btn cashback-primary" id="cb-add">+ Банк</button>
    </div>
    <div class="cashback-controls">
      <div class="cashback-segment" role="group" aria-label="Представление"><button type="button" data-cb-view="bank">По банкам</button><button type="button" data-cb-view="category">По категориям</button></div>
      <div class="cashback-owners" role="group" aria-label="Владелец"><button type="button" data-cb-owner="all">Все</button></div>
      <input type="search" id="cb-search" placeholder="Найти категорию или банк" aria-label="Поиск по кэшбэку" autocomplete="off">
    </div>
    <div class="cashback-caption" id="cb-caption" aria-live="polite"></div>
    <div id="cb-list" class="cashback-list"></div>
  `;
  if(store.demo)section.querySelector('.cashback-caption').insertAdjacentHTML('beforebegin','<div class="cashback-demo-label">Демо · ставки условные</div>');
  root.append(section);
  const $=selector=>section.querySelector(selector);
  const list=$('#cb-list');
  const dialog=document.createElement('dialog');
  dialog.className='cashback-dialog';dialog.setAttribute('aria-labelledby','cb-editor-title');
  document.body.append(dialog);
  const name=id=>store.owners.find(o=>o.id===id)?.name??'Участник';
  const displayBank=card=>card.bank+(card.label?' · '+card.label:'');
  const lower=value=>value.toLocaleLowerCase('ru-RU').replaceAll('ё','е');
  const match=value=>lower(value).includes(lower(query.trim()));
  const visibleCards=()=>cards.filter(c=>owner==='all'||c.owner===owner);
  function rateRow(offer,best){
    return `<div class="cashback-rate${best?' is-max':''}"><span class="cashback-rate-text"><span>${esc(displayBank(offer))} <small class="cashback-rate-owner">· ${esc(name(offer.owner))}</small></span>${offer.note?`<small class="cashback-condition">${esc(offer.note)}</small>`:''}</span><b>${percent(offer.rate)}</b></div>`;
  }
  function renderMonths(){
    const next=shiftCashbackMonth(current,1);
    $('#cb-month').innerHTML=[[current,'Текущий'],[next,'Следующий']].map(([key,title])=>`<button type="button" data-cb-month="${key}" aria-label="${title} месяц: ${esc(monthLabel(key))}" aria-pressed="${key===month}"><small>${title}</small><b>${esc(monthLabel(key))}</b></button>`).join('');
  }
  function rowEditor(card,index){
    const offer=card.offers[index]??{};
    return `<form class="cashback-inline-form" data-row-index="${index}">
      <div class="cashback-fields"><input type="text" name="category" aria-label="Категория" placeholder="Название категории" maxlength="80" autocomplete="off" enterkeyhint="done" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="cb-category-options" value="${attr(offer.category)}" required>
      <label class="cashback-rate-field"><input type="number" name="rate" min="0.1" max="100" step="0.01" value="${attr(offer.rate??5)}" inputmode="decimal" aria-label="Процент кэшбэка" placeholder="5" required><span>%</span></label>
      <button type="submit" class="cashback-btn cashback-primary cashback-row-save" aria-label="Сохранить категорию" title="Сохранить">✓</button></div>
      <div class="cashback-category-options" id="cb-category-options" role="listbox" aria-label="Подходящие категории" hidden></div>
      <div class="cashback-inline-extra"><details${offer.note?' open':''}><summary>Условия и лимит</summary><input name="note" maxlength="240" placeholder="Например, до 1 000 ₽" value="${attr(offer.note)}"></details><button type="button" class="cashback-text-btn" data-cb-cancel-row>Отмена</button></div><p class="cashback-row-error" role="alert"></p>
    </form>`;
  }
  function bankRow(card,offer,index){
    if(editingRow?.id===card.id&&editingRow.index===index)return rowEditor(card,index);
    return `<div class="cashback-bank-row"><button type="button" class="cashback-row-trigger" data-cb-row="${index}" aria-label="Изменить: ${attr(offer.category)}, ${percent(offer.rate)}"><span>${esc(offer.category)}${offer.note?`<small class="cashback-condition">${esc(offer.note)}</small>`:''}</span><b>${percent(offer.rate)}</b></button><button type="button" class="cashback-row-delete" data-cb-delete-row="${index}" aria-label="Удалить: ${attr(offer.category)}" title="Удалить категорию">×</button></div>`;
  }
  function bankCard(card){
    const addOpen=editingRow?.id===card.id&&editingRow.index===card.offers.length;
    return `<article class="cashback-card cashback-bank-card" data-cb-card="${attr(card.id)}"><div class="cashback-card-head"><h3><button type="button" class="cashback-bank-title" data-cb-edit="${attr(card.id)}" title="Настройки банка">${esc(displayBank(card))}</button></h3><button type="button" class="cashback-text-btn cashback-add-row" data-cb-add-row>+ Категория</button></div>${card.offers.map((offer,index)=>bankRow(card,offer,index)).join('')}${addOpen?rowEditor(card,card.offers.length):!card.offers.length?'<p class="cashback-empty-inline">Категории ещё не заполнены</p>':''}${undo?.id===card.id&&undo.month===month?`<div class="cashback-undo" role="status"><span>Удалено: ${esc(undo.offer.category)}</span><button type="button" class="cashback-text-btn" data-cb-undo>Вернуть</button></div>`:''}<p class="cashback-card-error" role="alert"></p></article>`;
  }
  function render(){
    renderMonths();
    section.querySelectorAll('[data-cb-view]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.cbView===view)));
    if(owner!=='all'&&!store.owners.some(o=>o.id===owner))owner='all';
    const ownerButtons='<button type="button" data-cb-owner="all">Все</button>'+store.owners.map(o=>`<button type="button" data-cb-owner="${attr(o.id)}">${esc(o.name)}</button>`).join('');
    if($('.cashback-owners').dataset.buttons!==ownerButtons){$('.cashback-owners').innerHTML=ownerButtons;$('.cashback-owners').dataset.buttons=ownerButtons;}
    section.querySelectorAll('[data-cb-owner]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.cbOwner===owner)));
    const filtered=visibleCards();
    const groups=groupCashback(filtered);
    const filled=filtered.filter(card=>card.offers.length).length;
    const categorySearch=view==='bank'&&!!query.trim()&&groups.some(group=>match(group.category))&&!filtered.some(card=>match(displayBank(card))||match(name(card.owner)));
    const compare=view==='category'||categorySearch;
    $('#cb-add').hidden=compare;
    $('#cb-add').disabled=!loaded||!store.owners.length;
    $('#cb-caption').textContent=compare?(categorySearch?'Лучшие ставки сверху':'Лучшие ставки выделены')
      :`Заполнено: ${filled} из ${filtered.length} банков`;
    list.classList.toggle('is-bank',!compare);
    if(compare){
      const matched=(categorySearch?groups.filter(group=>match(group.category)):groups).map(group=>({...group,offers:match(group.category)?group.offers:group.offers.filter(o=>match(displayBank(o))||match(name(o.owner)))})).filter(group=>group.offers.length);
      list.innerHTML=matched.map(group=>`<article class="cashback-card"><div class="cashback-card-head"><h2>${esc(group.category)}</h2></div>${group.offers.map(offer=>rateRow(offer,offer.rate===group.best)).join('')}</article>`).join('');
    }else{
      list.innerHTML=store.owners.filter(o=>owner==='all'||o.id===owner).map(o=>{
        const banks=filtered.filter(c=>c.owner===o.id&&(match(displayBank(c))||match(o.name)||c.offers.some(x=>match(x.category))));
        return banks.length?`<div class="cashback-owner-block"><h2 class="cashback-owner-title">${esc(o.name)} <small>${banks.length}</small></h2><div class="cashback-bank-grid">${banks.map(bankCard).join('')}</div></div>`:'';
      }).join('');
    }
    if(!list.innerHTML)list.innerHTML=`<div class="cashback-card cashback-empty"><b>${query?'Ничего не найдено':'Кэшбэк ещё не заполнен'}</b><p>${query?'Попробуйте другое название.':'Добавьте банк или заполните категории на вкладке «По банкам».'}</p>${query||view==='bank'?'':'<button type="button" class="cashback-btn" data-cb-view="bank">По банкам</button>'}</div>`;
  }
  async function load(selectMonth=false){
    const now=calendarMonth(businessDate());
    if(current!==now){current=now;editingRow=null;undo=null;if(month!==current&&month!==shiftCashbackMonth(current,1))month=current;selectMonth=true;}
    if(store.ready===false)return;
    const token=++revision;loaded=false;$('#cb-add').disabled=true;list.setAttribute('aria-busy','true');renderMonths();
    if(selectMonth){cards=[];list.replaceChildren();$('#cb-caption').textContent='Загрузка…';}
    try {const result=await store.list(month);if(token===revision){cards=result;loaded=true;if(selectMonth&&!result.some(card=>card.offers.length))view='bank';render();}}
    catch(error){if(token===revision){list.innerHTML=`<div class="cashback-card cashback-empty"><p>${esc(error.message||'Не удалось загрузить кэшбэк')}</p><button type="button" class="cashback-btn" data-cb-reload>Повторить</button></div>`;$('#cb-caption').textContent='Не удалось загрузить';}}
    finally{if(token===revision)list.removeAttribute('aria-busy');}
  }
  const bankSelect=(bank)=>`<select name="bank" aria-label="Банк" required><option value="">Выберите банк</option>${choices(CASHBACK_BANKS,bank)}<option value="__custom">Другой банк…</option></select><input name="bankCustom" placeholder="Название банка" maxlength="80" hidden>`;
  function showCustom(select,input){input.hidden=select.value!=='__custom';input.required=!input.hidden;if(!input.hidden)input.focus();}
  function openEditor(card){
    editingRow=null;render();
    const stamp=scope;
    editing={month,id:card?.id??null};
    const title=card?'Изменить банк':'Добавить банк';
    dialog.innerHTML=`<form class="cashback-form"><div class="cashback-dialog-head"><h2 id="cb-editor-title">${title}</h2><button class="cashback-btn cashback-close" type="button" aria-label="Закрыть">×</button></div><p class="cashback-subtitle">Настройки банка общие для обоих месяцев</p><div class="cashback-editor-identity"><label>Владелец<select name="owner">${store.owners.map(o=>`<option value="${attr(o.id)}"${o.id===(card?.owner??(owner==='all'?store.owners[0].id:owner))?' selected':''}>${esc(o.name)}</option>`).join('')}</select></label><label>Банк${bankSelect(card?.bank)}</label></div><label>Название карты (необязательно)<input name="label" maxlength="60" placeholder="Например, дебетовая" value="${attr(card?.label)}"></label><p id="cb-error" role="alert"></p><div class="cashback-dialog-actions">${card?'<button type="button" class="cashback-btn cashback-delete" id="cb-delete">Удалить банк</button>':''}<button type="button" class="cashback-btn" id="cb-cancel">Отмена</button><button type="submit" class="cashback-btn cashback-primary">Сохранить</button></div></form>`;
    const form=dialog.querySelector('form');
    form.elements.bank.addEventListener('change',()=>showCustom(form.elements.bank,form.elements.bankCustom));
    dialog.querySelector('.cashback-close').onclick=()=>dialog.close();
    dialog.querySelector('#cb-cancel').onclick=()=>dialog.close();
    const del=dialog.querySelector('#cb-delete');
    if(del)del.onclick=async()=>{if(writing)return;if(del.dataset.confirm!=='true'){del.dataset.confirm='true';del.textContent='Удалить из обоих месяцев?';return;}writing=true;del.disabled=true;try{await store.remove(editing.month,editing.id);if(stamp!==scope)return;dialog.close();await load();}catch(e){if(stamp===scope)dialog.querySelector('#cb-error').textContent=e.message;}finally{if(stamp===scope){writing=false;del.disabled=false;}}};
    form.addEventListener('submit',async e=>{
      e.preventDefault();if(writing)return;const button=form.querySelector('[type=submit]');writing=true;button.disabled=true;
      try{
        const data=new FormData(form);
        const offers=card?.offers??[];
        const next=validateCashbackCard({id:editing.id,owner:data.get('owner'),bank:data.get('bank')==='__custom'?data.get('bankCustom'):data.get('bank'),label:data.get('label'),offers},store.owners);
        const saved=await store.save(editing.month,next);if(stamp!==scope)return;dialog.close();editingRow=null;view='bank';if(owner!=='all')owner=next.owner;query='';$('#cb-search').value='';await load();
        if(stamp===scope&&!card&&saved?.id){const added=cards.find(item=>item.id===saved.id);if(added)openRow(added,0);}
      }catch(error){if(stamp===scope)dialog.querySelector('#cb-error').textContent=error.message||'Не удалось сохранить';}finally{if(stamp===scope){writing=false;button.disabled=false;}}
    });
    dialog.showModal();
  }
  function categoryChoices(form){
    const card=cardFrom(form),index=Number(form.dataset.rowIndex);
    const values=[...CASHBACK_CATEGORIES,...(store.categories??[]),...cards.flatMap(c=>c.offers.map(x=>x.category))];
    return cashbackCategorySuggestions(values,form.elements.category.value,card?.offers.filter((_,i)=>i!==index).map(x=>x.category)??[]);
  }
  function hideCategoryOptions(form){
    form.querySelector('#cb-category-options').hidden=true;
    const input=form.elements.category;
    input.setAttribute('aria-expanded','false');input.removeAttribute('aria-activedescendant');
  }
  function showCategoryOptions(form){
    const input=form.elements.category,options=form.querySelector('#cb-category-options');
    const names=categoryChoices(form);
    options.innerHTML=names.map((name,i)=>`<button type="button" tabindex="-1" role="option" aria-selected="false" id="cb-category-opt-${i}" data-cb-category="${attr(name)}">${esc(name)}</button>`).join('');
    options.hidden=!names.length;input.setAttribute('aria-expanded',String(!!names.length));input.removeAttribute('aria-activedescendant');
  }
  function selectCategory(form,name){
    const input=form.elements.category;
    input.value=name;
    input.focus();input.setSelectionRange(name.length,name.length);
    input.dataset.cbChosen='true';hideCategoryOptions(form);
  }
  function openRow(card,index){
    editingRow={id:card.id,index};render();
    const form=list.querySelector('.cashback-inline-form');
    if(!form)return;
    form.elements.category.focus();
    if(store.loadCategoryNames){
      const other=month===current?shiftCashbackMonth(current,1):current;
      store.loadCategoryNames(other).then(()=>{
        if(form.isConnected&&document.activeElement===form.elements.category&&!form.elements.category.dataset.cbChosen&&!writing)showCategoryOptions(form);
      }).catch(()=>{});
    }
  }
  function cardFrom(element){return cards.find(card=>card.id===element.closest('[data-cb-card]')?.dataset.cbCard);}
  async function persistRows(card,offers){
    const next=validateCashbackCard({...card,offers},store.owners);
    await store.save(month,next);
  }
  async function deleteRow(card,index,button){
    const offer=card.offers[index];if(!offer||writing)return;
    const offers=card.offers.filter((_,i)=>i!==index);
    const previousUndo=undo,stamp=scope;
    writing=true;button.disabled=true;
    try{await persistRows(card,offers);if(stamp!==scope)return;undo={id:card.id,month,offer,index};editingRow=null;await load();}
    catch(error){if(stamp!==scope)return;undo=previousUndo;button.closest('.cashback-card').querySelector('.cashback-card-error').textContent=error.message;}
    finally{if(stamp===scope){writing=false;button.disabled=false;}}
  }
  async function restoreRow(card,button){
    if(!undo||undo.id!==card.id||undo.month!==month||writing)return;
    const stamp=scope,restored=[...card.offers];restored.splice(undo.index,0,undo.offer);
    writing=true;button.disabled=true;
    try{await persistRows(card,restored);if(stamp!==scope)return;undo=null;editingRow=null;await load();}
    catch(error){if(stamp!==scope)return;button.closest('.cashback-card').querySelector('.cashback-card-error').textContent=error.message;}
    finally{if(stamp===scope){writing=false;button.disabled=false;}}
  }
  section.addEventListener('submit',async event=>{
    const form=event.target.closest('.cashback-inline-form');if(!form)return;event.preventDefault();if(writing||!loaded)return;
    const card=cardFrom(form);if(!card)return;
    const index=Number(form.dataset.rowIndex),data=new FormData(form),offers=[...card.offers];
    const typed=String(data.get('category')??'').trim();
    const canonical=categoryChoices(form).find(name=>lower(name)===lower(typed));
    offers[index]={category:canonical??typed,rate:data.get('rate'),note:data.get('note')};
    const stamp=scope,save=form.querySelector('button[type=submit]');writing=true;save.disabled=true;
    try{await persistRows(card,offers);if(stamp!==scope)return;editingRow=null;await load();}
    catch(error){if(stamp!==scope)return;form.querySelector('.cashback-row-error').textContent=error.message||'Не удалось сохранить';}
    finally{if(stamp===scope){writing=false;save.disabled=false;}}
  });
  section.addEventListener('focusin',event=>{
    if(event.target.name==='category'&&event.target.closest('.cashback-inline-form')){delete event.target.dataset.cbChosen;showCategoryOptions(event.target.form);}
  });
  section.addEventListener('input',event=>{
    if(event.target.name==='category'&&event.target.closest('.cashback-inline-form')){delete event.target.dataset.cbChosen;showCategoryOptions(event.target.form);}
  });
  section.addEventListener('focusout',event=>{
    const form=event.target.closest('.cashback-inline-form');
    if(form&&event.target.name==='category'&&!event.relatedTarget?.closest('#cb-category-options'))hideCategoryOptions(form);
  });
  section.addEventListener('keydown',event=>{
    const input=event.target,form=input.closest('.cashback-inline-form');
    if(form&&input.name==='category'&&!event.isComposing&&!writing){
      const options=form.querySelector('#cb-category-options');
      if(['ArrowDown','ArrowUp'].includes(event.key)){
        event.preventDefault();
        if(options.hidden)showCategoryOptions(form);
        const items=[...options.querySelectorAll('[role=option]')];
        if(!items.length)return;
        const prior=items.findIndex(b=>b.getAttribute('aria-selected')==='true');
        const index=event.key==='ArrowDown'?Math.min(prior+1,items.length-1):prior<0?items.length-1:Math.max(prior-1,0);
        items.forEach((b,i)=>b.setAttribute('aria-selected',String(i===index)));
        input.setAttribute('aria-activedescendant',items[index].id);items[index].scrollIntoView({block:'nearest'});
        return;
      }
      const selected=options.hidden?null:options.querySelector('[aria-selected=true]');
      if(event.key==='Enter'&&selected){event.preventDefault();selectCategory(form,selected.dataset.cbCategory);return;}
      if(event.key==='Escape'&&!options.hidden){event.preventDefault();event.stopPropagation();input.dataset.cbChosen='true';hideCategoryOptions(form);return;}
    }
    if(event.key==='Escape'&&editingRow&&!writing){event.preventDefault();editingRow=null;render();}
  });
  // Keep the search input focused when tapping a suggestion, including on mobile.
  section.addEventListener('pointerdown',event=>{
    if(event.target.closest('[data-cb-category]'))event.preventDefault();
  });
  section.addEventListener('click',event=>{
    const button=event.target.closest('button');if(!button||writing)return;
    if(button.closest('[data-cb-card]')&&!loaded)return;
    if(button.hasAttribute('data-cb-category')){selectCategory(button.closest('form'),button.dataset.cbCategory);return;}
    if(button.hasAttribute('data-cb-reload')){load(true);return;}
    if(button.dataset.cbMonth){if(month===button.dataset.cbMonth)return;editingRow=null;undo=null;month=button.dataset.cbMonth;query='';$('#cb-search').value='';load(true);}
    else if(button.dataset.cbView){editingRow=null;view=button.dataset.cbView;render();}
    else if(button.dataset.cbOwner){editingRow=null;owner=button.dataset.cbOwner;render();}
    else if(button.id==='cb-add'&&loaded&&store.owners.length){editingRow=null;openEditor();}
    else if(button.hasAttribute('data-cb-cancel-row')){editingRow=null;render();}
    else {
      const card=cardFrom(button);if(!card)return;
      if(button.hasAttribute('data-cb-edit')){editingRow=null;openEditor(card);}
      else if(button.hasAttribute('data-cb-add-row'))openRow(card,card.offers.length);
      else if(button.hasAttribute('data-cb-row'))openRow(card,Number(button.dataset.cbRow));
      else if(button.hasAttribute('data-cb-delete-row'))deleteRow(card,Number(button.dataset.cbDeleteRow),button);
      else if(button.hasAttribute('data-cb-undo'))restoreRow(card,button);
    }
  });
  $('#cb-search').addEventListener('input',event=>{editingRow=null;query=event.target.value;render();});
  store.subscribe?.(()=>{
    scope++;revision++;cards=[];loaded=false;writing=false;editingRow=null;undo=null;query='';owner='all';view='bank';
    current=calendarMonth(businessDate());month=current;$('#cb-search').value='';
    if(dialog.open)dialog.close();render();list.removeAttribute('aria-busy');
    if(active&&store.ready)load(true);
  });
  const refreshVisible=()=>{if(active&&!document.hidden&&!writing&&!editingRow&&!dialog.open)load();};
  if(!store.demo){
    window.addEventListener('focus',refreshVisible);
    document.addEventListener('visibilitychange',refreshVisible);
  }
  return {open:()=>{active=true;if(!writing)return load(true);},close:()=>{active=false;view='bank';editingRow=null;if(dialog.open)dialog.close();}};
}
