import { needsTableOcr } from './nutrition-routing';
import { nutrientTable } from './nutrient-filter';
import { checkReadings } from './nutrition-edit';
import { packagingNotice } from './allergens';
import { IS_LOCAL_MODE } from '../config/env';
import { requestCloudAnalysis } from './cloud-analysis';
import {
  createRequestId,
  setCurrentAnalysis,
} from './local-analysis';
import { requestLabelOcr, workflowTable } from './ocr';
import type { OcrSuccess } from './ocr';
import { cropNutritionImage } from './nutrition-crop';
import type { PickedImage } from './image-source';
import type { NutritionTable } from '../shared/engine/index';
import { labelQuantity } from '../shared/engine/nutrition-schema';
import {
  extractIngredientSection,
  pickBestNutrition,
  nutritionNeedsReview,
  verifyAiNutrition,
  findNutritionRegion,
  fillMissingNrv,
  parseNutritionFromColumns,
  parseNutritionFromLines,
  parseNutritionFromTables,
  parseNutritionTable,
  parseGeometricNutrition,
} from '../shared/engine/index';
export interface PhotoAnalysisFailure {
  ok: false;
  code: string;
  message: string;
}

export interface PhotoAnalysisSuccess {
  ok: true;
}

export type PhotoAnalysisOutcome = PhotoAnalysisSuccess | PhotoAnalysisFailure;

export interface PhotoAnalysisOptions {
  isActive?:()=>boolean;
  onStatus?: (message: string) => void;
}

export interface NutritionRecognitionStep {
  stage: string;
  nearEdge?:boolean;
  lines?: OcrSuccess['lines'];
  textError?: string;
  parsed?: string;
  diagnosis?: string;
  width?: number;
  height?: number;
  aiTrace?: OcrSuccess['aiTrace'];
  timings?: OcrSuccess['timings'];
  evidenceText?: string;
  evidenceLines?: OcrSuccess['lines'];
  tableStatus: string;
  selectedSource: string;
  text: string;
  cells: Array<{text:string;row:number;col:number;confidence:number}>;
}

function recognitionStep(stage:string,ocr:OcrSuccess,selected:NutritionTable):NutritionRecognitionStep {

  const width = ocr.imageWidth || 0;
  const height = ocr.imageHeight || 0;
  const region = findNutritionRegion(ocr.lines,width,height) ||
    findNutritionRegion((ocr.tables || []).flatMap(table=>table.cells),width,height);
  const nearEdge = !!region && (region.x <= 1 || region.y <= 1 ||
    region.x + region.width >= width - 1 || region.y + region.height >= height - 1);
  return {stage, nearEdge, lines:ocr.lines.slice(0,300), textError:ocr.textError,
    parsed:describeTable(selected), diagnosis:selected.reviewReason ||
      (!selected.found ? '未解析出营养项目' : nutritionNeedsReview(selected) ? '表头或数据待核对' : ''),
    width:ocr.imageWidth,height:ocr.imageHeight,
    aiTrace:ocr.aiTrace,timings:ocr.timings,
    evidenceText:ocr.evidence?.text,evidenceLines:ocr.evidence?.lines,
    tableStatus:ocr.tableSkipped ? '无需辅助' : ocr.tableError || (ocr.tables?.length ? 'OK' : 'TABLE_EMPTY_RESULT'),
    selectedSource:selected.evidence || 'text',text:ocr.text.slice(0,12000),
    cells:(ocr.tables||[]).flatMap(table=>table.cells).slice(0,300).map(cell=>({
      polygon:cell.polygon,text:cell.text,row:cell.rowTl,col:cell.colTl,confidence:cell.confidence}))};
}

