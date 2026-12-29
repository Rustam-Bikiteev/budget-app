import { periodRange, shiftPeriod } from '../shared/domain.mjs';
import { emptyForecast, forecast, normalizeForecast, normalizeSprintTemplate, rollingForecast, annualHorizon, annualSources } from '../shared/forecast.mjs?v=4';
export { forecast };

const clone = value => structuredClone(value);
const iso = date => [date.getFullYear(),date.getMonth()+1,date.getDate()].map(x=>String(x).padStart(2,'0')).join('-');
const plus = (date,days) => new Date(date.getFullYear(),date.getMonth(),date.getDate()+days);
const problem = (message,status=400) => Object.assign(new Error(message),{status});

export function seedForecast(after, pots, count=6) {
  let period = after;
  return Array.from({length:count}, (_, i) => {
    period = shiftPeriod(period,1);
    const {start,end} = periodRange(period.year,period.month,period.half);
    const second = period.half === 2;
    const reserve = new Map([['Подушка',15000],['Стоматология',30000],['Отпуск',10000],['Ребёнок',5000],['Машина',2500]]);
    const dental = pots.find(pot=>pot.title==='Стоматология');
    return {...period,start:iso(start),end:iso(end),
      income:[{amount:165000,date:iso(start)},{amount:second?45000:49000,date:iso(plus(start,second?11:0))}],
      mandatory:{amount:34000,date:iso(start)},living:{amount:second?107000:99500,date:iso(plus(start,1))},
      transferDate:iso(plus(start,second?12:1)),
      contributions:pots.map(p=>({id:p.id,amount:reserve.get(p.title)??0})),
      payment:dental && [1,4].includes(i)?{id:dental.id,amount:i===1?33100:75000,date:iso(plus(start,2))}:null,
    };
  });
}

export function createForecastApi({seed, pots, paymentActuals, planStamp, onApply, after=null, halves={}, calendar=null}) {
  let active=clone(seed), working=null, revision=0, rolling={revision:0,halves:clone(halves)};
  const skeleton=()=>after?emptyForecast(after,pots(),[],calendar?annualHorizon(after):6):active;
  const snapshot=()=>{
    const goals=pots(), record={active,draft:working?.plan??null,rolling}, rows=skeleton(), view=rollingForecast(rows,record,goals,[],{annual:!!calendar});
    return {revision,...view,goals,...(paymentActuals&&{paymentActuals:paymentActuals()}),rolling:clone(rolling),result:forecast(view.draft??view.active,goals),...(calendar?{calendar:{after,history:calendar.history??[]},annualSources:annualSources(rows,record,goals)}:{})};
  };
  return async request => {
    try {
      const path=new URL(request.url).pathname;
      if(path==='/v1/forecast'&&request.method==='GET') return Response.json(snapshot());
      if(path==='/v1/forecast/template'&&request.method==='PUT'){
        const {half,template,revision}=await request.json();
        if(revision!==rolling.revision)throw problem('Шаблон изменился. Откройте свежий прогноз.',409);
        if(![1,2].includes(half))throw problem('Выберите спринт.');
        const normalized=normalizeSprintTemplate(template,pots());
        if(normalized===null)delete rolling.halves[half];else rolling.halves[half]=normalized;
        rolling.revision++;
        return Response.json(snapshot());
      }
      if(!((path==='/v1/forecast/draft'&&request.method==='PUT')||(path==='/v1/forecast/apply'&&request.method==='POST')))
        throw problem('Операция недоступна.',404);
      const body=await request.json().catch(()=>{throw problem('Некорректное тело запроса.');});
      if(body?.revision!==revision) throw problem('Черновик уже изменился. Откройте свежий прогноз.',409);
      if(request.method==='PUT'){
        if(body.plan===null) working=null;
        else {
          const proposed=normalizeForecast(body.plan,skeleton(),pots());
          working={plan:proposed,base:working?.base??planStamp()};
        }
      } else {
        if(!working) throw problem('Сначала сохраните черновик.',409);
        if(working.base!==planStamp()) throw problem('План спринтов изменился вне черновика. Ничего не применено.',409);
        onApply(working.plan);active=working.plan;working=null;
      }
      revision++;
      return Response.json(snapshot());
    } catch(error) {
      return Response.json({error:error.status ? error.message : 'Не удалось обработать план.'},{status:error.status??500});
    }
  };
}
