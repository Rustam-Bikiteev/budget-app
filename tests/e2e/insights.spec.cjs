const {test,expect}=require('./fixtures.cjs');
test.beforeEach(async({page})=>{await page.clock.setFixedTime(new Date('2026-12-26T12:00:00Z'));});
for(const [theme,width] of [['ember',390],['lilac',320],['lilac',1440]]) {
  test(`purchase preview is read only and compact ${theme} ${width}`,async({page},info)=>{
    await page.setViewportSize({width,height:844});
    await page.goto('/design/preview.html?theme='+theme);
    await expect(page.locator('#lilac-analytics-free')).not.toBeEmpty();
    const before=await page.evaluate(()=>JSON.stringify({entries:state.entries, income:state.income,saved:state.saved}));
    if(width===390)await page.screenshot({path:info.outputPath('home-mobile.png')});
    await page.getByRole('button',{name:'Проверить покупку',exact:true}).click();
    const modal=page.locator('#insight-overlay');
    await modal.getByRole('button',{name:'Сумма покупки'}).click();
    await page.keyboard.type('2500'); await page.locator('#pad-ok').click();
    await expect(modal).toContainText('Свободно после');
    await expect(modal).toContainText('На карте после');
    await modal.getByRole('combobox').selectOption({label:'Продукты'});
    await expect(modal).toContainText(/2\s500 ₽/);
    await expect(modal.locator('.insight-line').filter({hasText:'Уже выделено'})).toContainText(/2\s500 ₽/);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if(width===390)await page.screenshot({path:info.outputPath('purchase-mobile.png')});
    await modal.getByRole('button',{name:'Сумма покупки'}).click();
    await page.keyboard.type('1000000');await page.locator('#pad-ok').click();
    await expect(modal).toContainText('Недостаточно денег по факту');
    await modal.getByRole('button',{name:'Закрыть'}).click();
    await expect(modal).toBeHidden();
    expect(await page.evaluate(()=>JSON.stringify({entries:state.entries, income:state.income,saved:state.saved}))).toBe(before);
  });
}
test('closed sprint summary requests history on demand and recommends only repeated gaps',async({page},info)=>{
  await page.setViewportSize({width:390,height:844});
  await page.goto('/design/preview.html?theme=ember');
  await expect(page.locator('#lilac-analytics-free')).not.toBeEmpty();
  const open=()=>page.getByRole('button',{name:'Итоги спринта',exact:true}).filter({visible:true}).click();
  await open(); await expect(page.locator('#insight-body')).toContainText('Нет завершённых спринтов');
  await page.locator('#insight-overlay').getByRole('button',{name:'Закрыть'}).click();
  await page.evaluate(async()=>{
    for (const [month,half] of [[12,1],[11,2],[11,1]]){
      const m=await api.createMonth(2026,month,half,null);
      await api.updateMonth(m.id,{income:120000,saved:2000});
      await api.createEntry({month_id:m.id,type:'planned',category:'shared',name:'Продукты',planned:10000,actual:12000});
      await api.createEntry({month_id:m.id,type:'mandatory',category:'shared',name:'Ипотека',planned:30000,actual:30000});
    }
    await refreshData();
  });
  await expect.poll(()=>page.evaluate(()=>state.allMonths.length)).toBe(4);
  await open();const modal=page.locator('#insight-overlay');
  await expect(modal).toContainText(/Факт минус план\s*2\s000 ₽/);
  await expect(modal).toContainText('Обязательные отдельно');
  await expect(modal).not.toContainText('Рассмотрите прибавку');
  await modal.getByRole('button',{name:'Сравнить спринты (3)'}).click();
  await expect(modal).toContainText('Продукты');
  await expect(modal).toContainText(/Рассмотрите прибавку к плану от 2\s000 ₽/);
  await page.screenshot({path:info.outputPath('review-mobile.png')});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
test('forecast warning is collapsed; expanding a proposal does not change plan',async({page},info)=>{
  await page.setViewportSize({width:390,height:844});
  await page.goto('/design/preview.html?pots=1&theme=ember');
  await page.locator('#pots-home').click();
  const periods=page.locator('.forecast-periods>details');
  await expect(periods.first()).toBeVisible();
  const first=periods.nth(1);await first.locator('summary').click();
  await first.getByRole('button',{name:'Оплата из кубышки',exact:true}).click();
  const editor=first.locator('.forecast-payment-editor');
  await editor.getByRole('combobox',{name:'Кубышка для оплаты'}).selectOption({label:'Ремонт'});
  await editor.getByRole('button',{name:'+ Оплата',exact:true}).click();
  await page.keyboard.type('8000'); await page.locator('#pad-ok').click();
  const alert=page.locator('.forecast-alert');
  await expect(alert).toContainText('не хватает');
  await expect(alert).not.toHaveAttribute('open','');
  const before=await page.locator('.forecast-badge').innerText();
  await alert.locator('summary').first().click();
  await expect(alert).toContainText('Дополнительные взносы из свободного плана');
  await expect(alert).toContainText(/3\s000 ₽/);
  await expect(alert).toContainText('Нехватка покрывается полностью');
  await expect(alert).toContainText('План не изменён');
  await expect(page.locator('.forecast-badge')).toHaveText(before);
  await expect(page.locator('#sync-dot')).not.toHaveClass(/show/,{timeout:8000});
  await page.screenshot({path:info.outputPath('shortfall-mobile.png')});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
