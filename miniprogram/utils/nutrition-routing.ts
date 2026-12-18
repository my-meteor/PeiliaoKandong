import type { NutritionTable } from '../shared/engine/index';
import { knownNutritionName } from '../shared/engine/nutrition-schema';

export function hasCoreGaps(table:NutritionTable):boolean {
  const core=['能量','蛋白质','脂肪','碳水化合物','钠'];
  const present=core.filter(name=>table.rows.some(row=>row.name===name && row.value!==null));
  return table.rows.length>=4 && present.length>=2 && present.length<core.length;
}

export function needsTableOcr(table:NutritionTable, text:string, nutritionOnly:boolean):boolean {
  const names = new Set(text.split(/\r?\n/).map(knownNutritionName).filter(Boolean));
  if (!nutritionOnly && !table.found && names.size < 2 &&
      !/营养成分表|營養成分表|nutrition facts|NRV/i.test(text)) return false;
  if (hasCoreGaps(table) || !table.basis || table.rows.length < 2 || names.size > table.rows.length) return true;
  if (table.rows.every(row=>row.nrv === null)) return true;
  return table.rows.some(row=>row.needsReview || row.value === null || (row.confidence ?? 0) < 80);
}
