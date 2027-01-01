const { test, expect } = require('./fixtures.cjs');
const { postgrestFixture } = require('../supabase-fixture.cjs');
const { cloudSdkFixture } = require('./cloud-fixture.cjs');
const { initialPeriod, businessDate } = require('../../shared/domain.mjs');
const A = '00000000-0000-0000-0000-000000000010', B = '00000000-0000-0000-0000-000000000020';
const user = { id: '00000000-0000-0000-0000-000000000001' }, token = 'a'.repeat(64);
const household = (id = A, name = 'Семья Альфа', role = 'owner') => ({
  id, name, role, revision: 1, settings: { categories: [{ id: 'general', name: 'Общие', color: '#64748b', default: true }] },
  members: [{ household_id: id, user_id: user.id, role }],
});
async function openCloud(page, config = {}, suffix = '') {
  await page.route('**/vendor/supabase-js/*/supabase.js', route => route.fulfill({
    contentType: 'text/javascript',
    body: `window.supabase={createClient(){return (${cloudSdkFixture.toString()})(${postgrestFixture.toString()},${JSON.stringify(config)})}};`,
  }));
  await page.goto('/' + suffix);
}
async function login(page) {
  await page.locator('#login-email').fill('tester@example.invalid');
  await page.locator('#login-pass').fill('fixture-password');
  await page.locator('#login-btn').click();
}
async function account(page) {
  const profile = page.locator('.lilac-profile');
  if (await profile.getAttribute('aria-label') !== 'Аккаунт') await profile.click();
  await profile.click();
}

test('mobile login loads with the real Supabase SDK and without external requests', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.locator('#login-overlay')).toBeVisible();
  await expect(page.locator('#login-btn')).toBeEnabled();
});

test('root Auth errors, email confirmation, family creation and mandatory payment RPC', async ({ page }) => {
  await openCloud(page);
  await expect(page.locator('#login-overlay')).toBeVisible();
  await page.screenshot({ path: 'test-results/cloud-login.png', fullPage: true });
  await page.evaluate(() => { cloudTest.confirmEmail = true; });
  await page.locator('#login-email').fill('tester@example.invalid');
  await page.locator('#login-pass').fill('fixture-password');
  await page.getByRole('button', { name: 'Создать аккаунт', exact: true }).click();
  await expect(page.locator('#login-err')).toContainText('Подтвердите почту');
  await page.evaluate(() => { cloudTest.loginError = { message: 'Invalid login credentials' }; });
  await page.locator('#login-btn').click();
  await expect(page.getByRole('alert')).toHaveText('Неверная почта или пароль');
  await expect(page.getByRole('alert')).toHaveCSS('color', 'rgb(156, 48, 74)');
  await page.evaluate(() => { cloudTest.loginError = null; });
  await page.locator('#login-btn').click();
  await expect(page.locator('#family-onboarding')).toBeVisible();
  await page.screenshot({ path: 'test-results/cloud-onboarding.png', fullPage: true });
  expect(await page.evaluate(() => cloudTest.fixture.calls.filter(c => c.table))).toEqual([]);
  const family = household();
  await page.evaluate(family => {
    cloudTest.households = [family]; cloudTest.details[family.id] = family;
    cloudTest.replies.push({ name: 'budget_create_household', data: family });
  }, family);
  await page.locator('#family-name').fill(family.name);
  await page.getByRole('button', { name: 'Создать семейный бюджет', exact: true }).click();
  await expect(page.locator('#app')).toBeVisible();
  await expect(page.locator('#empty-state')).toBeVisible();
  const period = await page.evaluate(() => ({ year: state.year, month: state.month, half: state.half }));
  const month = { id: 1, household_id: A, revision: 1, income: 0, saved: 0, ...period };
  await page.evaluate(month => cloudTest.replies.push({ name: 'budget_mutate', operation: 'create_month', data: { row: month, month }, tables: { months: [month] } }), month);
  await page.getByRole('button', { name: 'Создать бюджет', exact: true }).click();
  await page.locator('.lilac-bottom-nav').getByRole('button', { name: 'Траты', exact: true }).click();
  const entry = { id: 2, household_id: A, month_id: 1, revision: 1, type: 'mandatory', category: 'general', name: '', planned: 0, actual: 0, is_reserve: false };
  await page.evaluate(({ entry, month }) => cloudTest.replies.push({ name: 'budget_mutate', operation: 'create_entry', data: { row: entry, month: { ...month, revision: 2 } }, tables: { entries: [entry] } }), { entry, month });
  await page.getByRole('button',{name:'Обязательные платежи',exact:true}).click();
  await page.getByRole('button', { name: '+ Добавить платёж', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: 'Оплачено: Без названия', exact: true })).toBeEnabled();
  await expect(page.getByRole('checkbox', { name: /Резерв/ })).toHaveCount(0);
  await expect(page.locator('#save-status')).toHaveAttribute('data-state', 'saved');
  expect(await page.evaluate(() => cloudTest.fixture.calls.filter(c => c.rpc === 'budget_mutate').map(c => c.args.payload))).toEqual([
    period, { month_id: 1, expected_revision: 1, is_reserve: false, type: 'mandatory', category: 'general', name: '', planned: 0, actual: 0 },
  ]);
  await account(page);
  await expect(page.locator('#family-account')).toContainText(family.name);
  await expect(page.locator('#family-account')).toContainText('Владелец');
  await page.screenshot({ path: 'test-results/cloud-account-desktop.png', fullPage: true });
});

