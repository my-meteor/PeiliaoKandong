/** 词表用于辅助定位；结构化表格中的新项目不受词表限制。 */
export const NUTRITION_LABELS = [
  '能量', '热量', '蛋白质', '总脂肪', '饱和脂肪酸', '饱和脂肪', '反式脂肪酸', '反式脂肪',
  '单不饱和脂肪酸', '多不饱和脂肪酸', '脂肪', '碳水化合物', '总碳水化合物',
  '膳食纤维', '总糖', '添加糖', '乳糖', '糖醇', '糖', '胆固醇', '钠', '盐',
  '维生素B12', '维生素B6', '维生素B2', '维生素B1', '维生素A', '维生素C',
  '维生素D', '维生素E', '维生素K', '烟酸', '叶酸', '泛酸', '生物素', '胆碱',
  '钙', '铁', '锌', '镁', '钾', '磷', '碘', '硒', '铜', '锰',
  'Energy', 'Calories', 'Protein', 'Total Fat', 'Saturated Fat', 'Trans Fat',
  'Total Carbohydrate', 'Carbohydrate', 'Dietary Fiber', 'Total Sugars', 'Sugars',
  'Sodium', 'Salt', 'Calcium', 'Iron', 'Vitamin A', 'Vitamin C', 'Vitamin D',
].sort((a, b) => b.length - a.length);

export const normalizeNutritionText = (text: string): string => String(text || '').normalize('NFKC')
  .replace(/\r\n?/g, '\n').replace(/％/g, '%').replace(/<=/g,'≤').replace(/>=/g,'≥').trim();

export function nutritionBasis(text: string): string {
  const normalized = normalizeNutritionText(text);
  const match = normalized.match(/(?:每\s*|per\s*)(\d+(?:\.\d+)?\s*(?:毫升|千克|克|ml|kg|g)|份(?:\s*[(（][^\n)）]+[)）])?|包装|袋|瓶|盒|serving(?:\s*\([^\n)]+\))?)/i);
  if (match) {
    let basis = match[1].replace(/\s+/g, '');
    basis = basis.replace(/ml$/i, '毫升').replace(/kg$/i, '千克').replace(/g$/i, '克');
    if (/^serving/i.test(basis)) basis = basis.replace(/^serving/i, '份');
    return '每' + basis;
  }
  // 有些表头仅写 100g / 100mL，基准仍来自标签文字。
  const bare = normalized.match(/^\s*(\d+(?:\.\d+)?)\s*(g|ml|克|毫升)\s*$/i);
  return bare ? `每${bare[1]}${/ml|毫升/i.test(bare[2]) ? '毫升' : '克'}` : '';
}

export function cleanNutritionName(text: string): string {
  return normalizeNutritionText(text).replace(/^[\s—–一\-•·]+/, '').replace(/[：:]$/, '').trim();
}

export function knownNutritionName(text: string): string | null {
  const name = cleanNutritionName(text).replace(/\s*\([^()]+\)$/, '').trim();
  return NUTRITION_LABELS.find((label) => name.toLowerCase() === label.toLowerCase()) || null;
}

/** 仅接受明确写出的单位；计量基准“每100克”不能用作含量单位。 */
export function declaredNutritionUnit(text: string): string {
  const input = normalizeNutritionText(text);
  const parenthesized = input.match(/\(([^()]+)\)\s*$/);
  const unit = parenthesized?.[1] || input;
  return labelQuantity(`1${unit}`)?.unit || '';
}

export function isNutritionLabel(text: string, allowUnknown = false): boolean {
  const name = cleanNutritionName(text);
  if (knownNutritionName(name)) return true;
  return allowUnknown && name.length <= 40 && /[\p{L}]/u.test(name) &&
    !/营养|營養|nutrition|项目|含量|参考|百分比|每|per\b|NRV|DV|配料|生产|日期|保质|贮存|储存|地址|电话|净含量|说明|提示/i.test(name) &&
    !/[<>≤≥%:：]/.test(name) && !/^\d/.test(name);
}

export interface LabelQuantity { value: number; unit: string; qualifier: string; text: string }
export function labelQuantity(text: string): LabelQuantity | null {
  const input = normalizeNutritionText(text).replace(/(\d)\s+(?=\.\d)/g,'$1');
  // 只消除相互一致的双语单位；括号缺右半边时也必须有完整英文单位。
  const single=input.replace(/(\d)\s*(千焦|千卡|毫克|微克|克)\s*\(\s*(kJ|kcal|mg|[μµu]g|g)\s*\)?$/i,
    (all,digit:string,cn:string,en:string)=>{
      const units:Record<string,string>={kj:'千焦',kcal:'千卡',mg:'毫克',g:'克',ug:'微克'};
      return units[en.toLowerCase().replace(/[μµ]/,'u')]===cn?digit+cn:all;
    });
  const hit = single.match(/^([<>≤≥≈~]?)\s*(\d+(?:\.\d+)?|\.\d+)\s*(千焦|千卡|大卡|千克|毫克|微克|克|kcal|kj|kg|mg|mcg|[μµu]g|g|IU|国际单位)([\s·\-]*(?:RAE|RE|NE|DFE|[αa]?[\s\-]*TE))?$/i);
  if (!hit || !Number.isFinite(Number(hit[2]))) return null;
  const unitKey = hit[3].toLowerCase();
  const unit = ({kj:'千焦',kcal:'千卡',g:'克',mg:'毫克',mcg:'微克',ug:'微克','μg':'微克','µg':'微克',kg:'千克'} as Record<string,string>)[unitKey] || hit[3];
  return { value: Number(hit[2]), unit: unit + (hit[4] || '').replace(/\s/g,''), qualifier: hit[1], text: input.replace(/\s+/g,'') };
}

export function isNrvHeader(text: string): boolean {
  return /NRV|%\s*DV|DV\s*%|参考值|參考值|daily\s*value/i.test(normalizeNutritionText(text));
}
