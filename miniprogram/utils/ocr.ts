import { assessNutrition, parseIngredients, parseGeometricNutrition, parseIndexedNutrition } from '../shared/engine/index';
import { needsTableOcr } from './nutrition-routing';
import { nrvMismatch } from './nutrition-edit';
import { CLOUD_ENV_ID, IS_LOCAL_MODE } from '../config/env';
import { prepareImageForOcr } from './image-source';
import type { PickedImage, OcrImagePurpose } from './image-source';

export const OCR_LOW_CONFIDENCE = 80;

export interface OcrPolygonPoint {
  X: number;
  Y: number;
}

export interface OcrLine {
  text: string;
  confidence: number;
  polygon?: OcrPolygonPoint[];
}

export interface OcrSuccess {
  ok: true;
  text: string;
  lines: OcrLine[];
  minConfidence: number;
  averageConfidence: number;
  tables?: TableDetection[];
  tableError?: string;
  tableSkipped?: boolean;
  aiLabel?: FoodLabel;
  modelChecked?: boolean;
  aiTrace?: AiTrace;
  timings?: OcrTimings;
  evidence?: {
    text: string;
    lines: OcrLine[];
    tables?: TableDetection[];
  };
  textError?: string;
  imageWidth?: number;
  imageHeight?: number;
}

export interface OcrFailure {
  ok: false;
  code: string;
  message: string;
  /** 诊断用：原始错误信息，定位环境或部署问题 */
  detail?: string;
  aiTrace?: AiTrace;
  timings?: OcrTimings;
}

/** 脱敏的千问调用记录：只保留状态、错误码、耗时，不含图片地址、用户或文件标识。 */
export interface AiTrace {
  submit: {
    ok: boolean;
    pending: boolean;
    code: string;
    elapsedMs: number;
  };
  polls: number;
  pollElapsedMs: number;
  lastStatus: string;
  validation: string;
  reviewRows?: number[];
  retakeHint?:string;
  allergyUnclear?:boolean;
  fallbackReason: string;
  totalMs: number;
  usage?: { input: number; output: number };
  ingredients?: { total: number; missing: number };
}

export interface OcrTimings {
  prepareMs: number;
  createMs: number;
  uploadMs: number;
  registerMs: number;
  aiMs: number;
  textMs: number;
  tableMs: number;
  cleanupMs: number;
  totalMs: number;
  imageWidth?: number;
  imageHeight?: number;
  uploadBytes?: number;
}

export type OcrOutcome = OcrSuccess | OcrFailure;

export interface TableCell {
  text: string;
  rowTl: number;
  colTl: number;
  rowBr: number;
  colBr: number;
  confidence: number;
  polygon?: OcrPolygonPoint[];
}

export interface TableDetection {
  index: number;
  type: number;
  cells: TableCell[];
}

export interface TableSuccess {
  ok: true;
  tables: TableDetection[];
}

export interface TableFailure {
  ok: false;
  code: string;
  message: string;
  detail?: string;
}

export type TableOutcome = TableSuccess | TableFailure;

export interface OcrRequestOptions {
  purpose?: OcrImagePurpose;
  useAI?: boolean;
  evidenceOnly?: boolean;
  /** 上传进度，取值 0-100 */
  onProgress?: (percent: number) => void;
}

interface CreateUploadResult {
  ok: boolean;
  uploadId?: string;
  cloudPath?: string;
  code?: string;
  message?: string;
}

const OCR_NOT_CONFIGURED_MESSAGE =
  'OCR 未配置：已保留原图，请先手动输入或核对文字。';

function failure(code: string, message: string, detail?: string): OcrFailure {
  const result: OcrFailure = { ok: false, code, message };
  if (detail) result.detail = detail;
  return result;
}

