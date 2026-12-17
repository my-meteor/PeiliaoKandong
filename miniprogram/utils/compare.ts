import type { ResultView } from './local-analysis';
import { intakeFor } from './intake';

// 只在当前流程保留第一款的展示数据，不保存图片或识别记录。
let first: ReturnType<typeof snapshot> | null = null;

function snapshot(view:ResultView, name:string) {
  const table=view.nutrition;
  const scaled=intakeFor(table,{mode:'custom',custom:'100',net:'',edited:false});
  const nutrients=new Map<string,string>();
  table.rows.forEach((row,i)=>{
    const key=row.name.replace(/^[—–-]+|\s/g,'').replace(/^总糖$/,'糖').replace(/^饱和脂肪酸$/,'饱和脂肪');
    const value=scaled.hasBasis ? scaled.rows[i].value : row.displayValue;
    nutrients.set(key,nutrients.has(key) || row.qualifier || row.needsReview || row.checkReason ? '—' : value || '—');
  });
  const alerts=view.allergens.hits.map(hit=>hit.name+'（'+hit.groups+'）');
  if(view.allergens.statement) alerts.push(view.allergens.statement);
  return {
    name:name.trim() || view.highlights.title || '未识别品名',
    basis:scaled.unit?'每100'+scaled.unit:table.basis || '基准未知',
    unit:scaled.unit,form:view.foodContext.form, nutrients,
    score:view.score.ready?view.score.value+' 分':'—',
    missing:view.score.missing,
    names:Array.from(new Set(view.ingredientNames)),
    alerts:alerts.join('、') || '未识别到提示',
  };
}

export function beginComparison(view:ResultView,name:string){first=snapshot(view,name);}
export function clearComparison(){first=null;}

export function compareWithFirst(view:ResultView,name:string){
  if(!first)return null;
  const a=first,b=snapshot(view,name);
  const same=a.form!=='unknown' && a.form===b.form && !!a.unit && a.unit===b.unit;
  const keys=Array.from(new Set([...a.nutrients.keys(),...b.nutrients.keys()]));
  const rows=keys.map(key=>({name:key,a:a.nutrients.get(key)||'—',b:b.nutrients.get(key)||'—'}));
  const both=a.names.length>0 && b.names.length>0;
  const ingredients=both?[
    {label:'共同配料',text:a.names.filter(n=>b.names.includes(n)).join('、')},
    {label:'仅 A 识别到',text:a.names.filter(n=>!b.names.includes(n)).join('、')},
    {label:'仅 B 识别到',text:b.names.filter(n=>!a.names.includes(n)).join('、')},
  ]:[{label:'A 配料',text:a.names.join('、')},{label:'B 配料',text:b.names.join('、')}];
  return {
    titleA:a.name,titleB:b.name,alertsA:a.alerts,alertsB:b.alerts,
    scoreA:a.score,scoreB:b.score,showScore:same && a.score!=='—' && b.score!=='—' && a.missing===b.missing,
    basisA:a.basis,basisB:b.basis,same,rows,ingredients:ingredients.filter(item=>item.text),
  };
}
