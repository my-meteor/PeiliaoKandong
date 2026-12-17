import type { NutritionRow, NutritionTable } from './nutrition';
import { cleanNutritionName, declaredNutritionUnit, labelQuantity, normalizeNutritionText, nutritionBasis } from './nutrition-schema';

export type NutritionLevel = 'high' | 'low' | 'ungraded' | 'pending';
export type FoodForm = 'unknown' | 'solid' | 'liquid';
export interface NutritionAssessmentOptions {
  foodForm?: FoodForm;
  formConflict?: boolean;
  inputMode?: 'manual' | 'ocr' | 'model';
  standard?: 'GB28050-2011' | 'GB28050-2025';
}
export interface NutritionAssessment {
  level: NutritionLevel;
  label: string;
  detail: string;
  basis: string;
  rule: string;
}
export interface AssessedNutritionRow extends NutritionRow { assessment: NutritionAssessment; scalable:boolean; formReason?:string; reference?: {label:string;tone:string;detail:string} }
export interface AssessedNutritionTable extends NutritionTable { rows: AssessedNutritionRow[] }
type Reference = NonNullable<AssessedNutritionRow['reference']>;

export const NUTRITION_ASSESSMENT_SOURCE = {
  id: 'GB28050-2011',
  title: '食品安全国家标准 预包装食品营养标签通则',
  issuer: '中华人民共和国卫生部（国家卫生健康委员会网站提供原文）',
  sections: '附录C 表C.1（含量声称）；附录A 表A.1（NRV）；表1脚注b（零界限值）',
  url: 'https://www.nhc.gov.cn/ewebeditor/uploadfile/2013/02/20130204161215710.pdf',
  calculationSource: '《预包装食品营养标签通则》问答（修订版），第二十三条：蛋白质17、脂肪37千焦/克。',
  calculationUrl: 'https://amr.hanzhong.gov.cn/hzsjgj/aqbz/201808/9837c0154f0847619dcece2549f30624/files/%E9%97%AE%E7%AD%94.pdf',
  note: '高、低表示标签值达到相应含量声称门槛；未分级不表示中等。普通预包装食品适用，不用于保健食品或特殊膳食食品，也不评价整体健康程度。',
  transition: 'GB 28050—2025于2027年3月16日实施。本功能采用2011版；若包装已采用2025版，请选择2025版，暂不套用旧版判断。',
};

interface Basis { amount: number; kind: 'mass' | 'volume'; text: string }
export function readBasis(text: string): Basis | null {
  const normalized = normalizeNutritionText(text);
  // 拒绝两个基准挤在同一个表头，或缺乏份量的“每份”。
  const matches = [...normalized.matchAll(/(\d+(?:\.\d+)?)\s*(千克|毫升|克|kg|ml|g)/gi)];
  // 中文单位后接中文不能用单词边界；先用完整基准，再识别括号中的明确份量。
  const basis = nutritionBasis(normalized);
  const amounts = [...basis.matchAll(/(\d+(?:\.\d+)?)\s*(千克|毫升|克|kg|ml|g)/gi)];
  if (amounts.length !== 1 || matches.length > 1 || /每[^\n]*每/.test(normalized)) return null;
  const hit = amounts[0];
  const amount = Number(hit[1]) * (/千克|kg/i.test(hit[2]) ? 1000 : 1);
  if (!(amount > 0) || !Number.isFinite(amount)) return null;
  return { amount, kind: /毫升|ml/i.test(hit[2]) ? 'volume' : 'mass', text: basis };
}

function nutrientKey(name: string): string {
  const cleaned = cleanNutritionName(name).replace(/\s*\([^()]+\)$/, '').replace(/\s+/g, '').toLowerCase();
  const aliases: Record<string, string> = {
    热量:'能量',energy:'能量',calories:'能量',protein:'蛋白质',总脂肪:'脂肪',totalfat:'脂肪',fat:'脂肪',
    总碳水化合物:'碳水化合物',碳水:'碳水化合物',carbohydrate:'碳水化合物',totalcarbohydrate:'碳水化合物',
    sugar:'糖',saturates:'饱和脂肪',fiber:'膳食纤维',dietaryfibre:'膳食纤维',
    饱和脂肪酸:'饱和脂肪',saturatedfat:'饱和脂肪',反式脂肪酸:'反式脂肪',transfat:'反式脂肪',
    总糖:'糖',totalsugars:'糖',sugars:'糖',sodium:'钠',dietaryfiber:'膳食纤维',calcium:'钙',iron:'铁',
    vitamina:'维生素a',vitaminc:'维生素c',vitamind:'维生素d',
  };
  return aliases[cleaned] || cleaned;
}

