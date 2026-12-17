const { test, expect } = require('./fixtures.cjs');

const preview = '/design/preview.html?theme=lilac';

async function purchaseDraft(page) {
  await page.getByRole('button', { name: 'Добавить трату', exact: true }).click();
  await expect(page.locator('#q-mode-purchase')).toHaveAttribute('aria-pressed', 'true');
  await page.getByLabel('Трата из плана').selectOption('21');
  await page.getByLabel('Сумма покупки, ₽').click();
  await page.keyboard.type('500');
  await page.getByRole('button', { name: 'Сохранить сумму' }).click();
  await expect(page.locator('#q-purchase-preview')).toHaveText(/Продукты → \+500 ₽ → останется 5\s*050 ₽/);
}

test('the purchase button adds to the chosen fact without changing its plan', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(preview);
  await purchaseDraft(page);
  await page.getByRole('button', { name: 'Записать', exact: true }).click();
  await expect(page.locator('#sheet-overlay')).toBeHidden();
  await page.getByRole('button', { name: /^Запланировано/ }).click();
  await expect(page.getByRole('textbox', { name: 'План: Продукты', exact: true })).toHaveValue('18000');
  await expect(page.getByRole('textbox', { name: 'Факт: Продукты', exact: true })).toHaveValue('12950');
  const product = page.locator('#planned-body .row').filter({ has: page.getByRole('textbox', { name: 'Название: Продукты', exact: true }) });
  await expect(product.locator('.rem')).toHaveText(/5\s*050/);
  expect(await page.evaluate(() => state.entries.filter(row => row.name === 'Продукты').length)).toBe(1);
});

for (const conflict of [false, true]) {
  test(conflict ? 'a revision conflict asks to review the recalculated purchase'
    : 'an ambiguous purchase retry sends the same actual and revision', async ({ page }) => {
    await page.goto(preview);
    await purchaseDraft(page);
    await page.evaluate(conflict => {
      const original = api.updateEntry;
      window.purchaseWrites = [];
      api.updateEntry = async (id, patch, revision) => {
        window.purchaseWrites.push({ id, actual: patch.actual, revision });
        if (window.purchaseWrites.length === 1) {
          await original(id, { actual: conflict ? 13000 : patch.actual });
          if (conflict) throw Object.assign(new Error('revision_conflict'), { code: 'PT409' });
          // Data advanced while the first response was uncertain.
          await refreshData();
          throw new Error('transport');
        }
        return original(id, patch);
      };
    }, conflict);
    const save = page.getByRole('button', { name: 'Записать', exact: true });
    await save.click();
    await expect(page.locator('#q-error')).toContainText(conflict ? 'Проверьте новый остаток' : 'Повторите запись той же покупки');
    if (conflict) await expect(page.locator('#q-purchase-preview')).toContainText(/останется 4\s*500 ₽/);
    await save.click();
    await expect(page.locator('#sheet-overlay')).toBeHidden();
    expect(await page.evaluate(() => window.purchaseWrites.map(write => [write.id, write.actual])))
      .toEqual([[21, 12950], [21, conflict ? 13500 : 12950]]);
  });
}

test('calendar foregrounds actual dates and preserves year transitions and copy', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.setFixedTime(new Date(2026, 11, 16, 12));
  await page.goto(preview);
  const label = page.locator('#month-label');
  const calendar = page.locator('#cal-popup');
  const nearby = page.locator('#cal-nearby');
  await expect(label).toContainText('10 – 24 декабря');
  await label.press('Enter');
  await expect(calendar).toBeVisible();
  await expect(nearby.getByRole('button', { name: /10\.12\.2026/ })).toHaveAttribute('aria-current', 'date');
  const crossYear = nearby.getByRole('button', { name: /25\.12\.2026.*09\.01\.2027/ });
  await expect(crossYear).toContainText('25 дек – 9 янв');
  const more = page.getByText('Выбрать другой период', { exact: true });
  await expect(page.locator('#cal-months-grid')).toBeHidden();
  await more.click();
  await calendar.getByRole('button', { name: 'Следующий год' }).click();
  await expect(page.locator('#cal-year-display')).toHaveText('2027');
  await page.keyboard.press('Escape');
  await expect(calendar).toBeHidden();
  await expect(label).toBeFocused();
  await label.press('Enter');
  await crossYear.press('Enter');
  await expect(label).toContainText('25 дек – 9 янв');
  await expect(page.locator('#copy-cb')).toBeChecked();
  await page.getByRole('button', { name: 'Создать бюджет' }).click();
  await expect(page.getByRole('button', { name: /^Запланировано/ })).toContainText('Потрачено 0 ₽');
  await label.click();
  await expect(crossYear).toHaveAttribute('aria-pressed', 'true');
  await expect(nearby.getByRole('button', { name: /10\.12\.2026/ })).toHaveAttribute('aria-current', 'date');
});