function textConfidence(table:NutritionTable,ocr:OcrSuccess):NutritionTable {
  const rows=table.rows.map(row=>{
    const confidences=ocr.lines.filter(line=>{
      if(line.text.toLowerCase().includes(row.name.toLowerCase()))return true;
      const quantity=labelQuantity(line.text);
      return quantity&&quantity.value===row.value&&quantity.unit===row.unit;
    }).map(line=>line.confidence).filter(value=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=100);
    const confidence=confidences.length?Math.min(...confidences):undefined;
    return {...row,confidence,needsReview:row.needsReview||(confidence!==undefined&&confidence<80)};
  });
  const low=rows.some(row=>row.needsReview);
  return {...table,rows,evidence:table.evidence||'text',needsReview:table.needsReview||low,
    reviewReason:table.reviewReason||(low?'部分单元格识别置信度较低，请对照包装核对。':undefined)};
}

function checkedWithEvidence(ocr:OcrSuccess, extra:OcrSuccess['lines']=[]) {
  const table=verifyAiNutrition(workflowTable(ocr.aiLabel!),ocr.evidence?.lines || [],extra);
  if (ocr.modelChecked===false) {
    const blocked=ocr.aiTrace?.reviewRows;
    table.rows.forEach((row,index)=>{
      if(row.needsReview && (!blocked || blocked.includes(index))) row.previewOnly=false;
    });
  }
  return table;
}

export function nutritionFromOcr(ocr: OcrSuccess) {
  if (ocr.aiLabel) {
    return ocr.modelChecked || ocr.aiTrace?.validation==='INGREDIENT_MISMATCH'
      ? workflowTable(ocr.aiLabel,true) : checkedWithEvidence(ocr);
  }
  const geometry = nutrientTable(parseGeometricNutrition(ocr.lines));
  if (!ocr.tableError && !needsTableOcr(geometry,ocr.text,true)) return geometry;
  const table = ocr.tables?.length ? nutrientTable(parseNutritionFromTables(ocr.tables)) : null;
  const picked = pickBestNutrition([
    { name: '结构', table: geometry },
    { name: '列', table: nutrientTable(textConfidence(parseNutritionFromColumns(ocr.lines),ocr)) },
    { name: '坐标', table: nutrientTable(textConfidence(parseNutritionFromLines(ocr.lines),ocr)) },
    { name: '文本', table: nutrientTable(textConfidence(parseNutritionTable(ocr.text),ocr)) },
    { name: '表格', table },
  ]);
  const result=fillMissingNrv(picked.table, table);
  if(ocr.tableError && result.found) return {...result,needsReview:true,
    reviewReason:[result.reviewReason,ocr.tableError==='TABLE_TIMEOUT'?'表格识别超时，当前结果由文字识别还原，请核对。':'表格识别未成功，当前结果由文字识别还原，请核对。'].filter(Boolean).join(' ')};
  return result;
}


function describeTable(table:NutritionTable) {
  return [table.basis, ...table.rows.map(row => row.name + ' ' +
    (row.displayCells || [row.displayValue, row.displayNrv]).join(' / '))].filter(Boolean).join('，');
}

interface ScanRecord {
  time:string;
  steps:NutritionRecognitionStep[];
  aiTrace?:OcrSuccess['aiTrace'];
  totalMs?:number;
  result?:string;
  cropStatus?:string;
  failure?:string;
}

const recent:ScanRecord[] = [];
const crops = new Map<ScanRecord,string>();

export function copyRecentScans() {
  if (!recent.length) return wx.showToast({title:'暂无识别记录',icon:'none'});
  wx.setClipboardData({data:JSON.stringify(recent)});
}

export function previewRecentCrops() {
  const urls = recent.map(scan=>crops.get(scan) || '').filter(Boolean);
  if (urls.length) wx.previewImage({urls});
  else wx.showToast({title:'暂无局部图',icon:'none'});
}

// 只缓存最近一张完整且通过校验的识别结果，不缓存照片、失败或用户修改。
let lastRead:{key:string;until:number;result:OcrSuccess}|undefined;
async function imageKey(image:PickedImage):Promise<string>{
  if(typeof wx.getFileSystemManager!=='function') return '';
  return new Promise(resolve=>{
    const timer=setTimeout(()=>resolve(''),1200);
    try {
      wx.getFileSystemManager().getFileInfo({filePath:image.path,digestAlgorithm:'sha256',
        success:r=>{clearTimeout(timer);resolve(r.digest||'');},
        fail:()=>{clearTimeout(timer);resolve('');}});
    } catch {clearTimeout(timer);resolve('');}
  });
}

