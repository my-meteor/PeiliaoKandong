import { readBasis } from '../shared/engine/nutrition-assessment';
import type { AssessedNutritionTable } from '../shared/engine/index';

export type Portion = 'label'|'whole'|'half'|'custom';
export interface PortionInput { mode:Portion; net:string; custom:string; edited:boolean }

// 只接受确定的计量值，不推测密度或每个包装的规格。
function measure(text:string) {
  const hit=text.normalize('NFKC').trim().match(/^(\d+(?:\.\d+)?)\s*(毫升|ml|升|l|千克|公斤|kg|克|g)$/i);
  if(!hit) return null;
  const unit=/^(毫升|ml|升|l)$/i.test(hit[2])?'毫升':'克';
  const value=Number(hit[1])*(/^(千克|公斤|kg|升|l)$/i.test(hit[2])?1000:1);
  return value>0 && Number.isFinite(value)?{unit,value}:null;
}

function basisOf(text:string){
  const basis=readBasis(text);
  return basis && {unit:basis.kind==='volume'?'毫升':'克',value:basis.amount};
}

function numberText(value:number){
  if(value===0) return '0';
  if(value<0.001) return '<0.001';
  return String(Number(Number(value.toPrecision(12)).toFixed(3)));
}

export function initialPortion(table:AssessedNutritionTable,weight=''):PortionInput {
  const text=String(weight||'').normalize('NFKC').replace(/^\s*净含量\s*:?\s*/, '').trim();
  const multi=text.match(/^(.+?)\s*[×xX*]\s*([1-9]\d{0,3})\s*(?:袋|包|瓶|盒|罐)?$/);
  const net=measure(multi?multi[1]:text);
  const basis=basisOf(table.basis);
  return {mode:'label',custom:'',edited:false,
    net:net && basis?.unit===net.unit?String(Number((net.value*(multi?Number(multi[2]):1)).toPrecision(12))):''};
}

export function intakeFor(table:AssessedNutritionTable,input:PortionInput){
  const basis=basisOf(table.basis);
  const unit=basis?.unit || '';
  const {mode,net,custom}=input;
  const read=(s:string)=>/^\d+(\.\d+)?$/.test(s) && Number.isFinite(+s) && +s>0?+s:0;
  const pack=read(net);
  const quantity=mode==='custom'?read(custom):mode==='half'?pack/2:pack;
  const caption=mode==='custom'?'食用量':mode==='half'?'半包':'整包';
  const error=!basis?'未识别到明确的重量或容量基准。':!quantity?
    (mode==='custom'?'食用量未确定。':'净含量缺失或单位不匹配，整包用量未确定。'):'';
  const rows=table.rows.map((row,index)=>{
    // 分级没有相应标准不妨碍算术换算。识别存疑、单位冲突和多列矛盾仍拦截。
    const valid=row.scalable && !row.needsReview && !row.checkReason;
    const scaled=valid && row.value!=null && basis && quantity?row.value*quantity/basis.value:NaN;
    return {index,name:row.name,original:row.displayValue,
      value:Number.isFinite(scaled)?numberText(scaled)+row.unit:'—'};
  });
  const facts=rows.filter(r=>r.value!=='—' && /^(能量|糖|总糖|钠|蛋白质|脂肪)$/.test(r.name));
  const selected=['能量','糖','总糖','蛋白质','钠','脂肪'].map(n=>facts.find(r=>r.name===n))
    .filter(Boolean).slice(0,2).map(r=>r!.name+r!.value);
  const amount=quantity?numberText(quantity)+unit:'';
  const source=mode==='custom'?'按食用量':input.edited?'按手填净含量折算，'+caption:caption;
  const summary=!error && selected.length?source+amount+'，'+selected.join('、')+'（估算）。':'';
  const formula=basis?'标签含量 × '+amount+' ÷ '+numberText(basis.value)+unit:'';
  return {unit,rows,amount,caption,error,summary,formula,hasBasis:!!basis,partial:rows.some(r=>r.value==='—')};
}
