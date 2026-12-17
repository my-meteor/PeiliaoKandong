import { inferForm } from './food-form';
import type { AssessedNutritionTable } from '../shared/engine/index';

// 自定义 v1。参考英国 NPM 2004/05 表格的分档思路，非官方分值。
// https://assets.publishing.service.gov.uk/media/695e87982a4a53b73d513855/NutrientProfilingModel_2004_2005_TechnicalGuidance.pdf
const metrics = [
  {name:'能量',unit:'千焦',step:335,weight:-2,limit:10},
  {name:'糖',unit:'克',step:4.5,weight:-2,limit:10},
  {name:'饱和脂肪',unit:'克',step:1,weight:-2,limit:10},
  {name:'钠',unit:'毫克',step:90,weight:-2,limit:10},
  {name:'蛋白质',unit:'克',step:1.6,weight:2,limit:5},
  {name:'膳食纤维',unit:'克',step:0.9,weight:2,limit:5},
];
const key=(s:string)=>s.replace(/^[—–-]+|\s/g,'').replace(/[(（](克|毫克|千焦|g|mg|kJ)[)）]$/i,'').replace(/^饱和脂肪酸$/,'饱和脂肪').replace(/^总糖$/,'糖');

export function foodScore(table:AssessedNutritionTable,category='',standard='GB28050-2011',context=inferForm(table.basis,{category})) {
  const empty=(reason:string)=>({ready:false,reason,value:'',basis:'',missing:'',parts:[] as {name:string;amount:string;points:string;rule:string}[]});
  if(!table.found) return empty('需要完整的营养成分表');
  if(/婴幼儿|婴儿|特殊医学|特医|保健食品|特殊膳食|酒类|白酒|啤酒|葡萄酒/.test(category)) return empty('该食品类别不适用');
  if(standard==='GB28050-2025') return empty('当前标准暂不支持评分');
  if(!context.basis) return empty('缺少明确的重量或容量基准');
  if(context.conflict || context.form==='unknown')return empty('食品形态和计量基准无法确定，暂不评分');
  const factor=100/context.basis.amount;
  const volume=context.form==='liquid';
  const basis=volume?'每100毫升':'每100克';
  let score=80,known=0;
  const missing:string[]=[];
  const parts=metrics.map(m=>{
    const rows=table.rows.filter(r=>key(r.name)===m.name);
    const row=rows[0];
    const rule='每超过 '+m.step+m.unit+' 的一个整倍数'+(m.weight>0?'加':'减')+' 2 分，最多 '+m.limit*2+' 分';
    const value=row?.value==null?NaN:row.value*factor;
    if(rows.length!==1 || row.needsReview || row.qualifier || row.unit!==m.unit ||
       !Number.isFinite(value) || value<0 || (!volume && m.unit==='克' && value>100) ||
       (row.assessment.level==='pending' && !/食品形态|固体\/液体|反式脂肪|可靠.*能量值/.test(row.assessment.detail))) {
      missing.push(m.name);
      return {name:m.name,amount:row?'待核对':'未标出',points:'—',rule};
    }
    const points=m.weight*Math.min(m.limit,Math.max(0,Math.ceil(value/m.step-1e-10)-1));
    score+=points;
    known++;
    return {name:m.name,amount:Number(value.toFixed(3))+m.unit,points:(points>0?'+':'')+points,rule};
  });
  if(known<3 || missing.includes('能量') || missing.includes('钠')) return empty('需核对能量、钠及至少一项其他评分数据');
  return {ready:true,reason:'',value:String(score),basis,missing:missing.join('、'),parts};
}