function classifyCloudFailure(
  errMsg: string,
  stage: 'create' | 'upload' | 'recognize',
): OcrFailure {
  const detail = `env=${CLOUD_ENV_ID || '(空)'} ${errMsg}`;
  if (/timeout|timed out/i.test(errMsg)) {
    return failure('TIMEOUT', '识别超时，请重试或先手动输入文字。', detail);
  }
  if (/function.*not.*found|-501000|-604100/i.test(errMsg)) {
    return failure(
      'CLOUD_NOT_READY',
      '云函数尚未部署，请先部署后再试；已保留原图。',
      detail,
    );
  }
  if (/not exist|env not exists|cloud.*not.*init/i.test(errMsg)) {
    return failure(
      'OCR_NOT_CONFIGURED',
      'OCR 云环境不可用：已保留原图，请先手动输入或核对文字。',
      detail,
    );
  }
  if (stage === 'upload') {
    return failure(
      'UPLOAD_FAILED',
      '图片上传失败，请检查网络后重试；已保留原图。',
      detail,
    );
  }
  return failure(
    'OCR_FAILED',
    '识别失败，请重试或先手动输入文字。',
    detail,
  );
}

function extensionOf(filePath: string): string {
  const name = filePath.split('/').pop() || '';
  const index = name.lastIndexOf('.');
  const ext = index >= 0 ? name.slice(index + 1).toLowerCase() : '';
  if (ext === 'jpeg') return 'jpg';
  return ['jpg', 'png', 'webp'].indexOf(ext) >= 0 ? ext : 'jpg';
}

function uploadFile(
  cloudPath: string,
  filePath: string,
  onProgress?: (percent: number) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const task = wx.cloud.uploadFile({
      cloudPath,
      filePath,
      success: (res) => resolve(res.fileID),
      fail: (err) => reject(err),
    }) as {
      onProgressUpdate?: (
        callback: (res: { progress: number }) => void,
      ) => void;
    };

    if (onProgress && task && typeof task.onProgressUpdate === 'function') {
      task.onProgressUpdate((res) => onProgress(res.progress));
    }
  });
}


function readErrMsg(error: unknown): string {
  return error && typeof error === 'object' && 'errMsg' in error
    ? String((error as { errMsg?: string }).errMsg || '')
    : '';
}

function callFunction(name: string, data: Record<string, unknown>): Promise<any> {
  return wx.cloud.callFunction({ name, data }).then((response) => response.result);
}

const CLEANUP_QUEUE_KEY = 'peiliaokandong:pending-image-cleanup';
interface PendingCleanup { uploadId: string; fileID: string }

function pendingCleanups(): PendingCleanup[] {
  try {
    const saved = wx.getStorageSync(CLEANUP_QUEUE_KEY);
    return Array.isArray(saved) ? saved.filter((item) => item &&
      typeof item.uploadId === 'string' && typeof item.fileID === 'string') : [];
  } catch { return []; }
}

function rememberCleanup(item: PendingCleanup): void {
  try {
    const queue = pendingCleanups().filter((other) => other.uploadId !== item.uploadId);
    wx.setStorageSync(CLEANUP_QUEUE_KEY, queue.concat(item));
  } catch { /* 云端登记和定时清理仍会执行 */ }
}

function forgetCleanup(uploadId: string): void {
  try { wx.setStorageSync(CLEANUP_QUEUE_KEY, pendingCleanups().filter((item) => item.uploadId !== uploadId)); }
  catch { /* 重复清理是幂等的 */ }
}

/** 上次上传后客户端被中断时，在下次启动继续清理。 */
export async function resumePendingUploadCleanup(): Promise<void> {
  if (IS_LOCAL_MODE || !wx.cloud) return;
  for (const item of pendingCleanups()) await cleanupUpload(item.uploadId, item.fileID);
}

async function cleanupUpload(uploadId: string, fileID: string): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const result = await callFunction('finishImageUpload', { uploadId, fileID });
      if (result && result.ok && result.cleaned) {
        forgetCleanup(uploadId);
        return;
      }
    } catch { /* 已登记文件由定时任务继续重试 */ }
  }
}

/**
 * 整图并行请求千问和文字 OCR。仅 OCR 回退或手动补拍按需调用表格接口。
 */
