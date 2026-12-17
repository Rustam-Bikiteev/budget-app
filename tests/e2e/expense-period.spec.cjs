const { test, expect } = require('./fixtures.cjs');

test('a late expense save stays in its sprint and the plan card opens the selected sprint', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/design/preview.html?theme=lilac');
  const planCard = page.getByRole('button', { name: /^Запланировано/ });
  const expense = page.locator('#planned-body .row').filter({
    has: page.getByRole('textbox', { name: 'Название: Продукты', exact: true }),
  });
  const actual = expense.locator('[data-f=actual]');
  const remaining = page.locator('#lilac-total-remaining');
  const status = page.locator('#save-status');

  async function shiftSprint(direction) {
    await page.locator('#month-label').click();
    await page.getByRole('button', { name: `${direction} спринт`, exact: true }).click();
    if (await page.locator('#cal-popup').isVisible()) await page.locator('#month-label').click();
  }

  async function setActual(amount) {
    await actual.click();
    await expect(page.locator('#pad-overlay')).toBeVisible();
    await page.keyboard.type(amount);
    await page.getByRole('button', { name: 'Сохранить сумму', exact: true }).click();
    await expect(page.locator('#pad-overlay')).toBeHidden();
  }

  async function getSprint() {
    return page.evaluate(() => ({
      id: state.monthId,
      entry: state.entries.find(row => row.name === 'Продукты').id,
    }));
  }

  await expect(planCard).toContainText(/Потрачено 23\s*150 ₽/);
  const firstSprint = await getSprint();
  await shiftSprint('Следующий');
  await expect(page.locator('#copy-cb')).toBeChecked();
  await page.getByRole('button', { name: 'Создать бюджет', exact: true }).click();
  await expect(planCard).toContainText('Потрачено 0 ₽');
  const nextSprint = await getSprint();
  expect(nextSprint.entry).not.toBe(firstSprint.entry);

  await shiftSprint('Предыдущий');
  await expect(planCard).toContainText(/Потрачено 23\s*150 ₽/);
  await planCard.click();
  await expect(actual).toHaveValue('12450');
  await page.evaluate(() => {
    const updateEntry = api.updateEntry;
    window.expenseWrites = [];
    api.updateEntry = async (id, patch) => {
      const saved = await updateEntry(id, patch);
      window.expenseWrites.push({ id, actual: patch.actual });
      if (window.expenseWrites.length === 1) {
        await new Promise(resolve => { window.releaseExpenseWrite = resolve; });
      }
      return saved;
    };
  });
  await setActual('13000');
  await expect(status).toHaveText('Сохраняется');
  await page.locator('.lilac-bottom-nav').getByRole('button', { name: 'Главная', exact: true }).click();
  await shiftSprint('Следующий');
  await expect(planCard).toContainText('Потрачено 0 ₽');
  await page.evaluate(() => window.releaseExpenseWrite());
  await expect(status).toHaveText('Сохранено');
  await expect(remaining).toHaveText('0 ₽');
  await expect(planCard).toContainText('Потрачено 0 ₽');

  await planCard.click();
  await expect(expense).toHaveAttribute('data-eid', String(nextSprint.entry));
  await expect(actual).toHaveValue('');
  await setActual('14000');
  await expect(status).toHaveText('Сохранено');
  expect(await page.evaluate(() => window.expenseWrites)).toEqual([
    { id: firstSprint.entry, actual: 13000 },
    { id: nextSprint.entry, actual: 14000 },
  ]);
  expect(await page.evaluate(async ({ firstSprint, nextSprint }) => {
    const readActual = async ({ id, entry }) => (await api.getMonth(id)).entries.find(row => row.id === entry).actual;
    return Promise.all([readActual(firstSprint), readActual(nextSprint)]);
  }, { firstSprint, nextSprint })).toEqual([13000, 14000]);
});