export async function analyzePhoto(
  image: PickedImage,
  options: PhotoAnalysisOptions = {},
): Promise<PhotoAnalysisOutcome> {
  const status = (message: string) => {
    if (options.onStatus) options.onStatus(message);
  };

  if (IS_LOCAL_MODE) {
    return {
      ok: false,
      code: 'OCR_NOT_CONFIGURED',
      message: '当前为本地模式，请手动输入配料文字。',
    };
  }

  const key=await imageKey(image);
  const cached=key && lastRead?.key===key && lastRead.until>Date.now()?lastRead.result:null;
  status(cached?'正在读取上次识别结果…':'正在上传原图…');
  const startedAt = Date.now();
  const recognitionSteps:NutritionRecognitionStep[] = [];
  const scan:ScanRecord = {time:new Date().toISOString(),steps:recognitionSteps};
  recent.unshift(scan);
  if (recent.length > 2) crops.delete(recent.pop()!);
  function recordFailure(stage:string,code:string) {
    recognitionSteps.push({stage,tableStatus:code,selectedSource:'',text:'',cells:[]});
  }
  let ocr = cached || await requestLabelOcr(image, {
    useAI:true,
    onProgress: (percent) => {
      status(percent >= 100 ? '正在识别文字…' : `上传中 ${percent}%`);
    },
  });

  if (!ocr.ok && ['OCR_FAILED','OCR_EMPTY_RESULT','NETWORK_ERROR','TIMEOUT'].includes(ocr.code)) {
    recordFailure('整图',ocr.code);
    status('正在重试整图识别…');
    scan.aiTrace=ocr.aiTrace;
    ocr = await requestLabelOcr(image);
  }
  if (!ocr.ok) {
    scan.failure = ocr.code;
    return { ok: false, code: ocr.code, message: ocr.message };
  }
  scan.aiTrace = ocr.aiTrace || scan.aiTrace;

  const input=ocr.aiLabel?ocr.text:ocr.text.replace(/配\s*料(?:表)?\s*[,，;；:：]/,'配料：');
  const extracted = extractIngredientSection(input);
  const text = (extracted.text || ocr.text).trim();
  let nutrition = nutritionFromOcr(ocr);
  const stage = ocr.aiLabel ? '千问工作流' : recognitionSteps.length ? '整图重试' : '整图';
  recognitionSteps.push(recognitionStep(stage,ocr,nutrition));
  const aiNeedsEvidence = Boolean(ocr.aiLabel && !ocr.modelChecked &&
    ocr.aiTrace?.validation!=='INGREDIENT_MISMATCH' && nutritionNeedsReview(nutrition));
  let crop:PickedImage|null = null;
  try {
    // 千问成功时 lines 为空，用独立 OCR 的证据坐标定位裁剪区域。
    const cropSource = ocr.aiLabel && ocr.evidence
      ? Object.assign({}, ocr, {
          lines: ocr.evidence.lines,
          tables: ocr.evidence.tables,
        })
      : ocr;
    if (!ocr.aiLabel || aiNeedsEvidence) {
      crop = await cropNutritionImage(image, cropSource);
      scan.cropStatus = crop ? '已裁剪' : '未取得局部图';
    }
    if (crop && recent.includes(scan)) crops.set(scan,crop.path);
  } catch {
    scan.cropStatus = '裁剪异常';
  }
  const hasClues = nutrition.found || /营养成分|NRV|nutrition facts|蛋白质|碳水化合物/i.test(ocr.text);
  const fallback = ocr.tableError === 'TABLE_TIMEOUT' || (hasClues && (nutritionNeedsReview(nutrition) ||
    checkReadings(nutrition).rows.some(r=>r.checkReason)));
  let source = stage;
  // 千问首轮已经使用高清整图，只有取得局部图才值得再次调用。
  if (crop || (!ocr.aiLabel && fallback)) {
    const second = crop ? '营养表局部' : '高清整图';
    status('正在精读营养成分表…');
    try {
      const focused = await requestLabelOcr(crop || image, {purpose:'nutrition', evidenceOnly:aiNeedsEvidence});
      if (focused.ok) {
        if (ocr.aiLabel) {
          nutrition = checkedWithEvidence(ocr,focused.lines);
          source = '千问与整图、局部 OCR 联合核对';
          recognitionSteps.push(recognitionStep(source, focused, nutrition));
        } else {
          const candidate = nutritionFromOcr(focused);
          recognitionSteps.push(recognitionStep(second,focused,candidate));
          const picked = pickBestNutrition([
            {name:second,table:candidate}, {name:stage,table:nutrition},
          ]);
          source = picked.name;
          nutrition = picked.table;
        }
      } else {
        recordFailure(second,focused.code);
      }
    } catch {
      recordFailure(second,'SECOND_PASS_ERROR');
    }
  }
  scan.result = source + ' ' + (describeTable(nutrition) || '未识别') + ' ' + (nutrition.reviewReason || '');
  if (text === '') {
    scan.failure='NO_INGREDIENTS';
    return {
      ok: false,
      code: 'NO_INGREDIENTS',
      message: '没有识别到配料文字，请重新拍照或手动输入。',
    };
  }

  status('正在分析配料…');
  let outcome;
  try {
    outcome = await requestCloudAnalysis(text, createRequestId());
  } catch {
    scan.failure='NETWORK_ERROR';
    return {
      ok: false,
      code: 'NETWORK_ERROR',
      message: '网络异常，请重试或手动输入配料文字。',
    };
  }

  if (!outcome.ok) {
    scan.failure=outcome.code;
    return { ok: false, code: outcome.code, message: outcome.message };
  }

  const label=ocr.aiLabel;
  const retakeHint=ocr.aiTrace?.retakeHint;
  if(retakeHint){
    const blocked=ocr.aiTrace?.reviewRows;
    nutrition={...nutrition,reviewReason:retakeHint,
      rows:nutrition.rows.map((row,i)=>!blocked || blocked.includes(i)
        ? {...row,needsReview:true,previewOnly:false}:row)};
  }
  if(!cached && key && ocr.aiTrace?.validation==='OK' && label && !label.uncertainFields.length &&
      !nutritionNeedsReview(nutrition) && !checkReadings(nutrition).rows.some(r=>r.checkReason)){
    lastRead={key,until:Date.now()+300000,result:ocr};
  }
  const incompleteOcr=!label && nutrition.found && nutrition.rows.every(r=>r.nrv==null) &&
    (!nutrition.rows.some(r=>/^(能量|热量|energy)$/i.test(r.name)) || nutritionNeedsReview(nutrition));
  const claim=label?.ingredientsRaw.split(/\r?\n/).map(s=>s.trim()).find(s=>
    /^[\u4e00-\u9fa5]{1,10}含量\s*(?:不少于|不低于|不小于|≥|>|[:：])?\s*\d+(?:\.\d+)?\s*[%％]。?$/.test(s));
  const product=label && {foodForm:label.foodForm,formEvidence:label.formEvidence,productName:label.productName,brand:label.brand,category:label.category,netWeight:label.netWeight,claim};
  if(options.isActive && !options.isActive())return {ok:false,code:'CANCELLED',message:'已离开识别页面'};
  setCurrentAnalysis(
    Object.assign({}, outcome.analysis, { nutrition, recognitionSteps, product, aiIngredients:label?.ingredients,
      retakeHint:retakeHint || (incompleteOcr?'备用识别未读全营养表，请核对小数点，补拍时拍全表头和最右列。':undefined),
      allergenStatement:ocr.aiTrace?.allergyUnclear?'致敏信息未能确认，请核对包装原文。':packagingNotice(ocr.text,label?.allergensRaw) }),
  );
  scan.totalMs = Date.now() - startedAt;
  return { ok: true };
}

