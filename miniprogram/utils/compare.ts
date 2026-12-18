import type { ResultView } from './local-analysis';
import { intakeFor } from './intake';

import type { AnalysisPayload } from './local-analysis';

// 用一次性标识关联相机、识别、手动兜底和对比页，不依赖页面栈位置。
let serial=0;
let capture:{id:string;receive:(analysis:AnalysisPayload)=>string}|null=null;

export function startCapture(step:number,receive:(analysis:AnalysisPayload)=>string){
  const id=(['A','B','R'][step])+String(++serial);
  capture={id,receive};
  return id;
}

export function cancelCapture(id:string){
  if(capture?.id===id)capture=null;
}

export function captureRoute(path:string,id:string){
  return id?path+(path.includes('?')?'&':'?')+'pair='+encodeURIComponent(id):path;
}

export function returnToComparison(id:string,analysis:AnalysisPayload|null,onFail:()=>void){
  if(!id)return false;
  if(!analysis){onFail();return true;}
  const active=capture;
  const back=()=>wx.navigateBack({delta:1,fail:onFail});
  // 退页失败后重试只负责导航，同一识别结果不会写入两次。
  if(active?.id===id){
    capture=null;
    const next=active.receive(analysis);
    if(next){
      wx.redirectTo({url:next,fail:back});
      return true;
    }
  }
  back();
  return true;
}

const main=['能量','蛋白质','脂肪','糖','碳水化合物','钠'];
type Reading={text:string;amount:number|null;unit:string};
const missing:Reading={text:'未标注',amount:null,unit:''};
const pending:Reading={text:'待核对',amount:null,unit:''};

export function snapshot(view:ResultView,name:string){
  const table=view.nutrition;
  const scaled=intakeFor(table,{mode:'custom',custom:'100',net:'',edited:false});
  const nutrients=new Map<string,Reading>();
  table.rows.forEach((row,i)=>{
    const key=row.name.replace(/^[—–-]+|\s/g,'').replace(/^总糖$/,'糖').replace(/^饱和脂肪酸$/,'饱和脂肪');
    const text=scaled.hasBasis?scaled.rows[i].value:row.displayValue;
    const value=row.value;
    const basis=view.foodContext.basis;
    const amount=basis && value!=null ? value*100/basis.amount:null;
    const invalid=nutrients.has(key)||row.qualifier||row.needsReview||row.checkReason||text==='—'||!text;
    nutrients.set(key,invalid?pending:{text,amount,unit:row.unit});
  });
  const alerts=view.allergens.hits.map(hit=>hit.name+'（'+hit.groups+(hit.uncertain?'，待核对':'')+'）');
  if(view.allergens.statement)alerts.push(view.allergens.statement);
  return {
    name:name.trim()||view.highlights.title||'未识别品名',
    basis:scaled.unit?'每100'+scaled.unit:table.basis||'基准未知',
    unit:scaled.unit,form:view.foodContext.form,nutrients,
    score:view.score.ready?view.score.value:'',missing:view.score.missing,
    names:Array.from(new Set(view.ingredientNames)),
    allergens:new Set(view.allergens.hits.map(h=>h.name)),
    alerts:alerts.join('、')||'未识别到提示',
  };
}

export function compareFoods(a:ReturnType<typeof snapshot>,b:ReturnType<typeof snapshot>){
  const same=a.form!=='unknown' && a.form===b.form && !!a.unit && a.unit===b.unit;
  const keys=Array.from(new Set([...main,...a.nutrients.keys(),...b.nutrients.keys()]));
  const rows=keys.map(name=>{
    const left=a.nutrients.get(name)||missing,right=b.nutrients.get(name)||missing;
    const x=left.amount,y=right.amount;
    const valid=same && !!left.unit && left.unit===right.unit &&
      x!==null && y!==null && Number.isFinite(x) && Number.isFinite(y) && x>=0 && y>=0;
    const max=valid?Math.max(x,y):0;
    const delta=valid?Number((x-y).toFixed(3)):0;
    const difference=delta?(delta>0?'A 比 B 多 ':'B 比 A 多 ')+Math.abs(delta)+left.unit:'';
    return {name,a:left.text,b:right.text,valid,difference,
      widthA:valid && max?Number((100*x/max).toFixed(2)):0,
      widthB:valid && max?Number((100*y/max).toFixed(2)):0};
  });
  const both=a.names.length>0 && b.names.length>0;
  const common=a.names.filter(n=>b.names.includes(n));
  const ingredients=[
    {label:'共同配料',names:common,side:0},
    {label:both?'仅 A 识别到':'A 配料',names:a.names.filter(n=>!common.includes(n)),side:0},
    {label:both?'仅 B 识别到':'B 配料',names:b.names.filter(n=>!common.includes(n)),side:1},
  ].filter(group=>group.names.length).map(group=>({
    label:group.label,side:group.side,
    chips:group.names.map(name=>({name,alert:a.allergens.has(name)||b.allergens.has(name)}))
  }));
  const showScore=same && !!a.score && !!b.score && a.missing===b.missing;
  const facts=['糖','脂肪','钠','蛋白质','能量','碳水化合物']
    .map(n=>rows.find(r=>r.name===n)!).filter(r=>r.difference).slice(0,3);
  return {same,showScore,scoreGap:showScore?Math.abs(Number(a.score)-Number(b.score)):0,
    basisA:a.basis,basisB:b.basis,rows,facts,ingredients,shared:both?common.length:null,
    alertsA:a.alerts,alertsB:b.alerts};
}