test('invite survives login/reload; member joins without owner controls or external navigation', async ({ page }) => {
  await openCloud(page, {}, '#invite=' + token);
  await expect(page.locator('#login-overlay')).toBeVisible();
  expect(new URL(page.url()).hash).toBe('');
  await page.reload(); await login(page);
  await expect(page.locator('#family-token')).toHaveValue(token);
  const family = household(A, 'Семья Бета', 'member');
  await page.evaluate(family => {
    cloudTest.households = [family]; cloudTest.details[family.id] = family;
    cloudTest.replies.push({ name: 'budget_join_household', error: { code: 'P0001', message: 'invalid_invite' } });
  }, family);
  await page.getByRole('button', { name: 'Присоединиться по приглашению', exact: true }).click();
  await expect(page.locator('#family-error')).toContainText('Приглашение недействительно');
  await expect(page.locator('#family-token')).toHaveValue(token);
  await page.evaluate(id => cloudTest.replies.push({ name: 'budget_join_household', data: { household_id: id } }), A);
  await page.getByRole('button', { name: 'Присоединиться по приглашению', exact: true }).click();
  await expect(page.locator('#app')).toBeVisible(); await account(page);
  await expect(page.locator('#empty-state')).toBeHidden();
  await expect(page.locator('#expense-fab')).toBeHidden();
  await expect(page.locator('#family-account')).toContainText('Участник');
  await expect(page.locator('#family-invite')).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem('budget-invite'))).toBeNull();
  expect(await page.evaluate(() => cloudTest.fixture.calls.filter(c => c.rpc === 'budget_join_household').map(c => c.args))).toEqual([{ token }, { token }]);
});