interface Amount { value: number; unit: string }
function amountOf(row: NutritionRow): Amount | null {
  if (row.value === null || !Number.isFinite(row.value) || row.value < 0 || row.qualifier ||
      /^[<>≤≥≈~]/.test(normalizeNutritionText(row.displayValue))) return null;
  const amount = labelQuantity(`${row.value}${row.unit}`);
  return amount && !amount.qualifier ? { value: amount.value, unit: amount.unit } : null;
}
function convert(amount: Amount, unit: string): number | null {
  if (amount.unit === unit) return amount.value;
  const mass: Record<string, number> = { 千克:1000,克:1,毫克:0.001,微克:0.000001 };
  if (mass[amount.unit] && mass[unit]) return amount.value * mass[amount.unit] / mass[unit];
  if (unit === '千焦' && /千卡|大卡/.test(amount.unit)) return amount.value * 4.184;
  return null; // 不把IU、RAE或不明维生素当量猜成质量。
}
const le = (a: number,b: number) => a <= b + Math.max(1,Math.abs(b))*1e-12;
const ge = (a: number,b: number) => a >= b - Math.max(1,Math.abs(b))*1e-12;

function uncertain(table: NutritionTable, row: NutritionRow, options: NutritionAssessmentOptions): string {
  if (!table.found) return '没有可判断的营养表。';
  if (row.checkReason) return row.checkReason;
  if (row.userConfirmed) return amountOf(row) ? '' : '数值或单位待核对。';
  if (table.reviewReason && (/超时|未成功/.test(table.reviewReason) ||
    (!table.localizedConflict && /差异|冲突/.test(table.reviewReason)))) return '本次识别有分歧或已降级，原文待核对。';
  if (table.needsReview && !table.rows.some(item => item.needsReview)) return '营养表整体待核对，暂不判断。';
  if (row.needsReview) return '此行识别待核对，暂不判断。';
  if (row.confidence !== undefined && (!Number.isFinite(row.confidence) || row.confidence < 80 || row.confidence > 100)) return '此行识别置信信息不足，暂不判断。';
  if (options.inputMode === 'ocr' && row.confidence === undefined) return '缺少此行的识别置信信息，暂不判断。';
  if (!amountOf(row)) return '数值、单位缺失或带限定符，暂不判断。';
  return '';
}