export function captureHint(table: NutritionTable | undefined, steps: NutritionRecognitionStep[]) {
  const hints:string[] = [];
  const original = steps.slice().reverse().find(step=>step.stage !== '营养表局部');
  if (original?.nearEdge) hints.push('营养表靠近照片边缘，可能有内容被截断。');
  if (!table?.found) hints.push('未识别到完整营养表。');
  else if (table.rows.every(row=>row.nrv == null)) {
    hints.push('未读到 NRV% 百分比列，请核对包装是否标有这一列。');
  }
  return hints.join('');
}

export function mergeRetake(old: NutritionTable | undefined, next: NutritionTable): NutritionTable | null {
  if (!next.found || !next.basis || !next.rows.some(row=>row.value !== null)) return null;
  if (!old?.found) return next;
  if (!old.basis || old.basis !== next.basis) return null;
  // 多基准表必须逐列一致，不能只比较第一列。
  const multiBasis = [old,next].some(table =>
    (table.columnLabels || []).filter(label=>!/NRV|DV|参考值/i.test(label)).length > 1);
  if (multiBasis && JSON.stringify(old.columnLabels) !== JSON.stringify(next.columnLabels)) return null;
  if (new Set(next.rows.map(row=>row.name)).size !== next.rows.length) return null;
  let improved = next.rows.length > old.rows.length;
  for (const row of old.rows) {
    const matches = next.rows.filter(other=>other.name===row.name);
    if (matches.length !== 1) return null;
    const other = matches[0];
    if (row.value !== null && (row.value !== other.value || row.unit !== other.unit ||
        (row.qualifier || '') !== (other.qualifier || ''))) return null;
    if (row.nrv !== null && row.nrv !== other.nrv) return null;
    if (!row.needsReview && other.needsReview) return null;
    if (multiBasis && row.displayCells?.some((cell,i)=>
        cell !== '未识别' && !/^[-—–]$/.test(cell) && cell !== other.displayCells?.[i])) return null;
    if ((row.value === null && other.value !== null) || (row.nrv === null && other.nrv !== null) ||
        (row.needsReview && !other.needsReview)) improved = true;
  }
  return improved ? next : null;
}

