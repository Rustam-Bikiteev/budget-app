const { test, expect } = require('./fixtures.cjs');

test('old free URL redirects to the shared family budget', async ({ page }) => {
  await page.route('/', route => route.fulfill({ body: 'Family budget' }));
  await page.goto('/free/');
  await expect(page).toHaveURL(/\/$/);
  expect(new URL(page.url()).pathname).toBe('/');
  await expect(page.locator('body')).toHaveText('Family budget');
});

test('retiring the old worker removes its shell cache and preserves IndexedDB', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ serviceWorkers: 'allow' });
  try {
    const page = await context.newPage();
    await page.goto(baseURL + '/tests/e2e/legacy-free-sw.js');
    await page.evaluate(async () => {
      await caches.open('budget-free-v8');
      await caches.open('another-app-smoke');
      await new Promise((resolve, reject) => {
        const request = indexedDB.open('budget-free');
        request.onsuccess = () => { request.result.close(); resolve(); };
        request.onerror = () => reject(request.error);
      });
      await navigator.serviceWorker.register('/free/sw.js');
    });
    await expect.poll(() => page.evaluate(() => caches.keys())).toEqual(['another-app-smoke']);
    await expect.poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
    expect(await page.evaluate(async () => (await indexedDB.databases()).map(db => db.name))).toContain('budget-free');
  } finally {
    await context.close();
  }
});
