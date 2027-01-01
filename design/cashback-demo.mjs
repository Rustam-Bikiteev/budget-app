import { calendarMonth,shiftCashbackMonth,validateCashbackCard } from '../shared/cashback.mjs';
import { businessDate } from '../shared/domain.mjs';
export const cashbackOwners=[{id:'me',name:'Рустам'},{id:'nastya',name:'Настя'}];
export function createCashbackDemo(date=businessDate){
  const currentMonth=()=>calendarMonth(typeof date==='function'?date():date);
  const current=currentMonth();
  const seed=[
    ['me','Т-Банк',[['АЗС',5],['Кафе и рестораны',5],['Все покупки',1]]],
    ['me','Альфа-Банк',[['Супермаркеты',3],['Маркетплейсы',5],['Цветы',7]]],
    ['me','Сбер',[['Аптеки',5],['Такси',3],['Зоотовары',5]]],
    ['me','Озон Банк',[['Маркетплейсы',7],['Электроника',3]]],
    ['me','ВТБ',[['АЗС',4],['Спорт',5]]],
    ['nastya','ВТБ',[['Супермаркеты',7],['Аптеки',3],['Все покупки',1]]],
    ['nastya','Альфа-Банк',[['Кафе и рестораны',10],['Красота',7],['Одежда и обувь',5]]],
    ['nastya','Сбер',[['Доставка еды',5],['Супермаркеты',4],['Цветы',5]]],
  ].map(([owner,bank,offers],i)=>({id:String(i+1),owner,bank,label:'',offers:offers.map(([category,rate])=>({category,rate,note:category==='Кафе и рестораны'&&rate===10?'Лимит 1 000 ₽ за месяц':''}))}));
  // Cards are shared; rates are scoped to exactly two calendar months.
  const banks=seed.map(({offers,...card})=>card);
  const months=new Map([[current,new Map(seed.map(card=>[card.id,card.offers]))]]);
  let next=seed.length;
  function rows(month){
    const first=currentMonth(), second=shiftCashbackMonth(first,1);
    for(const key of months.keys())if(key!==first&&key!==second)months.delete(key);
    if(month!==first&&month!==second)throw new Error('Доступны только текущий и следующий месяц.');
    if(!months.has(month))months.set(month,new Map());
    return months.get(month);
  }
  return {
    owners:cashbackOwners,demo:true,
    get categories(){const first=currentMonth();return [...new Set([first,shiftCashbackMonth(first,1)].flatMap(month=>[...rows(month).values()].flatMap(offers=>offers.map(offer=>offer.category))))];},
    async list(month){
      const rates=rows(month);
      return structuredClone(banks.map(card=>({...card,offers:rates.get(card.id)??[]})));
    },
    async save(month,card){
      const rates=rows(month),checked=validateCashbackCard(card,cashbackOwners);
      if(!checked.id)checked.id=String(++next);
      const {offers,...bank}=checked;
      const index=banks.findIndex(c=>c.id===bank.id);
      if(index===-1)banks.push(bank);else banks[index]=bank;
      rates.set(bank.id,offers);
      return structuredClone(checked);
    },
    async remove(month,id){
      rows(month);
      const index=banks.findIndex(c=>c.id===id);
      if(index!==-1)banks.splice(index,1);
      for(const rates of months.values())rates.delete(id);
    }
  };
}
