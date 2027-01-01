const {test,expect}=require('./fixtures.cjs');
const {postgrestFixture}=require('../supabase-fixture.cjs');
const {cloudSdkFixture}=require('./cloud-fixture.cjs');
const {businessDate,initialPeriod}=require('../../shared/domain.mjs');
const {emptyForecast,annualHorizon}=require('../../shared/forecast.mjs');
const H='00000000-0000-0000-0000-000000000010', U='00000000-0000-0000-0000-000000000001';
const expenseRows=[
 ['Продукты',17000,9600],['Транспорт',3500,4100],['Кафе',6000,3000],['Маркетплейсы',11000,6800],
 ['Спорт',4000,4000],['Здоровье',10000,2700],['Дом и быт',7000,3600],['Питомцы',6000,2500],
 ['Личные расходы',14000,6000],['Досуг',5000,1200]
];
async function openFamily(page,theme){
 const family={id:H,name:'Семейный бюджет · демо',role:'owner',revision:1,settings:{categories:[{id:'general',name:'Общие',color:'#64748b',default:true}]},members:[{user_id:U,role:'owner'}]};
 const month={id:1,...initialPeriod(businessDate(new Date()),'cloud'),income:210000,saved:30000,transferred:null,household_id:H,revision:1};
 const row=(id,type,[name,planned,actual])=>({id,month_id:1,household_id:H,type,category:'general',planned,actual,name,revision:1,is_reserve:false});
 const entries=[row(1,'mandatory',['Ипотека',29000,29000]),row(2,'mandatory',['Коммуналка',5000,0]),...expenseRows.map((r,i)=>row(21+i,'planned',r))];
 const pots=[{id:2,title:'Зубы',balance:58000,target:285000},{id:3,title:'Подушка',balance:44000,target:600000},{id:4,title:'Отпуск',balance:22000,target:200000},{id:5,title:'Ремонт',balance:8000},{id:6,title:'Машина',balance:5000},{id:7,title:'Подарки',balance:3000}];
 const goals=pots.map(p=>({...p,target:p.target??0,due:''}));
 const after={year:month.year,month:month.month,half:month.half};
 const count=annualHorizon(after);
 const active=emptyForecast(after,goals,[],count).map(s=>({...s,income:[{...s.income[0],amount:210000},s.income[1]],mandatory:{...s.mandatory,amount:34000},living:{...s.living,amount:100000},contributions:s.contributions.map(x=>({...x,amount:8000}))}));
 const cfg={households:[family],details:{[H]:family},session:{user:{id:U,email:'tester@example.invalid'}},tables:{months:[month],entries,backlog:[]},contributions:{[H]:{1:{actual:30000,contributions:[{id:'a',pot_id:2,amount:20000},{id:'b',pot_id:3,amount:10000}],plan:[{id:2,amount:15000},{id:3,amount:15000}],can_batch:true}}},potFunding:{[H]:{1:{pots,funding:0,fundings:[]}}}};
 await page.addInitScript(theme=>localStorage.setItem('budget-appearance',theme),theme);
 await page.route('**/vendor/supabase-js/*/supabase.js',route=>route.fulfill({contentType:'text/javascript',body:`window.supabase={createClient(){return (${cloudSdkFixture.toString()})(${postgrestFixture.toString()},${JSON.stringify(cfg)})}};`}));
 await page.goto('/');
 await expect(page.locator('#lilac-total-remaining')).not.toBeEmpty();
 await page.evaluate(({inputs,record})=>{cloudTest.replies.push({name:'budget_member_forecast_read',data:{inputs,record}},{name:'budget_member_forecast_read',data:{inputs,record}});},{inputs:{after,goals,horizonCount:count,history:[]},record:{revision:1,active,draft:null}});
}
const noOverflow=async page=>expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
for(const theme of ['ember','light']){
 test(`wide desktop: all routes, shared controls and mobile fallback (${theme})`,async({page})=>{
  await page.setViewportSize({width:1440,height:900});
  await openFamily(page,theme);
  const nav=page.locator('.lilac-bottom-nav');
  const app=page.locator('#app');
  await expect(app).toHaveCSS('width','1440px');
  await expect(nav).toHaveCSS('flex-direction','column');
  const free=page.locator('#lilac-analytics-free'), before=await free.textContent();
  const geometry=await page.locator('.lilac-available').boundingBox();
  expect(geometry.x).toBeGreaterThan(224);
  const chart=await page.locator('#budget-disclosure').boundingBox();
  expect(chart.x).toBeGreaterThan(geometry.x+geometry.width);
  await noOverflow(page);
  await page.screenshot({path:`test-results/desktop-${theme}-home.png`});
  await page.locator('#lilac-plan-tiles button').filter({hasText:'Запланировано'}).click();
  await expect(nav.locator('[data-page=planned]')).toHaveAttribute('aria-current','page');
  const expense=page.locator('#planned-body .r-plan').first();
  const positions=await expense.evaluate(el=>{
    const center=x=>{const b=x.getBoundingClientRect();return b.x+b.width/2;};
    return [...el.querySelectorAll('[data-f=planned],[data-f=actual],.rem')].map((cell,i)=>Math.abs(center(cell)-center(document.querySelectorAll('.expense-key span')[i])));
  });
  expect(positions.every(x=>x<2)).toBe(true);
  await noOverflow(page);
  await page.screenshot({path:`test-results/desktop-${theme}-expenses.png`});
  await expense.locator('[data-f=planned]').click();
  await expect(page.locator('#pad-overlay')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#pad-overlay')).toBeHidden();
  await expect(page.locator('#mandatory-content')).toBeHidden();
  await page.getByRole('button',{name:'Обязательные платежи',exact:true}).click();
  await expect(page.getByRole('textbox',{name:'Название: Ипотека',exact:true})).toHaveValue('Ипотека');
  await noOverflow(page);
  await page.locator('.backlog-toggle').click();
  await expect(page.locator('#backlog-content')).toBeVisible();
  await noOverflow(page);
  await nav.locator('[data-page=savings]').click();
  await expect(page.locator('#linked-savings')).toBeVisible();
  await page.locator('.forecast-goal-disclosure>summary').click();
  await expect(page.locator('.linked-contribution-progress')).toBeVisible();
  await expect(page.getByRole('button',{name:'Изменить взносы'})).toBeVisible();
  await expect(page.locator('.linked-contribution-progress')).toContainText('Есть невыполненные взносы');
  await expect(page.locator('.linked-contribution-progress .pots-status.done')).toHaveCount(0);
  await expect(page.locator('.linked-contribution-progress progress')).toHaveAttribute('value','30000');
  await expect(page.locator('.linked-contribution-progress progress')).toHaveAttribute('max','30000');
  const potCards=page.locator('.linked-pots-list .linked-pot');
  const first=await potCards.nth(0).boundingBox(),second=await potCards.nth(1).boundingBox();
  expect(second.x).toBeGreaterThan(first.x+first.width);
  expect(second.y).toBeCloseTo(first.y,0);
  await noOverflow(page);
  await page.screenshot({path:`test-results/desktop-${theme}-savings.png`});
  await page.locator('.forecast-goal-disclosure>summary').click();
  await expect(page.locator('.forecast-periods')).toBeVisible();
  await expect(page.locator('.forecast-periods')).toHaveCSS('display','grid');
  const periods=page.locator('.forecast-periods details');
  await periods.first().locator('summary').click();
  await expect(periods.first().locator('.forecast-period-total')).toBeVisible();
  await noOverflow(page);
  await page.screenshot({path:`test-results/desktop-${theme}-forecast.png`});
  await nav.locator('[data-page=home]').click();
  await expect(free).toHaveText(before);
  await page.setViewportSize({width:1100,height:850});
  await noOverflow(page);
  await page.setViewportSize({width:390,height:844});
  await expect(nav).toHaveCSS('flex-direction','row');
  const mobile=await app.boundingBox();
  await page.evaluate(()=>document.querySelector('link[href*="desktop.css"]').disabled=true);
  expect(await app.boundingBox()).toEqual(mobile);
  await page.evaluate(()=>document.querySelector('link[href*="desktop.css"]').disabled=false);
  await expect(free).toHaveText(before);
  await noOverflow(page);
  await page.screenshot({path:`test-results/desktop-${theme}-phone.png`});
 });
}
test.describe('large touch devices',()=>{
 test.use({hasTouch:true,isMobile:true,viewport:{width:1366,height:900}});
 test('touch-only wide device retains the phone navigation',async({page})=>{
  await openFamily(page,'ember');
  expect(await page.evaluate(()=>matchMedia('(pointer:coarse)').matches)).toBe(true);
  await expect(page.locator('.lilac-bottom-nav')).toHaveCSS('flex-direction','row');
  expect((await page.locator('#app').boundingBox()).width).toBeLessThan(600);
 });
});
