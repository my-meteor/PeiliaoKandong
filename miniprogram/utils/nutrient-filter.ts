import { cleanNutritionName, NUTRITION_LABELS } from '../shared/engine/nutrition-schema';
import type { NutritionTable } from '../shared/engine/index';

// 仅匹配完整项目名，避免把“低糖”“蛋白质饮料”等宣传或品类文字当成营养项。
const compact = (s:string) => s.replace(/\s/g,'').toLowerCase();
const names = new Set([...NUTRITION_LABELS,
  'DHA','EPA','ARA','AA','DPA','ALA','牛磺酸','叶黄素','亚油酸','α-亚麻酸','亚麻酸',
  '二十二碳六烯酸','二十碳五烯酸','花生四烯酸','不饱和脂肪酸','总脂肪酸',
  '可溶性膳食纤维','不溶性膳食纤维','水溶性膳食纤维','低聚果糖','低聚半乳糖',
  '果糖','蔗糖','葡萄糖','麦芽糖','淀粉','糖类','总糖醇','碳水','氯','铬','钼','氟',
  'β-胡萝卜素','胡萝卜素','硫胺素','核黄素','尼克酸','肌醇','左旋肉碱','赖氨酸',
  'Fat','Sugar','Fiber','Fibre','Dietary fibre','Added sugars','Cholesterol','Potassium',
  'Magnesium','Zinc','Phosphorus','Saturates','Saturated fatty acids','Trans fatty acids'
].map(compact));

export function nutrientRow(row:{name:string}):boolean {
  const name=compact(cleanNutritionName(row?.name)).replace(/^其中[:\-—]*/,'')
    .replace(/\([^()]+\)$/,'').replace(/[＊*]+$/,'');
  return names.has(name) || /^(维生素|vitamin)([acdek]\d?|b\d{1,2})$/.test(name) ||
    /^(ω|omega|n)-?[36](系|系列)?(多不饱和)?脂肪酸$/.test(name) ||
    [...names].some(n=>/^[\u4e00-\u9fff]/.test(n) && name.startsWith(n) &&
      /^[a-z]+$/.test(name.slice(n.length)) && names.has(name.slice(n.length)));
}

export function nutrientTable(table:NutritionTable):NutritionTable {
  const rows=table.rows.filter(nutrientRow);
  if(rows.length===table.rows.length) return table;
  return {...table,rows,found:table.found && rows.length>0,rawText:rows.length?table.rawText:''};
}
