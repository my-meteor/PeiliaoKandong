import type { NutritionRow, NutritionTable } from '../shared/engine/index';
import { labelQuantity, isNrvHeader, nutritionBasis } from '../shared/engine/nutrition-schema';

// 仅用于排查明显的错列、漏小数点。绝不从 NRV 反推或覆盖包装值。
const refs:Record<string,[string,number]>={
  能量:['千焦',8400],蛋白质:['克',60],脂肪:['克',60],碳水化合物:['克',300],
  饱和脂肪:['克',20],钠:['毫克',2000],维生素C:['毫克',100],膳食纤维:['克',25],
};
const canonical=(s:string)=>s.replace(/^[—–-]+|\s/g,'').replace(/[（(].*$/,'').replace(/^总糖$/,'糖').replace(/^饱和脂肪酸$/,'饱和脂肪');
export function nrvMismatch(name:string,unit:string,value:number,nrv:number|null) {
  const ref=refs[canonical(name)];
  if(!ref || ref[0]!==unit || nrv==null) return false;
  const expected=value*100/ref[1];
  return Math.abs(nrv-expected)>Math.max(1.5,expected*0.15);
}

export function readingUnit(row:NutritionRow) {
  const name=canonical(row.name);
  if(name==='能量' && /^(千卡|大卡)$/.test(row.unit)) return row.unit;
  return refs[name]?.[0] || row.unit || (/^(糖|反式脂肪酸?)$/.test(name)?'克':'');
}

function issue(table:NutritionTable,row:NutritionRow) {
  const name=canonical(row.name);
  if(row.value==null || row.qualifier) return '';
  const mass=/^每(?:份[（(])?([\d.]+)(克|千克|kg|g)[）)]?$/i.exec(table.basis.replace(/\s/g,''));
  const grams=mass && Number(mass[1])*(/千克|kg/i.test(mass[2])?1000:1);
  if(grams && ((row.unit==='克' && row.value>grams) || (row.unit==='毫克' && row.value>grams*1000)))
    return '含量超过标示重量，请核对单位和小数点。';
  if(!row.userConfirmed && (table.columnLabels?.length||0)<=2 && nrvMismatch(name,row.unit,row.value,row.nrv))
    return '含量与 NRV% 差异较大，请核对小数点和百分比。';
  for(const [part,total] of [['糖','碳水化合物'],['饱和脂肪','脂肪']]){
    if(name!==part && name!==total) continue;
    const a=table.rows.find(r=>canonical(r.name)===part);
    const b=table.rows.find(r=>canonical(r.name)===total);
    if(a?.value!=null && b?.value!=null && a.unit===b.unit && !a.qualifier && !b.qualifier && a.value>b.value+0.1)
      return part+'超过'+total+'，请核对两行。';
  }
  return '';
}

export function checkReadings(table:NutritionTable):NutritionTable {
  return {...table,rows:table.rows.map(row=>{
    const reason=issue(table,row);
    return reason?{...row,checkReason:reason,needsReview:true,previewOnly:false}:row;
  })};
}

export function editReading(table:NutritionTable,index:number,amount:string,percent:string):NutritionTable {
  const row=table.rows[index];
  if(!row) throw new Error('项目已变更，请重新选择');
  const numeric=amount.trim().replace(/[。．]/g,'.').replace(/^\.(?=\d)/,'0.').replace(/\.$/,'');
  const input=/^\d+(?:\.\d+)?$/.test(numeric)?numeric+readingUnit(row):numeric;
  const q=labelQuantity(input);
  if(!q || !Number.isFinite(q.value) || q.qualifier || !/^\d+(?:\.\d+)?\s*[^\d\s]/.test(input))
    throw new Error(readingUnit(row)?'请输入含量，例如 7.5':'请填写含量和单位，例如 7.5毫克');
  const name=canonical(row.name);
  const expected=refs[name]?.[0] || (name==='糖'?'克':'');
  if(expected && q.unit!==expected && !(name==='能量' && /千卡|大卡/.test(q.unit)))
    throw new Error('请按'+expected+'填写'+name);
  if(name!=='能量' && /千焦|千卡|大卡/.test(q.unit)) throw new Error('请核对含量单位');
  const p=percent.trim().replace(/[%％]$/,'');
  if((p && !/^\d+(\.\d+)?$/.test(p)) || !Number.isFinite(Number(p)) || (!p && percent.trim()))
    throw new Error('百分比只填数字，也可以留空');
  const labels=table.columnLabels||[];
  let col=labels.findIndex(s=>nutritionBasis(s));
  if(col<0) col=labels.findIndex(s=>!isNrvHeader(s));
  if(col<0) col=0;
  const nrvCol=labels.findIndex((s,i)=>i>col && isNrvHeader(s));
  const nrvIndex=nrvCol>=0?nrvCol:labels.findIndex(isNrvHeader);
  const displayCells=row.displayCells?.slice();
  const displayValue=q.text,displayNrv=p?p+'%':'-';
  if(displayCells){
    displayCells[col]=displayValue;
    if(nrvIndex>=0) displayCells[nrvIndex]=displayNrv;
  }
  const edited:NutritionRow={...row,value:q.value,unit:q.unit,qualifier:'',displayValue,displayNrv,
    nrv:p?Number(p):null,displayCells,userConfirmed:true,needsReview:false,previewOnly:false,checkReason:''};
  const rows=table.rows.map((r,i)=>i===index?edited:r);
  const next={...table,rows,needsReview:table.rows.some(r=>r.needsReview)?rows.some(r=>r.needsReview):table.needsReview};
  const reason=issue(next,edited);
  if(reason) throw new Error(reason);
  return next;
}