/** 只作标签含量门槛比对。未达门槛绝不自动输出“中”或反向的“高/低”。 */
export function assessNutrition(table: NutritionTable, options: NutritionAssessmentOptions = {},
  displayEstimates?: Array<Reference | undefined>): AssessedNutritionTable {
  const basis = readBasis(table.basis);
  const basisLabel = basis ? `每100${basis.kind === 'mass' ? '克' : '毫升'}` : '';
  const primaryIndex = table.columnLabels?.findIndex(label => nutritionBasis(label)) ?? -1;
  const formMatches = Boolean(basis && ((options.foodForm === 'solid' && basis.kind === 'mass') ||
    (options.foodForm === 'liquid' && basis.kind === 'volume')));

  function dataIssue(row: NutritionRow): string {
    const issue = uncertain(table,row,options);
    if (issue) return issue;
    if (!basis) return '未识别到明确计量基准或每份的重量/容量，暂不判断。';
    // 其他含量列换算后如与主列矛盾，也不能仅凭主列判断。
    const primary = amountOf(row)!;
    if (row.displayCells && table.columnLabels) {
      for (let i=0; i<table.columnLabels.length; i++) {
        const otherBasis = readBasis(table.columnLabels[i]);
        if (!otherBasis || otherBasis.kind !== basis.kind) continue;
        const text = row.displayCells[i] || '';
        const other = labelQuantity(text) || labelQuantity(`${text}${declaredNutritionUnit(row.name)||declaredNutritionUnit(table.columnLabels[i])}`);
        if (!other || other.qualifier) return '含量列有缺失或歧义，暂不判断。';
        const value = convert(other, primary.unit);
        if (value === null) return '多个含量列的单位无法对应，暂不判断。';
        const a = primary.value / basis.amount, b = value / otherBasis.amount;
        // 各列独立修约允许小幅差异；较大分歧先不判断，不选择更有利的列。
        if (Math.abs(a-b) > Math.max(Math.abs(a),Math.abs(b))*0.02 + 1e-12) return '不同计量列的数值不一致，数据待核对。';
      }
      if (primaryIndex >= 0) {
        const selectedBasis = readBasis(table.columnLabels[primaryIndex]);
        if (!selectedBasis || selectedBasis.kind !== basis.kind || selectedBasis.amount !== basis.amount) return '主含量列与计量基准不一致，暂不判断。';
      }
    }
    return '';
  }
  function per100(row: NutritionRow,unit: string): number | null {
    if (!basis || dataIssue(row)) return null;
    const value = convert(amountOf(row)!,unit);
    return value === null ? null : value * 100 / basis.amount;
  }
  function companion(key: string,unit: string): number | null {
    const matching = table.rows.filter(row => nutrientKey(row.name) === key);
    return matching.length === 1 ? per100(matching[0],unit) : null;
  }
  const energy = () => companion('能量','千焦');
  function lowSaturated(): { value?: number; pending?: string; passes?: boolean } {
    if (!formMatches) return {pending:'食品形态或对应的质量、容量基准未确认。'};
    const saturated = companion('饱和脂肪','克'), trans = companion('反式脂肪','克'), total = energy();
    if (saturated === null || trans === null || total === null || total <= 0) return {pending:'低饱和脂肪还需同基准的反式脂肪和能量数值。'};
    // 标签0值不是绝对0，按表1零界限给出保守上界，避免漏掉附加条件。
    const sum = (saturated === 0 ? 0.1 : saturated) + (trans === 0 ? 0.3 : trans);
    const threshold = options.foodForm === 'solid' ? 1.5 : 0.75;
    return {value:sum,passes:le(sum,threshold) && sum*37 < total*0.10};
  }
  const vitaminMineral: Record<string,{nrv:number;unit:string}> = {
    维生素a:{nrv:800,unit:'微克RE'},维生素d:{nrv:5,unit:'微克'},维生素e:{nrv:14,unit:'毫克α-TE'},
    维生素k:{nrv:80,unit:'微克'},维生素b1:{nrv:1.4,unit:'毫克'},维生素b2:{nrv:1.4,unit:'毫克'},
    维生素b6:{nrv:1.4,unit:'毫克'},维生素b12:{nrv:2.4,unit:'微克'},维生素c:{nrv:100,unit:'毫克'},
    烟酸:{nrv:14,unit:'毫克'},叶酸:{nrv:400,unit:'微克DFE'},泛酸:{nrv:5,unit:'毫克'},
    生物素:{nrv:30,unit:'微克'},胆碱:{nrv:450,unit:'毫克'},钙:{nrv:800,unit:'毫克'},
    磷:{nrv:700,unit:'毫克'},钾:{nrv:2000,unit:'毫克'},镁:{nrv:300,unit:'毫克'},铁:{nrv:15,unit:'毫克'},
    锌:{nrv:15,unit:'毫克'},碘:{nrv:150,unit:'微克'},硒:{nrv:50,unit:'微克'},铜:{nrv:1.5,unit:'毫克'},
    氟:{nrv:1,unit:'毫克'},锰:{nrv:3,unit:'毫克'},
  };
  // 日常参考独立于国标声称。仅用每100克/毫升浓度，不推测一份的大小。
  const bands:Record<string,[string,number,number,number,number]>={
    糖:['克',5,22.5,2.5,11.25],脂肪:['克',3,17.5,1.5,8.75],
    饱和脂肪:['克',1.5,5,0.75,2.5],钠:['毫克',120,600,120,300],
  };
  const daily:typeof vitaminMineral={...vitaminMineral,能量:{unit:'千焦',nrv:8400},
    蛋白质:{unit:'克',nrv:60},膳食纤维:{unit:'克',nrv:25},碳水化合物:{unit:'克',nrv:300},
    胆固醇:{unit:'毫克',nrv:300}};
  function reference(row:NutritionRow,key:string,estimate=false) {
    if(estimate){
      const aliases:Record<string,string>={fibre:'膳食纤维',saturatedfattyacids:'饱和脂肪',cholesterol:'胆固醇',
        potassium:'钾',magnesium:'镁',zinc:'锌',phosphorus:'磷',硫胺素:'维生素b1',核黄素:'维生素b2',尼克酸:'烟酸',salt:'盐'};
      key=nutrientKey(row.name.replace(/^其中[：:\s—-]*/,'').replace(/[＊*]+$/,'')).replace(/^vitamin/,'维生素');
      key=aliases[key]||key;
    }
    const band=estimate && key==='盐' ? (['克',0.3,1.5,0.3,0.75] as const) : bands[key], config=daily[key];
    if (!band && !config) return;
    const unit=band?band[0]:config.unit;
    let value=per100(row,unit);
    let note='';
    if(estimate && value===null){
      // 仅读取显示用的估值，不写回原始读数、评分或国标判断。
      const q=labelQuantity(row.displayValue)||labelQuantity(String(row.value)+(row.unit||declaredNutritionUnit(row.name)));
      const v=q && convert(q,unit);
      if(basis && v!=null && v>=0){
        value=v*100/basis.amount;
        if(q?.qualifier)note='按标示界限值分级，实际含量可能不同。';
      }
      if(value===null && config && row.nrv!=null && Number.isFinite(row.nrv) && row.nrv>=0){
        const pct=row.nrv*(basis?100/basis.amount:1);
        if(Number.isFinite(pct))return {label:pct<=5?'低':pct>=20?'高':'中',tone:'neutral',
          detail:'按'+(basisLabel||'标签所列份量')+'的 NRV% 分级，约 '+Number(pct.toFixed(2))+'%，≤5% 为低，≥20% 为高。'};
      }
    }
    if(value===null || !Number.isFinite(value)) return;
    const liquid=basis?.kind==='volume';
    const common=band && !formMatches && (!estimate || options.formConflict);
    if(estimate && band && !formMatches && !common)note+='形态未确定或有冲突，按表头的'+(liquid?'容量':'重量')+'基准分级。';
    if(common){
      if(options.foodForm && options.foodForm!=='unknown') return;
      // 只比较分档是否一致，不把重量换算为体积，也不用于国标声称。
      const rank=(min:number,max:number)=>le(value,min)?0:le(value,max)?1:2;
      if(rank(band[1],band[2])!==rank(band[3],band[4])) return;
    }
    const low=band?band[liquid?3:1]:config.nrv*0.05;
    const high=band?band[liquid?4:2]:config.nrv*0.20;
    const label=le(value,low)?'低':(band?!le(value,high):ge(value,high))?'高':'中';
    const tone=label==='中'?'medium':band?(label==='高'?'limit':'low'):
      key==='能量'||key==='碳水化合物'||key==='胆固醇'?'neutral':label==='高'?'rich':'neutral';
    const fmt=(v:number)=>Number(v.toPrecision(7))+unit;
    const source=band?(common?'形态未确认，两组门槛对标示数值的分档一致。':'')+'参考英国包装正面营养标示指南表 2、3 的浓度门槛'+
      (key==='钠'?'，盐量按 2.5 倍钠量折算':''):
      '按 GB 28050—2011 表 A.1 的参考值 '+fmt(config.nrv)+' 计算，5% 和 20% 为本程序分界';
    return {label,tone,detail:note+basisLabel+'约 '+fmt(value)+'。低 ≤ '+fmt(low)+'，高 '+(band?'> ':'≥ ')+fmt(high)+'，其余为中。'+source+'。'};
  }
  const rows = table.rows.map((row): AssessedNutritionRow => {
    let grade:AssessedNutritionRow['reference'];
    let formReason:string|undefined;
    const key=nutrientKey(row.name);
    displayEstimates?.push(reference(row,key,true));
    const issue=dataIssue(row);
    const unique=table.rows.filter(other=>nutrientKey(other.name)===key).length===1;
    const scalable=!issue && unique && (key==='能量')===/^(千焦|千卡|大卡)$/.test(amountOf(row)!.unit);
    const base = {basis:basisLabel,rule:'GB 28050—2011 附录C 表C.1'};
    const result = (level: NutritionLevel, detail: string): AssessedNutritionRow => ({...row,scalable,formReason,reference:grade,assessment:{...base,
      level,label:({high:'高',low:'低',ungraded:'未分级',pending:'暂不判断'})[level],detail}});
    if(options.standard==='GB28050-2025') return result('pending','2025版规则尚未接入，暂不套用2011版门槛。');
    if (issue) return result('pending',issue);
    if (!unique) return result('pending','同一项目出现多行，需先确认数值归属。');
    grade=reference(row,key);
    if(bands[key] && !formMatches && !grade && per100(row,bands[key][0])!==null){
      formReason=options.formConflict || (options.foodForm && options.foodForm!=='unknown')
        ?'食品形态与标示基准无法对应，克和毫升不能直接互换。'
        :'固体和液体的分级门槛不同，无法给出统一分级。';
    }
    const notMet = (rule: string) => result('ungraded',`${rule}；未确认达到该门槛。标准未设统一“中”等级，未达低门槛不等于高。`);
    const simpleLow = (unit: string,threshold: number,title: string) => {
      const value = per100(row,unit);
      if (value === null) return result('pending','单位不能与官方门槛对应，暂不判断。');
      const rule = `${title}：≤${threshold}${unit}/${basisLabel.replace('每','')}`;
      return le(value,threshold) ? result('low',`按标签值达到${rule}。`) : notMet(rule);
    };
    if (key === '糖') return simpleLow('克',5,'低糖');
    if (key === '钠') return simpleLow('毫克',120,'低钠');
    if (key === '能量' || key === '脂肪' || key === '胆固醇') {
      if (!formMatches) return result('pending','固体/液体形态与基准尚未匹配。液体按克标示时不能直接当成毫升换算。');
      if (key === '能量') return simpleLow('千焦',options.foodForm === 'solid' ? 170 : 80,'低能量');
      if (key === '脂肪') return simpleLow('克',options.foodForm === 'solid' ? 3 : 1.5,'低脂肪');
      const amount = per100(row,'毫克'), limit = options.foodForm === 'solid' ? 20 : 10;
      if (amount === null) return result('pending','胆固醇单位不明确，暂不判断。');
      if (!le(amount,limit)) return notMet(`低胆固醇：≤${limit}毫克/${basisLabel.replace('每','')}，并须满足低饱和脂肪条件`);
      const saturated = lowSaturated();
      if (saturated.pending) return result('pending',saturated.pending);
      return saturated.passes ? result('low','按标签值达到低胆固醇门槛，并满足低饱和脂肪附加条件。') : notMet('低胆固醇须同时符合低饱和脂肪门槛及其供能限制');
    }
    if (key === '饱和脂肪') {
      const saturated = lowSaturated();
      if (saturated.pending) return result('pending',saturated.pending);
      const rule = `低饱和脂肪：饱和与反式脂肪之和≤${options.foodForm==='solid'?1.5:0.75}克/${basisLabel.replace('每','')}，且供能低于总能量10%`;
      return saturated.passes ? result('low',`按标签值达到${rule}；零值按标签零界限保守核对。`) : notMet(rule);
    }
    if (key === '蛋白质' || key === '膳食纤维' || vitaminMineral[key]) {
      const config = vitaminMineral[key];
      const unit = config ? config.unit : '克';
      const amount = per100(row,unit);
      if (amount === null) return result('pending','含量单位或维生素当量不明确，暂不判断。');
      const threshold = key==='蛋白质' ? (basis!.kind==='mass'?12:6) : key==='膳食纤维' ?
        (basis!.kind==='mass'?6:3) : config.nrv*(basis!.kind==='mass'?0.30:0.15);
      const byEnergyThreshold = key==='蛋白质'?6:key==='膳食纤维'?3:config.nrv*0.10;
      const formRequired = key==='膳食纤维';
      const directPass = (!formRequired||formMatches) && ge(amount,threshold);
      const e = energy();
      const energyPass = e!==null&&e>0&&ge(amount*420/e,byEnergyThreshold);
      const rule = `高${row.name}：≥${Number(threshold.toPrecision(12))}${unit}/${basisLabel.replace('每','')}，或每420千焦≥${Number(byEnergyThreshold.toPrecision(12))}${unit}`;
      if (directPass || energyPass) return result('high',`按标签值达到${energyPass&&!directPass?'每420千焦的':''}${rule}。`);
      if (key === '蛋白质' && e!==null && e>0) {
        const proteinEnergy = (amount===0?0.5:amount)*17;
        if (le(proteinEnergy,e*0.05)) return result('low','按标签值，蛋白质供能占总能量≤5%，达到低蛋白质门槛；不表示更健康。');
      }
      if (formRequired&&!formMatches) return result('pending','食品形态尚未确认。按能量判断还需要同基准的可靠能量值。');
      if (e===null || e<=0) return result('pending',`未达到按质量/容量的高含量门槛；还需可靠且大于0的能量值核对每420千焦路径。${rule}`);
      return notMet(rule);
    }
    return result('ungraded','该项目未设置可直接套用的统一高/中/低含量分级；不把NRV%当成高中低等级。');
  });
  return {...table,rows};
}
