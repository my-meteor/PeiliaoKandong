import type { NutritionTable } from '../shared/engine/index';
import { knownNutritionName } from '../shared/engine/nutrition-schema';

export function needsTableOcr(table:NutritionTable, text:string, nutritionOnly:boolean):boolean {
  const names = new Set(text.split(/\r?\n/).map(knownNutritionName).filter(Boolean));
  if (!nutritionOnly && !table.found && names.size < 2 &&
      !/营养成分表|營養成分表|nutrition facts|NRV/i.test(text)) return false;
  if (!table.basis || table.rows.length < 2 || names.size > table.rows.length) return true;
  if (table.rows.every(row=>row.nrv === null)) return true;
  return table.rows.some(row=>row.needsReview || row.value === null || (row.confidence ?? 0) < 80);
}
