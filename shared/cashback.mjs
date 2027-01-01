// Calendar months are independent from budget sprints.
export const CASHBACK_CATEGORIES = ['Супермаркеты','АЗС','Кафе и рестораны','Аптеки','Такси','Общественный транспорт','Маркетплейсы','Одежда и обувь','Красота','Здоровье','Дом и ремонт','Электроника','Спорт','Развлечения','Кино','Книги','Путешествия','Отели','Авиабилеты','Ж/д билеты','Цветы','Зоотовары','Доставка еды','Подписки','Связь','Оплата ЖКХ','Авто и сервис','Все покупки'];
export const CASHBACK_BANKS = ['Т-Банк','Сбер','Альфа-Банк','ВТБ','Газпромбанк','Совкомбанк','Озон Банк','Яндекс Банк','МТС Банк','ПСБ','Россельхозбанк','Райффайзенбанк','Почта Банк','Уралсиб','Ак Барс'];
export function calendarMonth(date) {
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}`;
}
export function shiftCashbackMonth(month, delta) {
  const [y,m] = month.split('-').map(Number);
  return calendarMonth(new Date(y,m-1+delta,1,12));
}
export function monthLabel(month) {
  const [y,m] = month.split('-').map(Number);
  const label = new Intl.DateTimeFormat('ru-RU',{year:'numeric',month:'long'}).format(new Date(y,m-1,1,12));
  return label[0].toUpperCase()+label.slice(1).replace(/ г\.$/,'');
}
const clean = value => String(value??'').trim();
const normalized = value => clean(value).toLocaleLowerCase('ru-RU').replaceAll('ё','е');
// Rank prefixes first, then matches within a name; preserve canonical spelling.
export function cashbackCategorySuggestions(values,query,excluded=[]) {
  const used=new Set(excluded.map(normalized)),seen=new Set(),needle=normalized(query);
  const matches=[];
  for(const name of values){
    const key=normalized(name);
    if(!key||used.has(key)||seen.has(key)||!key.includes(needle))continue;
    seen.add(key);matches.push({name,rank:key===needle?0:key.startsWith(needle)?1:2});
  }
  return matches.sort((a,b)=>a.rank-b.rank).map(x=>x.name);
}
export function validateCashbackCard(card, owners) {
  const bank=clean(card.bank), label=clean(card.label);
  if(!bank||bank.length>80||label.length>60||!owners.some(owner=>owner.id===card.owner)) throw new Error('Выберите владельца и банк.');
  const seen=new Set();
  const offers=card.offers.map(offer=>{
    const category=clean(offer.category), rate=Number(offer.rate), note=clean(offer.note);
    if(!category||category.length>80||clean(offer.rate)===''||!Number.isFinite(rate)||rate<0.1||rate>100||Math.abs(rate*100-Math.round(rate*100))>1e-8||note.length>240)throw new Error('Заполните категорию и процент от 0,1 до 100.');
    const key=normalized(category);
    if(seen.has(key))throw new Error('Категории в одной карте не должны повторяться.');
    seen.add(key);
    return {category,rate,note};
  });
  return {id:card.id,owner:card.owner,bank,label,offers};
}
export function groupCashback(cards) {
  const groups=new Map();
  for(const card of cards)for(const offer of card.offers){
    const key=normalized(offer.category);
    if(!groups.has(key)) groups.set(key,{category:offer.category,offers:[]});
    groups.get(key).offers.push({...offer,bank:card.bank,label:card.label,owner:card.owner});
  }
  const order = new Map(CASHBACK_CATEGORIES.map((category,index)=>[normalized(category),index]));
  return [...groups.values()].sort((a,b)=>(order.get(normalized(a.category))??99)-(order.get(normalized(b.category))??99)||a.category.localeCompare(b.category,'ru')).map(group=>{
    group.offers.sort((a,b)=>b.rate-a.rate||a.bank.localeCompare(b.bank,'ru'));
    return {...group,best:group.offers[0].rate};
  });
}