test('owner invite retry, household/category settings and mobile account use scoped RPCs', async ({ page }) => {
  const family = household();
  await page.setViewportSize({ width: 390, height: 844 });
  await openCloud(page, { session: { user }, households: [family], details: { [A]: family } });
  await expect(page.locator('#app')).toBeVisible(); await account(page);
  await page.evaluate(() => cloudTest.replies.push({ name: 'budget_create_invite', error: { message: 'Network timeout' } }));
  await page.locator('#family-invite').click();
  await expect(page.locator('#account-error')).not.toBeEmpty();
  await page.evaluate(token => cloudTest.replies.push({ name: 'budget_create_invite', data: { token, expires_at: '2026-11-24T12:00:00Z' } }), token);
  await page.locator('#family-invite').click();
  await expect(page.locator('#invite-link')).toHaveValue(new URL('/', page.url()).href + '#invite=' + token);
  const invites = await page.evaluate(() => cloudTest.fixture.calls.filter(c => c.rpc === 'budget_create_invite').map(c => c.args));
  expect(invites[0]).toEqual(invites[1]); expect(invites[0].household_id).toBe(A);
  const updated = { ...family, name: 'Наш дом', revision: 2, settings: { categories: [{ ...family.settings.categories[0], name: 'Дом' }] } };
  await page.evaluate(updated => {
    cloudTest.details[updated.id] = updated;
    cloudTest.replies.push({ name: 'budget_mutate', operation: 'update_settings', data: { row: updated, month: null } });
  }, updated);
  await page.locator('#family-edit-name').fill('Наш дом'); await page.locator('[data-family-cat="general"]').fill('Дом');
  await page.getByRole('button', { name: 'Сохранить настройки семьи', exact: true }).click();
  await expect(page.locator('#family-account h2')).toHaveText('Наш дом');
  const mutation = await page.evaluate(() => cloudTest.fixture.calls.find(c => c.rpc === 'budget_mutate').args);
  expect(mutation.payload).toEqual({ expected_revision: 1, name: 'Наш дом', settings: updated.settings });
  await expect(page.getByRole('button', { name: 'Удалить категорию' })).toBeDisabled();
  await page.getByRole('button', { name: 'Добавить категорию' }).click();
  const addedInput = page.getByRole('textbox', { name: 'Название категории' }).last();
  await addedInput.fill('Настя');
  const addedId = await addedInput.getAttribute('data-family-cat');
  await expect(page.locator('#family-categories input[type="color"]')).toHaveCount(0);
  await expect(page.locator('.family-category-preview img').last()).toHaveAttribute('src', /nastya\.png$/);
  const withCategory = { ...updated, revision: 3, settings: { categories: [
    ...updated.settings.categories, { id: addedId, name: 'Настя', color: '#1b3644' },
  ] } };
  await page.evaluate(updated => {
    cloudTest.replies.push({ name: 'budget_mutate', operation: 'update_settings', data: { row: updated, month: null } });
  }, withCategory);
  await page.getByRole('button', { name: 'Сохранить настройки семьи', exact: true }).click();
  await expect(page.locator('#save-status')).toHaveAttribute('data-state', 'saved');
  await expect(page.locator(`[data-family-cat="${addedId}"]`)).toHaveValue('Настя');
  await expect(page.locator('.family-category-preview img').last()).toHaveAttribute('src', /nastya\.png$/);
  const categoryRow = page.locator('.family-category-row').last();
  await expect(categoryRow).toHaveCSS('display', 'grid');
  await expect(page.locator('#family-settings fieldset')).toHaveCSS('border-top-width', '0px');
  const inputBox = await categoryRow.getByRole('textbox', { name: 'Название категории' }).boundingBox();
  const removeBox = await categoryRow.getByRole('button').boundingBox();
  expect(removeBox.x).toBeGreaterThanOrEqual(inputBox.x + inputBox.width);
  expect(removeBox.y).toBeLessThan(inputBox.y + inputBox.height);
  expect(removeBox.width).toBeGreaterThanOrEqual(44);
  await page.screenshot({ path: 'test-results/cloud-account-mobile.png', fullPage: true });
  await page.getByRole('button', { name: 'Удалить категорию' }).last().click();
  await expect(page.locator('#family-category-note')).toContainText('«Дом»');
  await page.evaluate(updated => {
    cloudTest.replies.push({ name: 'budget_mutate', operation: 'update_settings', data: { row: updated, month: null } });
  }, { ...updated, revision: 4 });
  await page.getByRole('button', { name: 'Сохранить настройки семьи', exact: true }).click();
  await expect(page.locator('#save-status')).toHaveAttribute('data-state', 'saved');
  const writes = await page.evaluate(() => cloudTest.fixture.calls.filter(c => c.rpc === 'budget_mutate').map(c => c.args.payload));
  expect(writes.slice(1)).toEqual([
    { expected_revision: 2, name: 'Наш дом', settings: withCategory.settings },
    { expected_revision: 3, name: 'Наш дом', settings: updated.settings },
  ]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('family/account changes clear state and ignore late reads, writes and old Realtime callbacks', async ({ page }) => {
  const first = household(), second = household(B, 'Семья Гамма', 'member'); second.settings.categories[0].name = 'Поездки';
  await openCloud(page, { session: { user }, households: [first, second], details: { [A]: first, [B]: second } });
  await expect(page.locator('#family-onboarding')).toBeVisible();
  await page.getByRole('button', { name: first.name, exact: true }).click();
  await expect(page.locator('#app')).toBeVisible();
  await page.evaluate(() => {
    cloudTest.replies.push({ name: 'budget_mutate', operation: 'create_backlog', defer: true, data: { row: { id: 99, name: 'Секрет семьи Альфа' }, month: null } });
    window.oldWrite = api.createBacklog({ category: 'general', name: 'Секрет семьи Альфа', planned: 1 }).catch(error => error.message);
  });
  await account(page); await page.locator('#family-switch').click();
  await page.getByRole('button', { name: second.name, exact: true }).click();
  await expect(page.locator('#app')).toBeVisible();
  await expect(page.locator('#family-account h2')).toHaveText(second.name);
  expect(await page.evaluate(() => cloudTest.channels[0].removed)).toBe(true);
  const before = await page.evaluate(() => cloudTest.fixture.calls.length);
  await page.evaluate(() => { cloudTest.channels[0].handlers.forEach(h => h.callback({})); cloudTest.release(); });
  expect(await page.evaluate(() => oldWrite)).toContain('Контекст изменился');
  expect(await page.evaluate(() => state.backlog)).toEqual([]);
  expect(await page.evaluate(() => cloudTest.fixture.calls.length)).toBe(before);
  expect(await page.evaluate(() => cloudTest.channels[1].handlers.map(h => h.filter.filter))).toEqual(Array(3).fill('household_id=eq.' + B));
  await page.evaluate(() => {
    const from = cloudTest.fixture.client.from;
    cloudTest.fixture.client.from = table => {
      const q = from(table); if (table === 'months') {
        const then = q.then.bind(q);
        q.then = (resolve, reject) => new Promise(done => { cloudTest.releaseRead = () => done(then(resolve, reject)); });
      }
      return q;
    };
    window.oldRead = api.listMonths().catch(error => error.message);
  });
  await expect.poll(() => page.evaluate(() => !!cloudTest.releaseRead)).toBe(true);
  await page.evaluate(() => cloudTest.setSession(null));
  await expect(page.locator('#login-overlay')).toBeVisible();
  await page.evaluate(() => cloudTest.releaseRead());
  expect(await page.evaluate(() => oldRead)).toContain('Контекст изменился');
  expect(await page.evaluate(() => ({ entries: state.entries, backlog: state.backlog, months: state.allMonths, household: api.getContext().householdId }))).toEqual({ entries: [], backlog: [], months: [], household: null });
  await expect(page.locator('#family-account')).toBeEmpty(); await expect(page.locator('#app')).toBeHidden();
});

test('family chooser closes with Cancel, Escape and Back while keeping the open screen', async ({ page }) => {
  const first = household(), second = household(B, 'Семья Бета');
  await openCloud(page, { session: { user }, households: [first, second], details: { [A]: first, [B]: second } });
  await page.getByRole('button', { name: first.name, exact: true }).click();
  await page.locator('.lilac-bottom-nav').getByRole('button', { name: 'Траты', exact: true }).click();
  const opener = page.locator('#active-household');
  const chooser = page.getByRole('dialog', { name: 'Выбрать семейный бюджет' });
  for (const dismiss of [
    () => chooser.getByRole('button', { name: 'Отмена' }).click(),
    () => page.keyboard.press('Escape'),
    () => page.goBack(),
  ]) {
    await opener.click();
    await expect(chooser.getByRole('button', { name: second.name, exact: true })).toBeVisible();
    await dismiss();
    await expect(chooser).toBeHidden();
    await expect(opener).toBeFocused();
    await expect.poll(() => page.evaluate(() => history.state?.budgetFamilyChooser || null)).toBeNull();
    await expect(page.locator('html')).toHaveAttribute('data-lilac-page', 'planned');
    expect(await page.evaluate(() => api.getContext().householdId)).toBe(A);
  }
  await page.goBack();
  await expect(page.locator('html')).toHaveAttribute('data-lilac-page', 'home');
});

for (const outcome of ['success', 'conflict']) {
  test(`family chooser waits for a pending ${outcome === 'conflict' ? 'rejected' : 'successful'} write before leaving its source household`, async ({ page }) => {
    const first = household(), second = household(B, 'Семья Бета');
    const month = { id: 1, household_id: A, revision: 1, income: 1000, saved: 200, ...initialPeriod(businessDate(new Date()), 'cloud') };
    const expense = { id: 2, household_id: A, month_id: 1, revision: 1, type: 'planned', category: 'general', name: 'Покупка', planned: 50, actual: 10, is_reserve: false };
    const updated = { ...expense, actual: 45, revision: 2 };
    await openCloud(page, { session: { user }, households: [first, second], details: { [A]: first, [B]: second }, tables: { months: [month], entries: [expense] } });
    await page.getByRole('button', { name: first.name, exact: true }).click();
    await page.locator('.lilac-bottom-nav').getByRole('button', { name: 'Траты', exact: true }).click();
    const actual = page.locator('.row[data-eid="2"] [data-f=actual]');
    const status = page.locator('#save-status');
    const error = { code: '40001', message: 'revision_conflict' };
    const reply = { name: 'budget_mutate', operation: 'update_entry', data: { row: updated, month } };
    await page.evaluate(({ reply, error, outcome }) => cloudTest.replies.push({ ...reply, defer: true, ...(outcome === 'conflict' ? { error } : {}) }), { reply, error, outcome });
    await actual.click();
    await page.keyboard.type('45');
    await page.getByRole('button', { name: 'Сохранить сумму' }).click();
    await expect(status).toHaveAttribute('data-state', 'saving');
    await page.locator('#active-household').dblclick();
    await expect(page.locator('#family-switch-status')).toContainText('Дождитесь сохранения');
    const next = page.getByRole('button', { name: second.name, exact: true });
    await expect(next).toBeHidden();
    expect(await page.evaluate(() => api.getContext().householdId)).toBe(A);
    await page.evaluate(() => cloudTest.release());
    if (outcome === 'conflict') {
      await expect(status).toHaveAttribute('data-state', 'error');
      await expect(page.locator('#family-switch-status')).toContainText('Черновик остался');
      await expect(actual).toHaveValue('45');
      await page.evaluate(({ reply, expense }) => {
        cloudTest.fixture.tables.entries = [{ ...expense, revision: 2 }];
        cloudTest.replies.push({ ...reply, data: { ...reply.data, row: { ...reply.data.row, revision: 3 } } });
      }, { reply, expense });
      await page.getByRole('button', { name: 'Повторить сохранение' }).click();
      await expect(status).toHaveAttribute('data-state', 'saved');
      await expect(actual).toHaveValue('45');
      await page.locator('#active-household').click();
    } else await expect(status).toHaveAttribute('data-state', 'saved');
    await next.dblclick();
    await expect(page.locator('#active-household')).toHaveText(second.name);
    const relevant = await page.evaluate(() => cloudTest.fixture.calls
      .filter(c => c.rpc === 'budget_mutate' || c.rpc === 'budget_household_details'));
    expect(relevant.filter(c => c.rpc === 'budget_household_details' && c.args.household_id === B)).toHaveLength(1);
    const writes = relevant.filter(c => c.rpc === 'budget_mutate').map(c => c.args);
    expect(writes.map(write => [write.household_id, write.payload.actual, write.payload.expected_revision]))
      .toEqual(outcome === 'conflict' ? [[A, 45, 1], [A, 45, 2]] : [[A, 45, 1]]);
    await expect(status).toHaveAttribute('data-state', 'idle');
  });
}

test('conflict refresh preserves edited fields; quick and cover use one atomic RPC without compensation', async ({ page }) => {
  const family = household();
  const month = { id: 1, household_id: A, revision: 3, income: 1000, saved: 200, ...initialPeriod(businessDate(new Date()), 'cloud') };
  const expense = { id: 2, household_id: A, month_id: 1, revision: 1, type: 'planned', category: 'general', name: 'Покупка', planned: 50, actual: 80, is_reserve: false };
  await openCloud(page, { session: { user }, households: [family], details: { [A]: family }, tables: { months: [month], entries: [expense] } });
  await expect(page.locator('#app')).toBeVisible();
  await page.locator('.lilac-bottom-nav').getByRole('button', { name: 'Траты', exact: true }).click();
  const row = page.locator('.row[data-eid="2"]');
  await page.evaluate(() => cloudTest.replies.push({ name: 'budget_mutate', operation: 'update_entry', error: { code: '40001', message: 'revision_conflict' } }));
  await row.locator('[data-f=name]').fill('Мой черновик');
  await row.locator('[data-f=name]').press('Enter');
  await expect(page.locator('#save-status')).toHaveAttribute('data-state', 'error');
  await expect(row.locator('[data-f=name]')).toHaveValue('Мой черновик');
  // The other member changed both name and plan. Only our edited name survives.
  const newer = { ...expense, name: 'Чужая правка', planned: 90, actual: 120, revision: 2 };
  await page.evaluate(({ newer, month }) => { cloudTest.fixture.tables.entries = [newer]; cloudTest.fixture.tables.months = [{ ...month, revision: 4 }]; }, { newer, month });
  const beforeRealtime = await page.evaluate(() => cloudTest.fixture.calls.length);
  await page.evaluate(() => cloudTest.channels[0].handlers[1].callback({}));
  expect(await page.evaluate(() => cloudTest.fixture.calls.length)).toBe(beforeRealtime);
  await account(page); await page.locator('#refresh-btn').click();
  await page.locator('.lilac-bottom-nav').getByRole('button', { name: 'Траты', exact: true }).click();
  await expect(row.locator('[data-f=name]')).toHaveValue('Мой черновик');
  await expect(row.locator('[data-f=planned]')).toHaveValue('90');
  const saved = { ...newer, name: 'Мой черновик', revision: 3 };
  await page.evaluate(({ saved, month }) => cloudTest.replies.push({ name: 'budget_mutate', operation: 'update_entry', data: { row: saved, month: { ...month, revision: 5 } } }), { saved, month });
  await row.locator('[data-f=name]').focus(); await row.locator('[data-f=name]').press('Enter');
  await expect(page.locator('#save-status')).toHaveAttribute('data-state', 'saved');
  const edits = await page.evaluate(() => cloudTest.fixture.calls.filter(c => c.rpc === 'budget_mutate').map(c => c.args));
  expect(edits[0].request_id).not.toBe(edits[1].request_id);
  expect(edits[1].payload).toEqual({ id: 2, expected_revision: 2, name: 'Мой черновик', planned: 90, actual: 120 });
  await page.getByRole('button', { name: 'Добавить трату', exact: true }).click();
  await page.locator('#q-mode-outside').click(); await page.locator('#q-source').selectOption('saved');
  await page.locator('#q-name').fill('Лекарства');
  await page.locator('#q-sum').click();
  await page.keyboard.type('20');
  await page.getByRole('button', { name: 'Сохранить сумму' }).click();
  await page.evaluate(() => cloudTest.replies.push({ name: 'budget_mutate', operation: 'quick_expense', error: { code: 'P0001', message: 'insufficient_funds' } }));
  await page.getByRole('button', { name: 'Записать', exact: true }).click();
  await expect(page.locator('#q-error')).toContainText('не хватает денег');
  await expect(page.locator('#q-sum')).toHaveValue('20');
  const quick = { ...expense, id: 3, name: 'Лекарства', planned: 20, actual: 20 };
  await page.evaluate(({ saved, quick, month }) => cloudTest.replies.push({ name: 'budget_mutate', operation: 'quick_expense', data: { row: quick, month: { ...month, revision: 6, saved: 180 } }, tables: { months: [{ ...month, revision: 6, saved: 180 }], entries: [saved, quick] } }), { saved, quick, month });
  await page.getByRole('button', { name: 'Записать', exact: true }).click();
  await expect(page.locator('#sheet-overlay')).toBeHidden();
  await expect(row.locator('[data-f=planned]')).toHaveValue('90');
  await row.locator('.rem').click();
  const covered = { ...saved, planned: 120, revision: 4 };
  await page.evaluate(({ covered, quick, month }) => cloudTest.replies.push({ name: 'budget_mutate', operation: 'cover_overrun', data: { row: covered, month: { ...month, revision: 7, saved: 150 } }, tables: { months: [{ ...month, revision: 7, saved: 150 }], entries: [covered, quick] } }), { covered, quick, month });
  await page.getByRole('button', { name: /Из отложенных/ }).click();
  await expect(row.locator('[data-f=planned]')).toHaveValue('120');
  const mutations = await page.evaluate(() => cloudTest.fixture.calls.filter(c => c.rpc === 'budget_mutate').map(c => c.args));
  expect(mutations.map(c => c.operation)).toEqual(['update_entry', 'update_entry', 'quick_expense', 'quick_expense', 'cover_overrun']);
  expect(mutations[3].payload.expected_revision).toBe(5);
  expect(mutations[4].payload.expected_revision).toBe(6);
  expect(await page.evaluate(() => cloudTest.fixture.calls.filter(c => c.table).every(c => c.operation === 'select' && c.filters.some(([k,v]) => k === 'household_id' && v === api.getContext().householdId)))).toBe(true);
});

test('legacy reserve displays the unspent amount as a regular payment', async ({ page }) => {
  const family = household();
  const month = { id: 1, household_id: A, revision: 1, income: 1000, saved: 0, ...initialPeriod(businessDate(new Date()), 'cloud') };
  const entry = { id: 2, household_id: A, month_id: 1, revision: 1, type: 'mandatory', category: 'general', name: 'Старый платёж', planned: 100, actual: 40, is_reserve: true };
  await openCloud(page, { session: { user }, households: [family], details: { [A]: family }, tables: { months: [month], entries: [entry] } });
  await page.getByRole('button', { name: 'Траты', exact: true }).click();
  const payments=page.getByRole('button',{name:'Обязательные платежи',exact:true});
  await expect(payments).toHaveAttribute('aria-expanded','false');
  await expect(page.locator('#mandatory-content')).toBeHidden();
  await payments.click();
  const row = page.locator('[data-eid="2"]');
  const paid = row.getByRole('checkbox', { name: 'Оплачено: Старый платёж' });
  await expect(paid).not.toBeChecked();
  await expect(row.locator('[data-f=planned]')).toHaveValue('60');
  await expect(row.getByText('резерв', { exact: true })).toHaveCount(0);
  await page.evaluate(({ entry, month }) => cloudTest.replies.push({
    name: 'budget_mutate', operation: 'update_entry',
    data: { row: { ...entry, revision: 2, planned: 60, actual: 60, is_reserve: false }, month: { ...month, revision: 2 } },
  }), { entry, month });
  await paid.check();
  await expect(page.locator('#save-status')).toHaveAttribute('data-state', 'saved');
  expect(await page.evaluate(() => cloudTest.fixture.calls.find(call => call.rpc === 'budget_mutate').args.payload))
    .toEqual({ id: 2, expected_revision: 1, planned: 60, actual: 60, is_reserve: false });
});

test('cloud appearance switches locally and the purchase button stays bottom right', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const date = new Date(2026, 11, 17, 12);
  await page.clock.setFixedTime(date);
  const family = household();
  const period = initialPeriod(date, 'cloud');
  const month = { id: 1, household_id: A, revision: 1, income: 100000, saved: 10000, ...period };
  const entry = { id: 2, household_id: A, month_id: 1, revision: 1, type: 'planned', category: 'general',
    name: 'Продукты', planned: 18000, actual: 12000 };
  await openCloud(page, { session: { user }, households: [family], details: { [A]: family },
    tables: { months: [month], entries: [entry] } });
  const buy = page.locator('#expense-fab');
  const theme = page.getByLabel('Тема оформления');
  const nav = page.getByRole('navigation', { name: 'Разделы бюджета' });
  const selectPage = name => nav.getByRole('button', { name, exact: true }).click();
  async function checkPosition() {
    await expect(buy).toBeVisible();
    await expect(buy).toBeEnabled();
    await expect(buy).toHaveCSS('position', 'fixed');
    const box = await buy.boundingBox(), navBox = await nav.boundingBox(), viewport = page.viewportSize();
    expect(viewport.width - box.x - box.width).toBeLessThan(35);
    expect(navBox.y - box.y - box.height).toBeGreaterThanOrEqual(10);
    expect(navBox.y - box.y - box.height).toBeLessThan(32);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
  }
  await expect(page.locator('#lilac-analytics-free')).toBeVisible();
  await checkPosition();
  await account(page);
  await expect(theme).toHaveValue('light');
  await theme.selectOption('ember');
  await expect(page.locator('html')).toHaveAttribute('data-palette', 'ember');
  await expect(page.locator('#app')).toHaveCSS('background-color', 'rgb(25, 21, 16)');
  expect(await page.evaluate(() => cloudTest.fixture.calls.some(c => c.rpc === 'budget_mutate'))).toBe(false);
  await page.reload();
  await expect(page.locator('#lilac-analytics-free')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-palette', 'ember');
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await checkPosition();
  await buy.click();
  await expect(page.locator('#sheet-overlay')).toBeVisible();
  await expect(page.locator('#q-mode-purchase')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(page.locator('#sheet-overlay')).toBeHidden();
  await page.setViewportSize({ width: 320, height: 760 });
  for (const screen of ['Траты', 'Накопления']) {
    await selectPage(screen);
    await checkPosition();
  }
  await account(page);
  await expect(theme).toHaveValue('ember');
  await theme.selectOption('light');
  await expect(page.locator('html')).not.toHaveAttribute('data-palette', 'ember');
  await expect(page.locator('#app')).toHaveCSS('background-color', 'rgb(244, 239, 228)');
  await checkPosition();
  await page.reload();
  await expect(page.locator('html')).not.toHaveAttribute('data-palette', 'ember');
  await checkPosition();
});

test('the Evening demo shares settings but never changes the real preference', async ({ page }) => {
  await page.goto('/design/preview.html?theme=ember');
  await expect(page.locator('#lilac-analytics-free')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-palette', 'ember');
  await expect(page.locator('#expense-fab')).toHaveCSS('position', 'fixed');
  await account(page);
  await page.getByLabel('Тема оформления').selectOption('light');
  await expect(page.locator('html')).not.toHaveAttribute('data-palette', 'ember');
  expect(await page.evaluate(() => localStorage.getItem('budget-appearance'))).toBeNull();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-palette', 'ember');
});

test('root delays a Realtime burst through editing and saving, then reconciles on reconnect', async ({page}) => {
  const family = household();
  const month = { id:1, household_id:A, revision:1, income:1000, saved:0, ...initialPeriod(businessDate(new Date()),'cloud') };
  const entry = { id:2, household_id:A, month_id:1, revision:1, type:'planned', category:'general', name:'Обед', planned:100, actual:10 };
  await openCloud(page,{session:{user},households:[family],details:{[A]:family},tables:{months:[month],entries:[entry]}});
  await expect(page.locator('#app')).toBeVisible();
  await page.locator('.lilac-bottom-nav').getByRole('button',{name:'Траты',exact:true}).click();
  const row = page.locator('.row[data-eid="2"]');
  const name = row.locator('[data-f=name]');
  await name.fill('Кафе');
  const reads = () => page.evaluate(() => cloudTest.fixture.calls.filter(c=>c.table==='months').length);
  await page.evaluate(({month,entry}) => {
    const saved = {...entry,name:'Кафе',revision:2};
    const updated = {...month,revision:2};
    cloudTest.replies.push({name:'budget_mutate',defer:true,data:{row:saved,month:updated},
      tables:{months:[{...updated,revision:3}],entries:[{...saved,revision:3,actual:55}]}});
    for(let i=0;i<30;i++) cloudTest.channels[0].handlers[1].callback({});
  },{month,entry});
  await page.waitForTimeout(180);
  expect(await reads()).toBe(1);
  await name.press('Enter');
  await expect(page.locator('#save-status')).toHaveAttribute('data-state','saving');
  await page.waitForTimeout(180);
  expect(await reads()).toBe(1);
  await page.evaluate(()=>cloudTest.release());
  await expect(row.locator('[data-f=actual]')).toHaveValue('55');
  expect(await reads()).toBe(2);
  await page.evaluate(()=>{
    cloudTest.channels[0].status('SUBSCRIBED');
    document.dispatchEvent(new Event('visibilitychange'));
    for(let i=0;i<30;i++) cloudTest.channels[0].handlers[0].callback({});
  });
  await expect.poll(reads).toBe(3);
  await page.waitForTimeout(180);
  expect(await reads()).toBe(3);
});

test('root uses one snapshot and discards a delayed read when editing starts', async ({page}) => {
  const family = household();
  const month = {id:1,household_id:A,revision:1,income:1000,saved:0,...initialPeriod(businessDate(new Date()),'cloud')};
  const entry = {id:2,household_id:A,month_id:1,revision:1,type:'planned',category:'general',name:'Обед',planned:100,actual:10};
  const initial = {months:[month],entries:[entry],backlog:[],links:{}};
  const rpc = 'budget_member_snapshot';
  await openCloud(page,{session:{user},households:[family],details:{[A]:family},replies:[{name:rpc,data:initial}]});
  await expect(page.locator('#app')).toBeVisible();
  await page.locator('.lilac-bottom-nav').getByRole('button',{name:'Траты',exact:true}).click();
  const row = page.locator('.row[data-eid="2"]');
  const name = row.locator('[data-f=name]');
  await page.evaluate(({rpc,initial,entry,month})=>{
    const newer = {...initial,entries:[{...entry,actual:75,revision:2}],months:[{...month,revision:2}]};
    cloudTest.replies.push({name:rpc,data:newer,defer:true},{name:rpc,data:newer});
    cloudTest.channels[0].handlers[1].callback({});
  },{rpc,initial,entry,month});
  await page.waitForFunction(()=>!!cloudTest.release);
  await name.fill('Мой ввод');
  await page.evaluate(()=>cloudTest.release());
  await page.waitForTimeout(150);
  await expect(name).toHaveValue('Мой ввод');
  await expect(row.locator('[data-f=actual]')).toHaveValue('10');
  await name.fill('Обед');
  await name.press('Enter');
  await expect(row.locator('[data-f=actual]')).toHaveValue('75');
  const calls = await page.evaluate(()=>cloudTest.fixture.calls);
  expect(calls.filter(c=>c.table)).toEqual([]);
  expect(calls.filter(c=>c.rpc===rpc)).toHaveLength(3);
});

test('closing a sprint updates current balances without changing salary or replaying the transfer',async({page})=>{
  await page.clock.setFixedTime(new Date('2026-12-27T12:00:00Z'));
  const family=household(), current={id:1,household_id:A,revision:1,year:2026,month:12,half:2,income:165000,saved:0,carry_in:null,carry_out:null,closed_revision:null};
  const previous={...current,id:2,half:1,income:2300};
  const entry={id:10,household_id:A,month_id:2,revision:1,type:'mandatory',category:'general',name:'Коммунальные',planned:800,actual:0,is_reserve:false};
  const snapshot={months:[current,previous],entries:[],backlog:[],links:{}},prior={...snapshot,entries:[entry]};
  const next={...current,revision:2,carry_in:1000},closed={...previous,revision:2,closed_revision:2,closed_at:'2026-12-27T12:00:00Z',carry_out:1000};
  const moved={...entry,id:11,month_id:1,name:'Перенос · Коммунальные'};
  const result={month:next,previous:closed,missing:1300,carried:1000};
  const rpc='budget_member_snapshot';
  await openCloud(page,{session:{user},households:[family],details:{[A]:family},
    replies:[{name:rpc,data:snapshot},{name:rpc,data:prior},{name:'budget_close_sprint',data:result},{name:rpc,data:{...snapshot,months:[next,closed],entries:[moved]}}]});
  await expect(page.locator('#app')).toBeVisible();
  const panel=page.locator('.close-sprint-preview');
  await expect(panel).toBeVisible();
  await panel.locator(':scope>summary').click();
  await panel.getByRole('button',{name:/В следующий спринт/}).click();
  await panel.locator('#close-destination').selectOption('next');
  await panel.locator('#close-actual').click();
  await page.keyboard.type('1000');await page.locator('#pad-ok').click();
  await panel.locator('#close-bulk').selectOption('move');
  await expect(panel.locator('[data-gap]')).toHaveText(/1\s300 ₽/);
  await panel.getByRole('button',{name:'Закрыть спринт'}).click();
  await expect(panel).toBeHidden();
  await expect(page.locator('#income-inp')).toHaveValue('165000');
  await expect(page.locator('.sprint-carry-label')).toContainText(/1\s000 ₽/);
  await expect(page.locator('#lilac-total-remaining')).toHaveText(/166\s000 ₽/);
  await expect(page.locator('#lilac-analytics-free')).toHaveText(/165\s200 ₽/);
  const calls=await page.evaluate(()=>cloudTest.fixture.calls);
  expect(calls.filter(c=>c.rpc==='budget_close_sprint')).toHaveLength(1);
  expect(calls.find(c=>c.rpc==='budget_close_sprint').args.p_data).toMatchObject({
    previous_id:2,previous_revision:1,next_id:1,next_revision:1,remaining:1000,destination:'next',
    payments:{10:{action:'move',amount:800}},pots:{}
  });
  expect(calls.filter(c=>c.table)).toEqual([]);
});

test('January closeout reconciles December early salary separately from January income',async({page})=>{
  const december={year:2026,month:12,half:2}, january={year:2027,month:1,half:1};
  for(const time of ['2026-12-30T12:00:00Z','2026-12-31T22:00:00Z','2027-01-09T21:59:59Z'])
    expect(initialPeriod(businessDate(new Date(time)),'cloud')).toEqual(december);
  const rollover='2027-01-09T22:00:00Z';
  expect(initialPeriod(businessDate(new Date(rollover)),'cloud')).toEqual(january);
  await page.clock.setFixedTime(new Date(rollover));
  const family=household(), current={id:1,household_id:A,revision:1,...january,income:94000,saved:0,carry_in:null,carry_out:null,closed_revision:null};
  const previous={...current,id:2,...december,income:165000};
  const expense={id:10,household_id:A,month_id:2,revision:1,type:'planned',category:'general',name:'Декабрьские расходы',planned:162700,actual:162700};
  const snapshot={months:[current,previous],entries:[],backlog:[],links:{}},prior={...snapshot,entries:[expense]};
  const next={...current,revision:2,carry_in:1000},closed={...previous,revision:2,closed_revision:2,closed_at:rollover,carry_out:1000};
  const rpc='budget_member_snapshot', result={month:next,previous:closed,missing:1300,carried:1000};
  await openCloud(page,{session:{user},households:[family],details:{[A]:family},
    replies:[{name:rpc,data:snapshot},{name:rpc,data:prior},{name:'budget_close_sprint',data:result},{name:rpc,data:{...snapshot,months:[next,closed]}}]});
  await expect(page.locator('#app')).toBeVisible();
  const panel=page.locator('.close-sprint-preview');
  await expect(panel).toBeVisible();
  await expect(panel.locator(':scope>summary')).toContainText(/2\s300 ₽/);
  await panel.locator(':scope>summary').click();
  await panel.getByRole('button',{name:/В следующий спринт/}).click();
  await panel.locator('#close-destination').selectOption('next');
  await panel.locator('#close-actual').click();
  await page.keyboard.type('1000');await page.locator('#pad-ok').click();
  await expect(panel.locator('[data-gap]')).toHaveText(/1\s300 ₽/);
  await panel.getByRole('button',{name:'Закрыть спринт'}).click();
  await expect(panel).toBeHidden();
  await expect(page.locator('#income-inp')).toHaveValue('94000');
  await expect(page.locator('.sprint-carry-label')).toContainText(/1\s000 ₽/);
  await expect(page.locator('#lilac-total-remaining')).toHaveText(/95\s000 ₽/);
  await expect(page.locator('#lilac-analytics-free')).toHaveText(/95\s000 ₽/);
  const calls=await page.evaluate(()=>cloudTest.fixture.calls);
  expect(calls.filter(c=>c.rpc===rpc).map(c=>c.args)).toEqual([
    expect.objectContaining({p_year:2027,p_month:1,p_half:1}),
    expect.objectContaining({p_year:2026,p_month:12,p_half:2}),
    expect.objectContaining({p_year:2027,p_month:1,p_half:1})
  ]);
  expect(calls.filter(c=>c.rpc==='budget_close_sprint')).toHaveLength(1);
  expect(calls.find(c=>c.rpc==='budget_close_sprint').args.p_data).toMatchObject({
    previous_id:2,next_id:1,remaining:1000,destination:'next',payments:{},pots:{}
  });
  expect(calls.filter(c=>c.table||c.rpc?.includes('forecast')&&c.args?.p_operation)).toEqual([]);
});

test('late closure review never opens for a logged out family',async({page})=>{
  await page.clock.setFixedTime(new Date('2026-12-27T12:00:00Z'));
  const family=household(), current={id:1,household_id:A,revision:1,year:2026,month:12,half:2,income:165000,saved:0,carry_in:null,carry_out:null,closed_revision:null};
  const previous={...current,id:2,half:1,income:2300},snapshot={months:[current,previous],entries:[],backlog:[],links:{}},rpc='budget_member_snapshot';
  await openCloud(page,{session:{user},households:[family],details:{[A]:family},replies:[{name:rpc,data:snapshot},{name:rpc,data:snapshot,defer:true}]});
  await expect(page.locator('#app')).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>!!cloudTest.release)).toBe(true);
  await page.evaluate(()=>cloudTest.setSession(null));
  await expect(page.locator('#login-overlay')).toBeVisible();
  await page.evaluate(()=>cloudTest.release());
  await expect(page.locator('.close-sprint-preview')).toBeHidden();
  await expect(page.locator('.close-sprint-preview')).toBeEmpty();
  expect(await page.evaluate(()=>cloudTest.fixture.calls.filter(c=>c.rpc==='budget_close_sprint'))).toEqual([]);
});

test('Paper and Evening load local Cyrillic typography and the same category icons on profile', async ({ page }) => {
  const family = household(A, 'Семейный бюджет');
  family.settings.categories = [
    { id: 'rustam', name: 'Рустам', color: '#7546c7' },
    { id: 'nastya', name: 'Настя', color: '#007d70' },
    { id: 'general', name: 'Общие', color: '#64748b', default: true },
    { id: 'custom', name: 'Другое', color: '#bf4878' },
  ];
  await page.setViewportSize({ width: 1440, height: 900 });
  await openCloud(page, { session: { user }, households: [family], details: { [A]: family } });
  await expect(page.locator('#app')).toBeVisible();
  await account(page);
  await expect(page.locator('.family-category-preview img')).toHaveCount(3);
  await expect(page.locator('.family-category-preview .expense-category-initial')).toHaveText('Д');
  await expect(page.locator('#family-categories input[type="color"]')).toHaveCount(0);
  const loaded = await page.evaluate(async () => {
    const faces = await Promise.all(['600 16px "Golos Text"', '500 40px Literata'].map(style => document.fonts.load(style, 'Бюджет 150 000 ₽')));
    return faces.map(list => list.length > 0 && list.every(face => face.status === 'loaded'));
  });
  expect(loaded).toEqual([true, true]);
  await expect(page.locator('body')).toHaveCSS('font-family', /Golos Text/);
  await expect(page.locator('.lilac-page-title')).toHaveCSS('font-family', /Literata/);
  const settings = page.locator('#family-settings');
  const appearance = page.locator('.budget-appearance');
  const left = await settings.boundingBox(), right = await appearance.boundingBox();
  expect(right.x).toBeGreaterThan(left.x + left.width);
  await page.screenshot({path:'test-results/paper-profile-desktop.png', animations:'disabled'});
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({path:'test-results/paper-profile-mobile.png', animations:'disabled'});
  await page.getByLabel('Тема оформления').selectOption('ember');
  await expect(page.locator('body')).toHaveCSS('font-family', /Golos Text/);
  await expect(page.locator('.lilac-page-title')).toHaveCSS('font-family', /Literata/);
  await page.screenshot({path:'test-results/ember-profile-mobile.png', animations:'disabled'});
  for (const width of [320,390,1440]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  expect(await page.evaluate(() => cloudTest.fixture.calls.some(c => c.rpc === 'budget_mutate'))).toBe(false);
  await page.setViewportSize({ width:390, height:844 });
  await page.goto('/design/preview.html?pots=1&annual=1&theme=lilac');
  await expect(page.locator('#lilac-analytics-free')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({path:'test-results/paper-home-mobile.png', animations:'disabled'});
  await page.getByRole('button',{name:'Накопления',exact:true}).click();
  await expect(page.locator('#pots-total')).toBeVisible();
  await page.screenshot({path:'test-results/paper-savings-mobile.png', animations:'disabled'});
});

test('production cashback opens empty, saves to selected family and month, and resets on family change',async({page})=>{
  const family=household(),other=household(B,'Семья Бета');
  await page.addInitScript(()=>{crypto.randomUUID=()=> '00000000-0000-0000-0000-000000000099';});
  family.settings.categories=[{id:'me',name:'Рустам',color:'#abcdef'},{id:'wife',name:'Настя',color:'#abcdef'},{id:'shared',name:'Общие',color:'#abcdef'}];
  await openCloud(page,{session:{user},households:[family],details:{[A]:family,[B]:other}});
  await expect(page.locator('#app')).toBeVisible();
  const nav=page.locator('.lilac-bottom-nav');
  await expect(nav.locator('button')).toHaveCount(4);
  await nav.getByRole('button',{name:'Кэшбэк',exact:true}).click();
  await expect(page.getByText('Кэшбэк ещё не заполнен')).toBeVisible();
  await expect(page.locator('.cashback-owners')).toHaveText('ВсеРустамНастя');
  await expect(page.locator('.cashback-demo-label')).toHaveCount(0);
  await expect(page.locator('.cashback-bank-card')).toHaveCount(0);
  await page.getByRole('button',{name:'+ Банк',exact:true}).click();
  const dialog=page.locator('.cashback-dialog');
  await dialog.getByLabel('Банк',{exact:true}).selectOption('Т-Банк');
  const bank={id:'00000000-0000-0000-0000-000000000099',owner:'me',owner_name:'Рустам',bank:'Т-Банк',label:'',offers:[],revision:1};
  await page.evaluate(bank=>cloudTest.replies.push({name:'budget_cashback_write',data:{id:bank.id,revision:1}},{name:'budget_cashback_list',data:[bank]}),bank);
  await dialog.getByRole('button',{name:'Сохранить',exact:true}).click();
  await expect(page.locator('.cashback-inline-form')).toBeVisible();
  const row=page.locator('.cashback-inline-form');
  await expect(row.getByLabel('Категория',{exact:true})).toBeFocused();
  await expect(row.getByLabel('Процент кэшбэка')).toHaveValue('5');
  await row.getByLabel('Категория',{exact:true}).fill('аз');
  await row.getByRole('option',{name:'АЗС',exact:true}).click();
  await expect(row.getByLabel('Категория',{exact:true})).toBeFocused();
  await row.getByLabel('Процент кэшбэка').fill('7');
  await page.evaluate(bank=>cloudTest.replies.push({name:'budget_cashback_write',data:{id:bank.id,revision:2}},{name:'budget_cashback_list',data:[{...bank,offers:[{category:'АЗС',rate:7,note:''}],revision:2}]}),bank);
  await row.getByRole('button',{name:'Сохранить категорию'}).click();
  await expect(page.getByRole('button',{name:'Изменить: АЗС, 7%'})).toBeVisible();
  await page.getByRole('button',{name:'По категориям',exact:true}).click();
  await expect(page.locator('.cashback-rate.is-max')).toContainText('7%');
  const actions=await page.evaluate(()=>cloudTest.fixture.calls.filter(c=>c.rpc==='budget_cashback_write').map(c=>c.args));
  expect(actions.map(a=>[a.p_house,a.p_expected,a.p_card.owner])).toEqual([[A,0,'me'],[A,1,'me']]);
  expect(actions[0].p_month).toBe(actions[1].p_month);
  await page.evaluate(other=>cloudTest.households.push(other),other);
  await page.locator('#active-household').click();
  await page.getByRole('button',{name:other.name,exact:true}).click();
  await expect(page.locator('#active-household')).toHaveText(other.name);
  await nav.getByRole('button',{name:'Кэшбэк',exact:true}).click();
  await expect(page.getByText('Кэшбэк ещё не заполнен')).toBeVisible();
  await expect(page.locator('.cashback-bank-card')).toHaveCount(0);
  await expect(page.locator('.cashback-owners')).toHaveText('ВсеОбщие');
});