// 只允许更完整、同基准的清晰补拍进入人工确认，绝不静默覆盖冲突。
export function retakeChanges(old:NutritionTable|undefined,next:NutritionTable) {
  if(!old?.found || !old.basis || old.basis!==next.basis || !next.found ||
    !nutritionNeedsReview(old) || nutritionNeedsReview(next) ||
    next.rows.length<old.rows.length || new Set(next.rows.map(r=>r.name)).size!==next.rows.length ||
    [old,next].some(t=>(t.columnLabels||[]).filter(c=>!/NRV|DV|参考值/i.test(c)).length>1)) return '';
  const changes:string[]=[];
  for(const r of old.rows){
    const n=next.rows.find(item=>item.name===r.name);
    if(!n || n.value==null || (r.nrv!=null && n.nrv==null)) return '';
    if(r.value!==n.value || r.unit!==n.unit || (r.qualifier||'')!==(n.qualifier||'') ||
        (r.nrv!=null && r.nrv!==n.nrv)){
      changes.push(r.name+'：'+r.displayValue+' ('+(r.displayNrv||'—')+') → '+n.displayValue+' ('+(n.displayNrv||'—')+')');
    }
  }
  return changes.join('\n');
}

export async function readRetake(image: PickedImage, old?: NutritionTable) {
  const ocr = await requestLabelOcr(image,{purpose:'nutrition'});
  if (!ocr.ok) return {message:ocr.message};
  const next = nutritionFromOcr(ocr);
  const step = recognitionStep('单独补拍',ocr,next);
  const table = mergeRetake(old,next);
  const scan:ScanRecord = {time:new Date().toISOString(),steps:[step],
    result:table ? describeTable(table) : '未合并，保留原结果'};
  recent.unshift(scan);
  if (recent.length > 2) crops.delete(recent.pop()!);
  const changes=table?'':retakeChanges(old,next);
  return {table,step,changes,candidate:changes?next:undefined,message:table ? '已更新营养表' : '补拍未提供更完整且一致的数据，已保留原结果。'};
}
