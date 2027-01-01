import { state, $, setCategories, loadAll, renderAll, renderBacklog, renderTabs, flash, esc, activeModal, openModal, closeModal, resetContext, runSaveAction, saveEntry, saveBacklogEntry } from '../shared/core.js';
import { isPaid, isReserve, reserveLeft } from '../shared/domain.mjs';
import { cloudErrorMessage } from '../storage/supabase.mjs';
import { expenseCategoryIcon } from '../app.js?v=23';

// Owns Auth, selected household and generation-scoped Realtime lifetime.
export function installFamily({ client: sb, storage, cashbackStore }) {
  let epoch = 0, user = null, selected = null, families = [], channel = null;
  const newCategoryColors = ['#1b3644', '#93542c', '#4c6a43', '#73602d', '#a23f4c', '#315265'];
  const requests = new Map();
  const pendingKey = 'budget-invite';
  const fragment = new URLSearchParams(location.hash.slice(1));
  if (fragment.has('invite')) {
    sessionStorage.setItem(pendingKey, fragment.get('invite'));
    history.replaceState(null, '', location.pathname + location.search);
  }
  const panel = document.createElement('section');
  panel.id = 'family-onboarding'; panel.className = 'login-overlay hidden';
  panel.innerHTML = `<div class="login-box"><h2 id="family-title" tabindex="-1">Семейный бюджет</h2><div id="family-choices"></div>
    <p id="family-switch-status" role="status" hidden></p>
    <button id="family-retry" type="button" class="hidden">Повторить сохранение</button>
    <button id="family-discard" type="button" class="hidden">Сменить без сохранения</button>
    <form id="family-create"><p>Можно вести бюджет одному и пригласить близких позже.</p><label>Название бюджета<input id="family-name" required maxlength="120" placeholder="Мой бюджет"></label><button class="btn-primary">Создать семейный бюджет</button></form>
    <form id="family-join"><label>Приглашение<input id="family-token" required autocomplete="off" placeholder="Ссылка или код приглашения"></label><button class="btn-primary">Присоединиться по приглашению</button></form>
    <p id="family-error" role="alert"></p><button id="family-cancel" class="hidden" type="button">Отмена</button>
    <button id="family-logout" type="button">Выйти</button></div>`;
  document.body.append(panel);
  const account = document.createElement('div'); account.id = 'family-account';
  document.querySelector('.lilac-account').prepend(account);
  let chooser = null, selecting = false;
  const saveStatus = () => $('save-status').dataset.state;
  let dirty = false, reading = false, timer, editVersion = 0, saveVersion = 0, changes = 0;
  const blocked = () => selecting || document.hidden || activeModal() || document.querySelector('dialog[open]') || ['saving','error'].includes(saveStatus())
    || document.activeElement?.matches('input,select,textarea');
  function schedule() {
    if (!dirty || reading || blocked()) return;
    clearTimeout(timer);
    timer = setTimeout(sync, 80);
  }
  function invalidate() {
    if (!selected) return;
    changes++;
    dirty = true;
    schedule();
  }
  async function sync() {
    if (!dirty || reading || blocked()) return;
    const stamp = epoch, version = editVersion, saves = saveVersion;
    dirty = false;
    reading = true;
    try {
      const loaded = await loadAll(() => stamp === epoch && version === editVersion && saves === saveVersion && !blocked());
      if (stamp === epoch && loaded === false) dirty = true;
    } catch (error) {
      if (stamp === epoch) flash(message(error), true);
    } finally {
      if (stamp === epoch) { reading = false; schedule(); }
    }
  }
  document.addEventListener('focusin', event => {
    if (event.target.matches('input,select,textarea')) editVersion++;
  });
  document.addEventListener('input', () => editVersion++);
  document.addEventListener('focusout', () => queueMicrotask(schedule));
  document.addEventListener('close', schedule, true);
  new MutationObserver(() => {
    if (chooser) renderChooserStatus();
    if (saveStatus() === 'saving') saveVersion++;
    schedule();
  }).observe($('save-status'), {attributes:true, attributeFilter:['data-state']});
  function clear() {
    clearTimeout(timer);
    reading = dirty = false;
    epoch++; selected = null; selecting = false;
    if (chooser) dismissChooser();
    if (channel) { sb.removeChannel(channel); channel = null; }
    storage.setContext(null); cashbackStore?.setContext(null); resetContext(); setCategories([]);
    if (activeModal()) closeModal(activeModal());
    $('app').classList.add('hidden'); panel.classList.add('hidden'); account.replaceChildren();
    $('family-draft')?.remove();
    $('login-pass').value = '';
  }
  async function rpc(name, args) {
    const stamp = epoch;
    const { data, error } = await sb.rpc(name, args);
    if (stamp !== epoch) throw new Error('Контекст изменился');
    if (error) throw error;
    return data;
  }
  async function request(name, args) {
    const key = 'budget-action:' + JSON.stringify([user?.id, name, args]);
    let id = requests.get(key) || sessionStorage.getItem(key) || crypto.randomUUID();
    requests.set(key, id); sessionStorage.setItem(key, id);
    try {
      const result = await rpc(name, { ...args, request_id: id });
      requests.delete(key); sessionStorage.removeItem(key); return result;
    } catch (error) {
      if (error.code && !String(error.code).startsWith('PGRST')) { requests.delete(key); sessionStorage.removeItem(key); }
      throw error;
    }
  }
  function message(error) {
    return cloudErrorMessage(error);
  }
  function submit(form, action) {
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (selecting || (chooser && switchBlocked())) return;
      const stamp = epoch, button = form.querySelector('button');
      if (button.disabled) return;
      button.disabled = true; $('family-error').textContent = '';
      const current = chooser;
      if (current) { current.submitting = true; current.submitFailed = false; }
      runSaveAction(async () => {
        try { await action(); }
        catch (error) {
          if (current) current.submitFailed = true;
          if (stamp === epoch) $('family-error').textContent = message(error);
          return false;
        }
        finally {
          button.disabled = false;
          if (current) current.submitting = false;
        }
      });
    });
  }
  function renderChoices() {
    $('family-choices').replaceChildren();
    for (const family of families) {
      const button = document.createElement('button'); button.textContent = family.name;
      button.onclick = () => {
        if (selecting || (chooser && switchBlocked())) return;
        if (chooser && selected?.id === family.id) { dismissChooser(); return; }
        const task = select(family.id), stamp = epoch;
        task.catch(error => { if (stamp === epoch) $('family-error').textContent = message(error); });
      };
      $('family-choices').append(button);
    }
  }
  function onboarding() {
    $('app').classList.add('hidden'); panel.classList.remove('hidden');
    $('family-token').value = sessionStorage.getItem(pendingKey) || '';
    renderChoices(); renderChooserStatus();
  }
  const failedSourceSave = () => chooser && saveStatus() === 'error' && !chooser.discard && !chooser.submitFailed;
  const switchBlocked = () => saveStatus() === 'saving' || failedSourceSave();
  function retryableRow(draft) {
    const row = draft[0]?.row;
    return row && draft.every(item => item.row === row) ? row : null;
  }
  function renderChooserStatus() {
    const saving = !!chooser && saveStatus() === 'saving';
    const failed = !!failedSourceSave();
    const blocked = saving || failed;
    const retryRow = failed && retryableRow(captureDraft());
    const wait = $('family-switch-status');
    const text = saving ? 'Дождитесь сохранения, чтобы сменить семейный бюджет.'
      : failed ? 'Не удалось сохранить. Черновик остался в текущем бюджете.'
      : selecting ? 'Открываем семейный бюджет…'
      : chooser?.loading ? 'Загружаем семейные бюджеты…' : '';
    wait.hidden = !text;
    if (wait.textContent !== text) wait.textContent = text;
    for (const id of ['family-choices', 'family-create', 'family-join']) $(id).classList.toggle('hidden', selecting || blocked || !!chooser?.loading);
    $('family-retry').classList.toggle('hidden', !failed);
    $('family-retry').textContent = retryRow ? 'Повторить сохранение' : 'Вернуться к правке';
    $('family-discard').classList.toggle('hidden', !failed);
    $('family-cancel').classList.toggle('hidden', !chooser);
    $('family-cancel').disabled = !!chooser?.submitting;
  }
  async function openChooser(opener, fromHistory = false) {
    if (chooser || !selected) return;
    const stamp = epoch;
    const current = chooser = { opener, loading: true, discard: false };
    if (!fromHistory) history.pushState({ ...history.state, budgetFamilyChooser: selected.id }, '');
    panel.classList.add('modal-overlay');
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-labelledby', 'family-title');
    $('family-title').textContent = 'Выбрать семейный бюджет';
    $('family-token').value = sessionStorage.getItem(pendingKey) || '';
    $('family-error').textContent = '';
    $('app').inert = true;
    renderChooserStatus(); openModal(panel);
    try {
      const available = await rpc('budget_list_households', {});
      if (chooser === current && stamp === epoch) families = available;
    }
    catch (error) { if (chooser === current && stamp === epoch) $('family-error').textContent = message(error); }
    finally {
      if (chooser === current && stamp === epoch) {
        current.loading = false;
        renderChoices(); renderChooserStatus();
      }
    }
  }
  function dismissChooser(fromHistory = false) {
    if (!chooser) return;
    const { opener } = chooser;
    chooser = null;
    $('app').inert = false;
    closeModal(panel); panel.classList.remove('modal-overlay');
    for (const attribute of ['role', 'aria-modal', 'aria-labelledby']) panel.removeAttribute(attribute);
    $('family-title').textContent = 'Семейный бюджет';
    renderChooserStatus();
    if (opener) $(opener)?.focus();
    if (!fromHistory && history.state?.budgetFamilyChooser) history.back();
  }
  $('family-cancel').onclick = () => { if (!chooser?.submitting) dismissChooser(); };
  $('family-discard').onclick = () => {
    chooser.discard = true; renderChooserStatus();
    $('family-choices').querySelector('button')?.focus();
  };
  $('family-retry').onclick = () => {
    const selector = retryableRow(captureDraft());
    dismissChooser();
    if (!selector) return;
    runSaveAction(async () => {
      const stamp = epoch;
      try {
        if (!await refresh() || stamp !== epoch) return false;
        const row = document.querySelector(selector);
        if (!row) return false;
        if (row.dataset.eid) return await saveEntry(Number(row.dataset.eid));
        return await saveBacklogEntry(Number(row.dataset.bid));
      } catch (error) {
        if (stamp === epoch) flash(message(error), true);
        return false;
      }
    });
  };
  window.addEventListener('popstate', event => {
    if (chooser && !event.state?.budgetFamilyChooser) {
      if (chooser.submitting) history.pushState({ ...history.state, budgetFamilyChooser: selected.id }, '');
      else dismissChooser(true);
    }
    else if (!chooser && selected && event.state?.budgetFamilyChooser === selected.id) openChooser('active-household', true);
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !chooser || activeModal() !== panel) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (!chooser.submitting) dismissChooser();
  }, true);
  // Only edited controls survive an explicit refresh. Untouched controls show
  // the new server values, so retry cannot silently overwrite another member.
  function captureDraft() {
    const values = [];
    function add(selector, expected, title, checkbox = false, row = null) {
      const el = document.querySelector(selector); if (!el) return;
      const value = checkbox ? el.checked : el.value;
      if (String(value || '') !== String(expected || '')) values.push({ selector, value, title, checkbox, row });
    }
    for (const [kind, rows] of [['eid', state.entries], ['bid', state.backlog]]) for (const row of rows) {
      const selector = `.row[data-${kind}="${row.id}"]`;
      for (const field of ['name', 'planned', 'actual']) {
        const expected = field === 'planned' && isReserve(row) ? reserveLeft(row) : row[field];
        add(`${selector} [data-f="${field}"]`, expected, { name: 'Название', planned: 'План', actual: 'Факт' }[field], false, selector);
      }
      add(`${selector} .cloud-category`, row.category, 'Категория');
      if (kind === 'eid') add(`${selector} input[type="checkbox"]`, isPaid(row), 'Оплачено', true);
    }
    add('#income-inp', state.income, 'Доход'); add('#saved-inp', state.saved, 'Отложено');
    add('#family-edit-name', selected.name, 'Название семьи');
    selected.settings.categories.forEach(cat => {
      const id = CSS.escape(cat.id);
      add(`[data-family-cat="${id}"]`, cat.name, 'Категория');
    });
    return values;
  }
  function restoreDraft(values) {
    const missing = [];
    for (const item of values) {
      const el = document.querySelector(item.selector);
      if (!el) { missing.push(item); continue; }
      if (item.checkbox) el.checked = item.value;
      else {
        el.value = item.value;
        const label = el.nextElementSibling;
        if (label?.classList.contains('expense-name-display')) label.textContent = item.value;
      }
    }
    if (!missing.length) return;
    let draft = $('family-draft');
    if (!draft) { draft = document.createElement('details'); draft.id = 'family-draft'; $('app').prepend(draft); }
    draft.open = true;
    draft.innerHTML = `<summary>Черновик удалённой записи. Скопируйте нужные значения.</summary>${missing.map(item => `<label>${esc(item.title)}<input readonly value="${esc(item.value)}"></label>`).join('')}`;
  }
  async function list() {
    families = await rpc('budget_list_households', {});
    if (families.length === 1 && !sessionStorage.getItem(pendingKey)) await select(families[0].id);
    else onboarding();
  }
  async function select(id) {
    const currentUser = user;
    clear(); user = currentUser;
    selecting = true;
    panel.classList.remove('hidden');
    $('family-error').textContent = '';
    renderChooserStatus();
    const stamp = epoch;
    try {
      selected = await rpc('budget_household_details', { household_id: id });
      selected.role = families.find(f => f.id === id)?.role || selected.members.find(m => m.user_id === user.id)?.role;
      storage.setContext({ householdId: id, userId: user.id });
      setCategories(selected.settings.categories);
      await loadAll();
    } catch (error) {
      if (stamp === epoch) { selecting = false; onboarding(); $('family-error').textContent = message(error); }
      return;
    }
    if (stamp !== epoch) return;
    selecting = false;
    cashbackStore?.setContext(id,selected.settings.categories);
    renderAccount(); panel.classList.add('hidden'); $('app').classList.remove('hidden');
    const receive = () => { if (stamp === epoch) invalidate(); };
    channel = sb.channel('family-' + id)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'months', filter: `household_id=eq.${id}` }, receive)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'entries', filter: `household_id=eq.${id}` }, receive)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'backlog', filter: `household_id=eq.${id}` }, receive)
      .subscribe(status => {
        if (status === 'SUBSCRIBED') receive();
        if (stamp === epoch && ['CHANNEL_ERROR','TIMED_OUT'].includes(status)) flash('Живая синхронизация отключилась. Обновите данные вручную.', true);
      });
  }
  function editCategories(form) {
    const rows = new Map();
    const list = form.querySelector('#family-categories');
    const add = form.querySelector('#family-add-category');
    const note = form.querySelector('#family-category-note');
    function updateControls() {
      for (const button of list.querySelectorAll('[data-remove-category]')) button.disabled = rows.size < 2;
      add.disabled = rows.size >= 100;
      for (const { input, preview } of rows.values()) preview.innerHTML = expenseCategoryIcon({ name: input.value });
      const categories = [...rows.values()].map(row => row.category);
      const target = categories.find(cat => cat.default) || categories.at(-1);
      const removed = selected.settings.categories.some(cat => !rows.has(cat.id));
      note.textContent = removed ? `После сохранения записи удалённых категорий перейдут в «${rows.get(target.id).input.value.trim()}».` : '';
    }
    function append(category) {
      const row = document.createElement('div');
      row.className = 'family-category-row';
      row.innerHTML = `<span class="family-category-preview" aria-hidden="true"></span>
        <input aria-label="Название категории" placeholder="Название категории" required maxlength="100">
        <button type="button" data-remove-category aria-label="Удалить категорию"><span aria-hidden="true">×</span></button>`;
      const preview = row.firstElementChild;
      const input = row.querySelector('input[required]');
      input.dataset.familyCat = category.id;
      input.value = category.name;
      input.oninput = () => { input.setCustomValidity(''); updateControls(); };
      row.querySelector('button').onclick = () => {
        rows.delete(category.id);
        row.remove();
        updateControls();
      };
      rows.set(category.id, { category, input, preview, row });
      list.append(row);
      return input;
    }
    selected.settings.categories.forEach(append);
    add.onclick = () => {
      if (rows.size >= 100) return;
      const color = newCategoryColors.find(value => ![...rows.values()].some(row => row.category.color.toLowerCase() === value))
        || newCategoryColors[rows.size % newCategoryColors.length];
      append({ id: crypto.randomUUID(), name: '', color }).focus();
      updateControls();
    };
    updateControls();
    return { rows, append, updateControls };
  }
  let categoryEditor;
  function renderAccount() {
    categoryEditor = null;
    account.innerHTML = `<section class="family-card family-identity">
      <span class="family-mark" aria-hidden="true">Б.</span><div class="family-card-heading"><h2>${esc(selected.name)}</h2><p>${selected.role === 'owner' ? 'Владелец' : 'Участник'}</p></div>
      <button id="family-switch" class="family-action" type="button">Выбрать семейный бюджет<span aria-hidden="true">›</span></button>
      </section><div id="family-owner"></div><p id="account-error" role="alert"></p>`;
    $('family-switch').onclick = event => openChooser(event.currentTarget.id);
    const householdButton = $('active-household');
    if (householdButton) {
      householdButton.textContent = selected.name;
      householdButton.setAttribute('aria-label', `Сменить семейный бюджет. Сейчас: ${selected.name}`);
      householdButton.classList.remove('hidden');
      householdButton.onclick = $('family-switch').onclick;
    }
    if (selected.role !== 'owner') return;
    $('family-owner').innerHTML = `<form id="family-settings" class="family-card"><label>Название семьи<input id="family-edit-name" required maxlength="120" value="${esc(selected.name)}"></label>
      <fieldset><legend>Категории</legend><div id="family-categories"></div>
      <button id="family-add-category" class="family-action" type="button"><span aria-hidden="true">+</span>Добавить категорию</button>
      <p id="family-category-note" aria-live="polite"></p></fieldset>
      <button class="btn-primary" type="submit">Сохранить настройки семьи</button></form>
      <button id="family-invite" class="lilac-account-action" type="button">Создать приглашение<span aria-hidden="true">›</span></button>
      <label id="invite-result" class="hidden">Одноразовая ссылка, действует сутки. Скопируйте и передайте лично.<input id="invite-link" readonly aria-label="Ссылка приглашения"></label>`;
    const form = $('family-settings');
    const editor = categoryEditor = editCategories(form);
    form.onsubmit = event => {
      event.preventDefault();
      const stamp = epoch, family = selected, button = form.querySelector('[type="submit"]');
      if (button.disabled) return;
      const rows = [...editor.rows.values()];
      const blank = rows.find(({ input }) => !input.value.trim());
      if (blank) {
        blank.input.setCustomValidity('Введите название категории.');
        blank.input.reportValidity();
        return;
      }
      const categories = rows.map(({ category, input }) => ({ ...category, name: input.value.trim() }));
      const removed = family.settings.categories.some(cat => !editor.rows.has(cat.id));
      const name = $('family-edit-name').value.trim();
      const controls = [...form.elements].filter(control => !control.disabled);
      controls.forEach(control => { control.disabled = true; });
      $('account-error').textContent = '';
      runSaveAction(async () => {
        try {
          const updated = await storage.updateSettings(family.revision, { name, settings: { ...family.settings, categories } });
          if (stamp !== epoch) return false;
          selected = { ...updated, role: family.role };
          setCategories(updated.settings.categories);
          cashbackStore?.setContext(selected.id,updated.settings.categories);
          renderAccount();
          if (removed) await loadAll();
          else { renderTabs(); renderAll(); renderBacklog(); }
        } catch (error) { if (stamp === epoch) $('account-error').textContent = message(error); return false; }
        finally { controls.forEach(control => { control.disabled = false; }); }
      });
    };
    $('family-invite').onclick = () => runSaveAction(async () => {
      const button = $('family-invite'); if (button.disabled) return; button.disabled = true;
      const stamp = epoch;
      try {
        const invite = await request('budget_create_invite', { household_id: selected.id, ttl_seconds: 86400 });
        $('invite-link').value = location.origin + location.pathname + '#invite=' + invite.token;
        $('invite-result').classList.remove('hidden'); $('invite-link').select();
      } catch (error) { if (stamp === epoch && $('account-error')) $('account-error').textContent = message(error); return false; }
      finally { button.disabled = false; }
    });
  }
  submit($('family-create'), async () => {
    const family = await request('budget_create_household', { name: $('family-name').value.trim() });
    families = await rpc('budget_list_households', {}); await select(family.id);
  });
  submit($('family-join'), async () => {
    const input = $('family-token').value.trim();
    const token = input.includes('#') ? new URLSearchParams(input.split('#')[1]).get('invite') : input;
    if (!/^[a-f0-9]{64}$/i.test(token || '')) throw new Error('Введите ссылку или код приглашения');
    sessionStorage.setItem(pendingKey, token);
    const result = await rpc('budget_join_household', { token });
    sessionStorage.removeItem(pendingKey); families = await rpc('budget_list_households', {}); await select(result.household_id);
  });
  async function showSession(session) {
    if (session?.user?.id === user?.id && user) return;
    clear(); user = session?.user || null; requests.clear();
    $('login-overlay').classList.toggle('hidden', !!user);
    if (!user) { $('login-email').focus(); return; }
    const stamp = epoch;
    try { await list(); }
    catch (error) { if (stamp === epoch) { onboarding(); $('family-error').textContent = message(error); } }
  }
  async function login(event, signup = false) {
    event.preventDefault(); const button = $('login-btn'); if (button.disabled) return;
    if (!$('login-email').form.reportValidity()) return;
    button.disabled = true; $('login-err').textContent = '';
    const stamp = epoch;
    try {
      const credentials = { email: $('login-email').value.trim(), password: $('login-pass').value };
      const { data, error } = await (signup ? sb.auth.signUp(credentials) : sb.auth.signInWithPassword(credentials));
      if (stamp !== epoch) return;
      if (error) throw error;
      if (signup && !data.session) { $('login-err').textContent = 'Подтвердите почту по ссылке в письме, затем войдите.'; return; }
      $('login-pass').value = ''; await showSession(data.session);
    } catch (error) {
      $('login-err').textContent = error.message === 'Invalid login credentials' ? 'Неверная почта или пароль' : error.message === 'Email not confirmed' ? 'Подтвердите почту по ссылке в письме.' : message(error);
    } finally { button.disabled = false; }
  }
  async function logout() {
    clear(); user = null; requests.clear(); $('login-overlay').classList.remove('hidden');
    const { error } = await sb.auth.signOut(); if (error) $('login-err').textContent = message(error);
  }
  $('family-logout').onclick = logout;
  let authEvents = 0;
  sb.auth.onAuthStateChange?.((_event, session) => { authEvents++; queueMicrotask(() => showSession(session)); });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) invalidate();
  });
  async function refresh() {
    if (!selected) return;
    const stamp = epoch, version = editVersion, draft = captureDraft();
    const added = categoryEditor ? [...categoryEditor.rows.values()]
      .filter(({ category }) => !selected.settings.categories.some(cat => cat.id === category.id))
      .map(({ category, input }) => ({ ...category, name: input.value })) : [];
    const removed = categoryEditor ? selected.settings.categories.filter(cat => !categoryEditor.rows.has(cat.id)) : [];
    const details = await rpc('budget_household_details', { household_id: selected.id });
    if (stamp !== epoch || version !== editVersion) return false;
    const observed = changes;
    const loaded = await loadAll(() => {
      if (stamp !== epoch || version !== editVersion) return false;
      selected = { ...details, role: selected.role };
      setCategories(details.settings.categories);
      cashbackStore?.setContext(selected.id,details.settings.categories);
      return true;
    });
    if (loaded === false || stamp !== epoch) return false;
    if (observed === changes) dirty = false;
    renderAccount();
    if (categoryEditor) {
      for (const cat of added) if (categoryEditor.rows.size < 100 && !categoryEditor.rows.has(cat.id)) categoryEditor.append(cat);
      for (const cat of removed) if (categoryEditor.rows.size > 1) {
        categoryEditor.rows.get(cat.id)?.row.remove();
        categoryEditor.rows.delete(cat.id);
      }
    }
    restoreDraft(draft);
    categoryEditor?.updateControls();
    return true;
  }
  return { login, logout, refresh, start: async () => {
    const event = authEvents;
    const { data, error } = await sb.auth.getSession();
    if (event !== authEvents) return;
    if (error) { await showSession(null); $('login-err').textContent = message(error); }
    else await showSession(data.session);
  } };
}
