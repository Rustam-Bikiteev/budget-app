import { periodRange, shiftPeriod } from '../shared/domain.mjs';
import { forecast, normalizeForecast } from '../shared/forecast.mjs';
export { forecast };

const clone = value => structuredClone(value);
const iso = date => [date.getFullYear(),date.getMonth()+1,date.getDate()].map(x=>String(x).padStart(2,'0')).join('-');
const plus = (date,days) => new Date(date.getFullYear(),date.getMonth(),date.getDate()+days);
const problem = (message,status=400) => Object.assign(new Error(message),{status});

export function seedForecast(after, pots) {
  let period = after;
  return Array.from({length:6}, (_, i) => {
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

export function createForecastApi({seed, pots, planStamp, onApply}) {
  let active=clone(seed), working=null, revision=0;
  const snapshot=()=>{const goals=pots();return {revision,active:clone(active),draft:working?clone(working.plan):null,goals,
    result:forecast(working?.plan??active,goals)};};
  return async request => {
    try {
      const path=new URL(request.url).pathname;
      if(path==='/v1/forecast'&&request.method==='GET') return Response.json(snapshot());
      if(!((path==='/v1/forecast/draft'&&request.method==='PUT')||(path==='/v1/forecast/apply'&&request.method==='POST')))
        throw problem('Операция недоступна.',404);
      const body=await request.json().catch(()=>{throw problem('Некорректное тело запроса.');});
      if(body?.revision!==revision) throw problem('Черновик уже изменился. Откройте свежий прогноз.',409);
      if(request.method==='PUT'){
        if(body.plan===null) working=null;
        else {
          const proposed=normalizeForecast(body.plan,active,pots());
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