export async function requestLabelOcr(
  image: PickedImage,
  options?: OcrRequestOptions,
): Promise<OcrOutcome> {
  if (IS_LOCAL_MODE || !wx.cloud) {
    return failure('OCR_NOT_CONFIGURED', OCR_NOT_CONFIGURED_MESSAGE);
  }

  const started = Date.now();
  const timings: OcrTimings = {
    prepareMs: 0,
    createMs: 0,
    uploadMs: 0,
    registerMs: 0,
    aiMs: 0,
    textMs: 0,
    tableMs: 0,
    cleanupMs: 0,
    totalMs: 0,
  };
  let aiTrace: AiTrace | undefined;
  const state: { result: OcrOutcome | null } = { result: null };
  let uploaded: { uploadId: string; fileID: string } | null = null;
  let stage: 'create' | 'upload' | 'recognize' = 'create';

  // 所有出口统一带上脱敏的 AI 记录和阶段耗时，识别记录里可直接看到。
  const done = <T extends OcrOutcome>(result: T): T => {
    const decorated = Object.assign(result, {
      aiTrace,
      timings: Object.assign({}, timings, { totalMs: Date.now() - started }),
    }) as T;
    state.result = decorated;
    return decorated;
  };

  try {
    const prepareStart = Date.now();
    const prepared = await prepareImageForOcr(
      image,
      options?.purpose || (options?.useAI ? 'label' : 'overview'),
    );
    timings.prepareMs = Date.now() - prepareStart;
    timings.imageWidth = prepared.width;
    timings.imageHeight = prepared.height;
    timings.uploadBytes = prepared.size;

    const createStart = Date.now();
    const createResponse = await wx.cloud.callFunction({
      name: 'createImageUpload',
      data: { ext: extensionOf(prepared.path), size: prepared.size },
    });
    timings.createMs = Date.now() - createStart;
    const created = createResponse.result as CreateUploadResult | undefined;

    if (
      !created ||
      created.ok !== true ||
      !created.uploadId ||
      !created.cloudPath
    ) {
      return done(
        failure(
          (created && created.code) || 'UPLOAD_FAILED',
          (created && created.message) ||
            '图片上传准备失败，请重试或先手动输入文字。',
        ),
      );
    }

    stage = 'upload';
    const uploadStart = Date.now();
    const fileID = await uploadFile(
      created.cloudPath,
      prepared.path,
      options && options.onProgress,
    );
    timings.uploadMs = Date.now() - uploadStart;

    uploaded = { uploadId: created.uploadId, fileID };
    rememberCleanup(uploaded);
    const registerStart = Date.now();
    const registered = await callFunction('finishImageUpload', {
      ...uploaded,
      action: 'register',
    });
    timings.registerMs = Date.now() - registerStart;
    if (!registered || !registered.ok || registered.registered !== true) {
      return done(failure('UPLOAD_STATE_FAILED', '图片登记失败，请重试。'));
    }

    stage = 'recognize';
    const readText = async () => {
      const start = Date.now();
      try { return await callFunction('recognizeLabel', {uploadId:created.uploadId,fileID}); }
      catch (error) { return classifyCloudFailure(readErrMsg(error), 'recognize'); }
      finally { timings.textMs = Date.now() - start; }
    };
    const primaryText = options?.useAI ? readText() : undefined;
    if (options?.useAI) {
      const aiStart = Date.now();
      const ai = await requestWorkflow(uploaded);
      timings.aiMs = Date.now() - aiStart;
      aiTrace = ai.trace;
      if (ai.label) {
        const modelChecked = ai.trace.validation === 'OK' || ai.trace.validation==='RETAKE_NUTRITION';
        const evidence = await primaryText;
        if (aiTrace && evidence?.ok) {
          const evidenceText = String(evidence.text || '').replace(/\s+/g, '');
          const names = Array.isArray(ai.label.ingredients)
            ? ai.label.ingredients
                .map((item) => String(item.name || '').trim())
                .filter((name) => name !== '')
            : [];
          aiTrace.ingredients = {
            total: names.length,
            missing: names.filter(
              (name) => evidenceText.indexOf(name.replace(/\s+/g, '')) < 0,
            ).length,
          };
        }
        return done({
          ok: true,
          aiLabel: ai.label,
          modelChecked,
          text: '配料：' + ingredientText(ai.label),
          lines: [],
          evidence: evidence?.ok
            ? {
                text: evidence.text,
                lines: evidence.lines,
                tables: evidence.tables,
              }
            : undefined,
          tableSkipped: true,
          minConfidence: 0,
          averageConfidence: 0,
          imageWidth: prepared.width,
          imageHeight: prepared.height,
        } as OcrSuccess);
      }
    }

    const textResult = await (primaryText || readText());

    const nutritionOnly = options?.purpose === 'nutrition';
    if (!textResult?.ok && (!nutritionOnly || options?.evidenceOnly)) {
      return done(
        (textResult || failure('OCR_FAILED', '识别没有返回结果，请重试。')) as OcrOutcome,
      );
    }
    if (textResult?.ok) {
      const geometry = parseGeometricNutrition(textResult.lines || []);
      if (options?.evidenceOnly || !needsTableOcr(geometry, textResult.text, nutritionOnly)) {
        return done({
          ...textResult,
          tableSkipped: true,
          imageWidth: prepared.width,
          imageHeight: prepared.height,
        } as OcrSuccess);
      }
    }

    const tableStart = Date.now();
    const tableResult = await callFunction('recognizeNutritionTable', {
      uploadId: created.uploadId,
      fileID,
    }).catch(
      (error) =>
        ({
          ok: false,
          code: /timeout|timed out/i.test(
            readErrMsg(error) || String(error),
          )
            ? 'TABLE_TIMEOUT'
            : 'TABLE_FAILED',
          message: '表格识别失败。',
        }) as TableFailure,
    );
    timings.tableMs = Date.now() - tableStart;

    if (!textResult?.ok && options?.purpose === 'nutrition' && tableResult?.ok) {
      const tables = (tableResult as TableSuccess).tables;
      if (tables.some((table) => table.cells.length)) {
        return done({
          ok: true,
          tables,
          text: '',
          lines: [],
          minConfidence: 0,
          averageConfidence: 0,
          textError: textResult?.code || 'OCR_FAILED',
          imageWidth: prepared.width,
          imageHeight: prepared.height,
        } as OcrSuccess);
      }
    }
    if (!textResult) {
      return done(failure('OCR_FAILED', '识别没有返回结果，请重试。'));
    }
    if (textResult.ok !== true) {
      return done(textResult as OcrFailure);
    }

    if (tableResult && tableResult.ok === true) {
      return done(
        Object.assign({}, textResult, {
          tables: (tableResult as TableSuccess).tables,
          imageWidth: prepared.width,
          imageHeight: prepared.height,
        }) as OcrSuccess,
      );
    }

    return done(
      Object.assign({}, textResult, {
        imageWidth: prepared.width,
        imageHeight: prepared.height,
        tableError:
          tableResult && tableResult.ok === false ? tableResult.code : '',
      }) as OcrSuccess,
    );
  } catch (error) {
    return done(classifyCloudFailure(readErrMsg(error), stage));
  } finally {
    if (uploaded) {
      const cleanupStart = Date.now();
      await cleanupUpload(uploaded.uploadId, uploaded.fileID);
      timings.cleanupMs = Date.now() - cleanupStart;
      if (state.result) {
        state.result.timings = Object.assign({}, timings, {
          totalMs: Date.now() - started,
        });
      }
    }
  }
}

