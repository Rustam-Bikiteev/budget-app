import {state,flash} from '../shared/core.js';
import {businessDate,initialPeriod,shiftPeriod} from '../shared/domain.mjs';
import {installCloseSprintCard} from '../ui/close-sprint.mjs';
export function installCloseSprintPreview(categories) {
  const current=initialPeriod(businessDate(),'cloud'),previous=shiftPeriod(current,-1);
  let closed=false, planKey=null;
  const card=installCloseSprintCard({categories:()=>categories,submit:async()=>{
    closed=true;card.hide();flash('Спринт закрыт · демо');
  }});
  const sample={book:2300,payments:[{id:1,title:'Коммунальные',amount:800}],pots:[{id:2,title:'Ремонт',amount:500}],destinations:[{id:1,title:'Подушка'}]};
  const render=()=>{
    const active=['year','month','half'].every(k=>state[k]===current[k]);
    if(!active||closed){if(!card.panel.hidden)card.hide();planKey=null;return;}
    const entries=state.entries.filter(e=>e.type==='planned').map(e=>({id:e.id,revision:e.revision??1,title:e.name,planned:e.planned,actual:e.actual}));
    const key=JSON.stringify(entries);
    if(card.panel.hidden||planKey!==key){planKey=key;card.show(previous,{...sample,planEntries:entries});}
  };
  render();return render;
}
