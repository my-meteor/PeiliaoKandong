import type { AnalysisPayload } from './local-analysis';
import type { AssessedNutritionTable } from '../shared/engine/index';
import type { IngredientNode } from '../shared/engine/types';

function field(value:unknown) {
  if (typeof value !== 'string') return '';
  const text=value.trim().replace(/\s+/g,' ');
  return text.length<=72 && !/https?:|[<>]|^(未知|无|未标注|未识别|不详|null|N\/A|[-—]+)$/i.test(text) ? text : '';
}

// 仅对配料表中确实列出的组合解释用途，不推断用量或生产工艺。
const groups = [
  {title:'甜味来源', pattern:/^(白砂糖|蔗糖|果葡糖浆|葡萄糖浆|葡萄糖|麦芽糖|果糖|冰糖|蜂蜜|红糖|绵白糖)$/,
    use:'可提供甜味。营养表中的糖包括原料自带的糖，不能直接当作添加糖的量。'},
  {title:'甜味剂', pattern:/^(安赛蜜|三氯蔗糖|阿斯巴甜|甜菊糖苷|赤藓糖醇|木糖醇)$/,
    use:'可增加甜味。仅凭这些配料无法判断产品是否无糖。'},
  {title:'酸味调节',pattern:/^(柠檬酸|柠檬酸钠|苹果酸|乳酸)$/,use:'可调节酸度，影响入口时的酸味。'},
  {title:'咸味与鲜味',pattern:/^(食用盐|食盐|酱油|味精|谷氨酸钠|生抽)$/,use:'可带来咸味或鲜味，也会提供钠。'},
  {title:'油脂来源',pattern:/^(植物油|食用植物油|棕榈油|大豆油|菜籽油|黄油|花生油|葵花籽油)$/,use:'可增加香气和润滑感，也会提供脂肪。'},
  {title:'口感',pattern:/^(果胶|黄原胶|卡拉胶|瓜尔胶|琼脂)$/,use:'可增加稠度，帮助维持均匀的质地。'},
];

export function buildHighlights(payload:AnalysisPayload, table:AssessedNutritionTable, checks:{name:string}[], nodes:IngredientNode[]) {
  const p=payload.product;
  const title=field(p?.productName) || field(p?.category);
  const meta=[field(p?.brand),field(p?.category),field(p?.netWeight)]
    .filter((value,i,all)=>value && !title.includes(value) && all.indexOf(value)===i).join(' · ');
  const usable=nodes.filter(n=>n.role==='ingredient' && !n.needsReview &&
    !/品名|产品名称|中国$|公司|商标|品牌|生产商|委托方|净含量|饮料$|配料[:：]/.test(n.name) &&
    !checks.some(c=>c.name===n.name) && n.name.length<=24);
  const first=usable.filter(n=>n.depth===0).slice(0,3).map(n=>n.name);
  let summary=first.length ? '配料包括'+first.join('、')+(usable.length>first.length?'等。':'。') : '';
  const notes:{title:string;names:string;use:string}[]=[];
  for (const group of groups) {
    const names=Array.from(new Set(usable.map(n=>n.name).filter(name=>group.pattern.test(name))));
    if (!names.length) continue;
    const paired=names.includes('柠檬酸') && names.includes('柠檬酸钠');
    notes.push({title:group.title,names:names.join('、'),use:paired
      ? '柠檬酸提供酸味，柠檬酸钠可帮助稳定酸度。' : group.use});
    if (notes.length===3) break;
  }
  const sugars=first.filter(name=>groups[0].pattern.test(name));
  if (sugars.length && first[0]==='水' && payload.parse.nodes[0]?.name==='水') {
    summary='水排在配料表首位，'+sugars.join('和')+'都可提供甜味。';
    if (sugars.length===1) summary=summary.replace('都可提供甜味','可提供甜味');
  }
  const claim=field(p?.claim).replace(/。$/,'');
  if(claim && !/建议|推荐|购买/.test(claim)) summary+='包装标注'+claim+'。';
  const facts:{name:string;value:string}[]=[];
  if (table.found && table.basis) {
    for (const name of ['糖','钠','脂肪']) {
      const row=table.rows.find(r=>r.name===name);
      if (row && row.assessment.level!=='pending' && row.value!==null && row.unit) {
        facts.push({name,value:row.displayValue});
      }
    }
  }
  return {title,meta,summary,notes,facts};
}