export function isLowConfidence(result: OcrSuccess): boolean {
  return result.minConfidence < OCR_LOW_CONFIDENCE;
}

export interface FoodLabel {
  allergensRaw?:string;
  productName?:string;
  foodForm?:string;
  formEvidence?:string;
  brand?:string;
  category?:string;
  netWeight?:string;
  ingredients:{name:string;parent:string;explanationDraft:string}[];
  ingredientsRaw:string;
  uncertainFields:string[];
  nutrition:{columns:string[];rows:{name:string;cells:string[]}[]};
}

import { nutrientRow } from './nutrient-filter';
export function workflowTable(label:FoodLabel, checked=false) {
  const {columns} = label.nutrition;
  const rows=label.nutrition.rows.filter(nutrientRow);
  const grid = [['项目',...columns],...rows.map(row=>[row.name,...row.cells])];
  const parsed = parseIndexedNutrition(grid.flatMap((row,rowTl)=>row.map((text,colTl)=>({
    text,rowTl,colTl,rowBr:rowTl+1,colBr:colTl+1,confidence:checked?undefined:0,
  }))));
  if (checked) return {...parsed,modelChecked:true};
  return {...parsed,needsReview:true,reviewReason:'模型提取的数值请对照包装核对。'};
}

// GB 28050—2011 表 A.1。仅用于发现可能的错列、小数点错误，不据此改写包装值。
const reference = new Map<string,[string,number]>([
  ['能量',['千焦',8400]],['蛋白质',['克',60]],['脂肪',['克',60]],
  ['碳水化合物',['克',300]],['钠',['毫克',2000]],['饱和脂肪',['克',20]],
  ['维生素C',['毫克',100]],['膳食纤维',['克',25]],
]);
function ingredientText(label:FoodLabel) {
  // 单独成行的含量声明不属于上一项配料，原文仍保留在 aiLabel 中。
  return label.ingredientsRaw.split(/\r?\n/).filter((line,index)=>index===0 ||
    !/^[\u4e00-\u9fa5]{1,12}含量\s*(?:不少于|不低于|不小于|≥|>|[:：])?\s*\d+(?:\.\d+)?\s*[%％]。?$/.test(line.trim())).join('\n');
}
function reviewReason(label:FoodLabel,table:ReturnType<typeof workflowTable>,trace:AiTrace):string {
  const compact=(s:string)=>s.replace(/\s/g,'');
  const raw=compact(label.ingredientsRaw);
  const listed=new Set(label.ingredients.map(item=>compact(item.name)));
  const nodes=parseIngredients({text:'配料：'+ingredientText(label)}).nodes;
  function missing(list:typeof nodes):boolean {
    return list.some(n=>n.needsReview || (n.role==='ingredient' && !listed.has(compact(n.name))) || missing(n.children));
  }
  const suspectIngredients=!listed.size || missing(nodes) || label.ingredients.some(item=>!compact(item.name) ||
      !raw.includes(compact(item.name)) || (item.parent && !raw.includes(compact(item.parent))));
  const {rows,basis}=table;
  if (!basis) return 'INCOMPLETE_TABLE';
  const values=new Map(rows.map(r=>[r.name,r]));
  const blocked=new Set<number>();
  let reason='';
  function flag(index:number,code:string) {
    blocked.add(index);
    if(!reason) reason=code;
  }
  const mass=/^每([\d.]+)克$/.exec(basis);
  const single=label.nutrition.columns.length===2 && /NRV|营养素参考值/i.test(label.nutrition.columns[1]);
  for(const [index,row] of rows.entries()){
    if(row.qualifier || row.needsReview) flag(index,'INCOMPLETE_TABLE');
    if(values.size!==rows.length && rows.filter(r=>r.name===row.name).length>1) flag(index,'CHECK_ROWS');
    const value=row.value;
    if(value===null || !Number.isFinite(value) || value<0) {flag(index,'INVALID_AMOUNT');continue;}
    const ref=reference.get(row.name);
    if ((ref && ref[0]!==row.unit) || (row.name==='糖' && row.unit!=='克')) flag(index,'CHECK_UNIT');
    if (mass && row.unit==='克' && value>Number(mass[1])) flag(index,'CHECK_AMOUNT');
    if (mass && row.unit==='毫克' && value>Number(mass[1])*1000) flag(index,'CHECK_AMOUNT');
    if(single && nrvMismatch(row.name,row.unit,value,row.nrv)) flag(index,'CHECK_NRV');
  }
  for(const [part,total] of [['糖','碳水化合物'],['饱和脂肪','脂肪']]){
    if (values.has(total) && (values.get(part)?.value??0)>(values.get(total)?.value??0)+0.1) {
      rows.forEach((r,i)=>{if(r.name===part || r.name===total) flag(i,'CHECK_SUBTOTAL');});
    }
  }
  if (label.nutrition.columns.length>2) assessNutrition(table).rows.forEach((r,i)=>{
    if (/不同计量列|多个含量列|含量列有缺失|主含量列/.test(r.assessment.detail)) flag(i,'CHECK_COLUMNS');
  });
  trace.reviewRows=Array.from(blocked);
  if(reason) return reason;
  if(['能量','蛋白质','脂肪','碳水化合物','钠'].some(n=>!values.has(n))) return 'CHECK_ROWS';
  return suspectIngredients ? 'INGREDIENT_MISMATCH' : 'OK';
}

interface WorkflowOutcome {
  label: FoodLabel | null;
  trace: AiTrace;
}

async function requestWorkflow(
  upload: { uploadId: string; fileID: string },
): Promise<WorkflowOutcome> {
  const started = Date.now();
  // 真实记录里工作流出现过 11 秒仍在排队，12 秒会过早放弃；留足轮询预算。
  const deadline = started + 20000;
  const trace: AiTrace = {
    submit: { ok: false, pending: false, code: '', elapsedMs: 0 },
    polls: 0,
    pollElapsedMs: 0,
    lastStatus: 'not_started',
    validation: 'NOT_RUN',
    fallbackReason: '',
    totalMs: 0,
  };
  let reply: any;

  try {
    const submitStart = Date.now();
    reply = await callFunction('recognizeFoodByAI', {
      ...upload,
      action: 'submit',
    });
    trace.submit = {
      ok: !!reply?.ok,
      pending: !!reply?.pending,
      code: String(reply?.code || (reply?.ok ? 'OK' : 'AI_FAILED')),
      elapsedMs: Date.now() - submitStart,
    };
    trace.lastStatus = reply?.pending
      ? 'pending'
      : reply?.ok
        ? 'completed'
        : 'failed';

    while (reply?.ok && reply.pending && Date.now() + 1000 < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 950));
      const pollStart = Date.now();
      reply = await callFunction('recognizeFoodByAI', {
        ...upload,
        action: 'poll',
      });
      trace.polls += 1;
      trace.pollElapsedMs += Date.now() - pollStart;
      trace.lastStatus = reply?.pending
        ? 'pending'
        : reply?.ok
          ? 'completed'
          : 'failed';
    }
    if (reply?.ok && reply.pending) {
      trace.fallbackReason = 'AI_POLL_TIMEOUT';
    }
  } catch (error) {
    trace.fallbackReason = 'AI_REQUEST_FAILED';
    if (!trace.submit.code) trace.submit.code = 'REQUEST_FAILED';
  }

  const usage = reply?.usage;
  if (
    usage &&
    Number.isFinite(Number(usage.input)) &&
    Number.isFinite(Number(usage.output))
  ) {
    trace.usage = {
      input: Number(usage.input),
      output: Number(usage.output),
    };
  }

  const label: FoodLabel | undefined = reply?.ok ? reply.label : undefined;

  if (!label) {
    if (!trace.fallbackReason) {
      trace.fallbackReason = String(reply?.code || 'AI_INVALID');
    }
    trace.validation = 'NOT_RUN';
    trace.totalMs = Date.now() - started;
    return { label: null, trace };
  }

  try {
    const ingredientsRaw = String(label.ingredientsRaw || '');
    const uncertainFields = Array.isArray(label.uncertainFields)
      ? label.uncertainFields
      : null;
    const nutrition = label.nutrition;

    if (!ingredientsRaw.trim()) {
      trace.validation = 'NO_INGREDIENTS';
    } else if (!uncertainFields) {
      trace.validation = 'INVALID_LABEL';
    } else if (!uncertainFields.every(s=>/^(nutrition[.\[]|nutrition$|allergensRaw$|productName$|brand$|category$|foodForm$|formEvidence$|netWeight$)/.test(s))) {
      trace.validation = 'UNCERTAIN_FIELDS';
      trace.allergyUnclear=true;
    } else if (
      !nutrition ||
      !Array.isArray(nutrition.columns) ||
      !Array.isArray(nutrition.rows)
    ) {
      trace.validation = 'INVALID_LABEL';
    } else {
      trace.allergyUnclear=uncertainFields.includes('allergensRaw');
      const rows=nutrition.rows.filter(nutrientRow);
      const filtered={...label,nutrition:{...nutrition,rows}};
      for(const field of ['productName','category','netWeight','brand','foodForm','formEvidence'] as const){
        if(uncertainFields.includes(field)) filtered[field]='';
      }
      const uncertain=uncertainFields.filter(s=>{
        const index=/^nutrition\.rows\[(\d+)\]/.exec(s)?.[1];
        return s.startsWith('nutrition') && (index===undefined || !nutrition.rows[+index] || nutrientRow(nutrition.rows[+index]));
      });
      if(uncertain.length || !rows.length){
        const indices=uncertain.map(s=>Number(/^nutrition\.rows\[(\d+)\]/.exec(s)?.[1]));
        const specific=indices.length && indices.every(i=>Number.isInteger(i)&&i<nutrition.rows.length);
        const names=specific?Array.from(new Set(indices.map(i=>nutrition.rows[i].name))).slice(0,3).join('、'):'';
        trace.retakeHint=names?'请补拍营养表，拍清'+names+'所在行和表头。':'请补拍完整营养表，包括表头和最右列。';
        trace.validation='RETAKE_NUTRITION';
        trace.totalMs=Date.now()-started;
        const kept={...filtered,nutrition:{columns:nutrition.columns,rows:specific?
          nutrition.rows.filter((row,i)=>!indices.includes(i) && nutrientRow(row)):[]}};
        const parsed=workflowTable(kept,true);
        if(parsed.found && parsed.basis) reviewReason(kept,parsed,trace);
        return {label:kept,trace};
      }
      // 仅缺尾列时保留原来的列位置，禁止把百分比左移成含量。
      for(const row of rows){
        if(row.cells.length===1 && nutrition.columns.length===2 &&
          /NRV|参考值/i.test(nutrition.columns[1]) && !/%|％/.test(row.cells[0])){
          filtered.nutrition.rows=filtered.nutrition.rows.map(r=>r===row?{...r,cells:[r.cells[0],'']}:r);
        }
      }
      const table = workflowTable(filtered,true);
      // 解析器还原碎列表头后，让校验使用还原的列和行号。
      if(rows.length && nutrition.columns.length===3 && table.columnLabels?.length===2 &&
          table.rows.length===rows.length+1 && table.rows[0].name==='能量' &&
          table.rows.every(r=>r.displayCells?.length===2)){
        filtered.nutrition={columns:table.columnLabels,rows:table.rows.map(r=>({name:r.name,cells:r.displayCells!}))};
      }
      // 同步解析器拆出的首两行，让后续校验和逐行核对使用相同下标。
      if (table.rows.length===rows.length+1 && table.rows[0].name==='能量' &&
          table.rows[1].name==='蛋白质' && rows[0].cells.length===2 &&
          table.rows.slice(0,2).every(r=>r.displayCells?.length===2)) {
        filtered.nutrition.rows=[
          ...table.rows.slice(0,2).map(r=>({name:r.name,cells:r.displayCells!})),
          ...filtered.nutrition.rows.slice(1)
        ];
      }
      if (
        !table.found || filtered.nutrition.rows.some(row=>row.cells.length!==filtered.nutrition.columns.length) ||
        table.rows.length !== filtered.nutrition.rows.length
      ) {
        trace.validation = 'PARSE_MISMATCH';
      } else if (table.rows.some((row) => row.value == null)) {
        trace.validation = 'VALUE_MISSING';
      } else {
        trace.validation = reviewReason(filtered,table,trace);
        trace.totalMs = Date.now() - started;
        return { label:filtered, trace };
      }
    }
  } catch (error) {
    trace.validation = 'INVALID_LABEL';
  }

  if (trace.validation !== 'OK') {
    trace.fallbackReason = trace.validation;
  }
  trace.totalMs = Date.now() - started;
  return { label: trace.validation === 'OK' ? label : null, trace };
}
