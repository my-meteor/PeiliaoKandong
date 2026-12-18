import { nutrientTable } from './nutrient-filter';
import { inferForm } from './food-form';
import { checkReadings } from './nutrition-edit';
import { assessNutrition, extractIngredientSection, NUTRITION_ASSESSMENT_SOURCE, nutritionNeedsReview, hashText, normalizeName, matchIngredients, parseIngredients, parseNutritionTable } from '../shared/engine/index';
import type { AssessedNutritionTable, NutritionAssessmentOptions, NutritionTable } from '../shared/engine/index';
import type { NutritionRecognitionStep } from './photo-analysis';
import type {
  IngredientNode,
  MatchResult,
  NodeMatch,
  ParseResult,
  SourceRecord,
} from '../shared/engine/types';
import { ingredients, sources } from '../data/library.js';
import { buildHighlights } from './result-highlights';
import { foodScore } from './food-score';
import { allergenView } from './allergens';

export const MAX_TEXT_LENGTH = 2000;

export type AnalysisFailureCode =
  | 'EMPTY_TEXT'
  | 'TEXT_TOO_LONG'
  | 'PARSE_FAILED'
  | 'LIBRARY_NOT_READY'
  | 'NETWORK_ERROR'
  | 'TIMEOUT'
  | 'CLOUD_NOT_CONFIGURED'
  | 'DUPLICATE_SUBMIT'
  | 'RATE_LIMITED'
  | 'UNAUTHORIZED'
  | 'INVALID_INPUT'
  | 'INTERNAL_ERROR'
  | 'NOT_FOUND'
  | 'EXPIRED';

export interface AnalysisPayload {
  barcode?:import('./barcode').BarcodeInfo;
  originalNutrition?: NutritionTable;
  retakeHint?:string;
  allergenStatement?:string;
  product?: Partial<Record<'productName'|'brand'|'category'|'netWeight'|'claim'|'foodForm'|'formEvidence',string>>;
  aiIngredients?: {name:string;parent:string;explanationDraft:string}[];
  confirmedIngredients?: string[];
  text: string;
  textHash: string;
  taskId: string;
  requestId: string;
  createdAt: number;
  parse: ParseResult;
  match: MatchResult;
  nutrition?: NutritionTable;
  nutritionDebug?: string;
  recognitionSteps?: NutritionRecognitionStep[];
}

export interface AnalysisFailure {
  ok: false;
  code: AnalysisFailureCode;
  message: string;
  canUseLocal: boolean;
}

export interface AnalysisSuccess {
  ok: true;
  analysis: AnalysisPayload;
}

export type AnalysisOutcome = AnalysisSuccess | AnalysisFailure;

export interface AnalyzeOptions {
  requestId?: string;
  /** 云端失败时强制改走本地解析；1.6 接入云端后生效。 */
  forceLocal?: boolean;
}

let currentAnalysis: AnalysisPayload | null = null;
let latestDraftText = '';
let sequence = 0;
const submissionCache = new Map<string, AnalysisPayload>();
const MAX_CACHE_SIZE = 20;

function nextSequence(): number {
  sequence += 1;
  return sequence;
}

export function createRequestId(): string {
  const now = Date.now().toString(36);
  const suffix = Math.random().toString(36).slice(2, 8);
  return `req-${now}-${nextSequence().toString(36)}-${suffix}`;
}

function createLocalTaskId(now: number): string {
  return `local-${now.toString(36)}-${nextSequence().toString(36)}`;
}

function fail(
  code: AnalysisFailureCode,
  message: string,
  canUseLocal = false,
): AnalysisFailure {
  return { ok: false, code, message, canUseLocal };
}

function rememberSubmission(requestId: string, payload: AnalysisPayload): void {
  if (submissionCache.size >= MAX_CACHE_SIZE) {
    const oldest = submissionCache.keys().next().value;
    if (oldest !== undefined) submissionCache.delete(oldest);
  }
  submissionCache.set(requestId, payload);
}

/** 本地模式：解析 + 匹配已审核解释库。 */
export function analyzeText(text: string, requestId?: string): AnalysisPayload {
  const trimmed = text.trim();
  const now = Date.now();
  const id = requestId ? requestId : createRequestId();
  const parse = parseIngredients({ text: trimmed });
  const match = matchIngredients({ nodes: parse.nodes, library: ingredients });
  return {
    text: trimmed,
    textHash: hashText(trimmed),
    taskId: createLocalTaskId(now),
    requestId: id,
    createdAt: now,
    parse,
    match,
  };
}

/**
 * 提交前的统一入口：校验输入、处理解析失败，并按 requestId 做本地幂等。
 * 云端尚未接入时 forceLocal 无副作用；1.6 接入后由调用方决定是否走本地。
 */
export function analyzeTextSafe(
  text: string,
  options: AnalyzeOptions = {},
): AnalysisOutcome {
  const trimmed = text.trim();
  if (trimmed === '') {
    return fail('EMPTY_TEXT', '请先粘贴或输入配料文字。');
  }
  if (trimmed.length > MAX_TEXT_LENGTH) {
    return fail('TEXT_TOO_LONG', `文字超过 ${MAX_TEXT_LENGTH} 字，请分段核对。`);
  }
  if (ingredients.length === 0) {
    return fail('LIBRARY_NOT_READY', '解释库未初始化，请稍后重试。');
  }

  const requestId = options.requestId ? options.requestId : createRequestId();
  const cached = submissionCache.get(requestId);
  if (cached) {
    if (cached.textHash === hashText(trimmed)) {
      return { ok: true, analysis: cached };
    }
    return fail('DUPLICATE_SUBMIT', '该请求已用于另一段文字，请重新提交。');
  }

  try {
    const analysis = analyzeText(trimmed, requestId);
    rememberSubmission(requestId, analysis);
    return { ok: true, analysis };
  } catch {
    return fail('PARSE_FAILED', '解析失败，请核对文字后重试。');
  }
}

export function setDraftText(text: string): void {
  latestDraftText = text.trim();
}

export function getDraftText(): string {
  return latestDraftText;
}

// 对比临时使用单品详情页，离开时同时还原原始分析与编辑草稿。
export function preserveAnalysis(){
  const saved=currentAnalysis, draft=latestDraftText;
  return ()=>{currentAnalysis=saved;latestDraftText=draft;};
}

export function setCurrentAnalysis(payload: AnalysisPayload): void {
  currentAnalysis = payload;
  latestDraftText = payload.text;
}

export function getCurrentAnalysis(): AnalysisPayload | null {
  return currentAnalysis;
}

export function getValidCurrentAnalysis(): AnalysisPayload | null {
  if (!currentAnalysis) return null;
  return currentAnalysis.textHash === hashText(latestDraftText)
    ? currentAnalysis
    : null;
}

export function isCurrentAnalysisStale(): boolean {
  if (!currentAnalysis) return false;
  return currentAnalysis.textHash !== hashText(latestDraftText);
}

export function findSource(sourceId: string): SourceRecord | null {
  const found = sources.find((item) => item.id === sourceId);
  return found ? found : null;
}

function flattenNodes(nodes: IngredientNode[]): IngredientNode[] {
  const result: IngredientNode[] = [];
  const visit = (list: IngredientNode[]): void => {
    for (const node of list) {
      result.push(node);
      visit(node.children);
    }
  };
  visit(nodes);
  return result;
}

export interface PreviewItemView {
  id: string;
  name: string;
  indent: number;
  tag: string;
  extra: string;
  needsReview: boolean;
}

export interface PreviewIssueView {
  key: string;
  name: string;
  rawText: string;
  message: string;
}

export interface VerifyPreviewView {
  empty: boolean;
  emptyText: string;
  total: number;
  items: PreviewItemView[];
  issues: PreviewIssueView[];
  hintText: string;
  failed: boolean;
}

export function buildVerifyPreview(text: string): VerifyPreviewView {
  if (text.trim() === '') {
    return {
      empty: true,
      emptyText: '粘贴或输入配料文字后，这里会自动显示拆分结果。',
      total: 0,
      items: [],
      issues: [],
      hintText: '',
      failed: false,
    };
  }

  let parse: ParseResult;
  try {
    parse = parseIngredients({ text });
  } catch {
    return {
      empty: true,
      emptyText: '解析失败，请核对文字后重试。',
      total: 0,
      items: [],
      issues: [],
      hintText: '',
      failed: true,
    };
  }
  const nodes = flattenNodes(parse.nodes);
  const items: PreviewItemView[] = nodes.map((node) => {
    let tag = '';
    if (node.role === 'category') tag = '类别';
    else if (node.bracketKind === 'content') tag = '含量说明';
    else if (node.bracketKind === 'qualifier') tag = '限定说明';
    else if (node.children.length > 0) tag = `${node.children.length} 项子配料`;

    return {
      id: node.id,
      name: node.name || node.rawText,
      indent: node.depth * 28,
      tag,
      extra: node.bracketText ? `括号内容：${node.bracketText}` : '',
      needsReview: node.needsReview,
    };
  });

  const issues: PreviewIssueView[] = [];
  for (const node of nodes) {
    if (node.issues.length === 0) continue;
    issues.push({
      key: node.id,
      name: node.name || node.rawText,
      rawText: node.rawText,
      message: node.issues.map((issue) => issue.message).join('；'),
    });
  }
  for (let index = 0; index < parse.issues.length; index += 1) {
    issues.push({
      key: `global-${index}`,
      name: '整体',
      rawText: '',
      message: parse.issues[index].message,
    });
  }

  const hintLabels = parse.packagingHints.map((hint) => hint.label);
  return {
    empty: nodes.length === 0,
    emptyText:
      nodes.length === 0
        ? hintLabels.length > 0
          ? `未识别到配料区，只找到包装提示：${hintLabels.join('、')}。仍可开始查看提示原文。`
          : '未识别到配料区文字，请核对是否包含“配料：”或“配料表：”。'
        : '',
    total: nodes.length,
    items,
    issues,
    hintText:
      hintLabels.length > 0 ? `已分离包装提示：${hintLabels.join('、')}` : '',
    failed: false,
  };
}

export interface ResultStatsView {
  label: string;
  value: string;
}

export interface ResultItemView {
  nodeId: string;
  name: string;
  rawText: string;
  indent: number;
  kind: 'category' | 'matched' | 'not-found' | 'ambiguous';
  productUse?: string;
  aiNote?: string;
  allergen?:string;
  tag: string;
  summary: string;
  uses: string;
  source: string;
  needsReview: boolean;
}

export interface AmbiguousItemView {
  key: string;
  name: string;
  rawText: string;
  message: string;
  candidates: string;
}

export interface PackagingHintView {
  key: string;
  label: string;
  text: string;
}

export interface SourceSummaryView {
  sourceId: string;
  title: string;
  issuer: string;
  publishedAt: string;
  effectiveAt: string;
  dateText: string;
  sectionsText: string;
}

export interface ResultView {
  foodContext:ReturnType<typeof inferForm>;
  ingredientOriginal:string;
  ingredientNames:string[];
  retakeHint:string;
  score:ReturnType<typeof foodScore>;
  allergens:ReturnType<typeof allergenView>;
  highlights: ReturnType<typeof buildHighlights>;
  ingredientChecks: {name:string; alternative:string; start:number}[];
  aiDrafts: {name:string;text:string;nodeId:string;brief:string;uses:string;allergen?:string}[];
  overview: string;
  simpleOverview: string;
  stats: ResultStatsView[];
  items: ResultItemView[];
  nutrition: AssessedNutritionTable;
  hasNutritionPreview:boolean;
  nutritionColumns: Array<{key:string;label:string}>;
  nutritionDisplayRows: Array<{estimated:boolean;tone:string;explanation:string;key:string;name:string;label:string;cells:Array<{key:string;text:string}>;assessment:AssessedNutritionTable['rows'][number]['assessment'];needsReview:boolean}>;
  nutritionAssessmentSource: typeof NUTRITION_ASSESSMENT_SOURCE;
  nutritionDebug: string;
  packagingHints: PackagingHintView[];
  reviewItems: PreviewIssueView[];
  ambiguousItems: AmbiguousItemView[];
  sources: SourceSummaryView[];
  hasItems: boolean;
  hasNutrition: boolean;
  showNutritionRaw: boolean;
  emptyItemsText: string;
  hasPackagingHints: boolean;
  hasReview: boolean;
  hasSources: boolean;
  taskId: string;
  textHash: string;
}

function candidateText(match: NodeMatch): string {
  return match.candidates.map((candidate) => candidate.standardName).join('、');
}

function sourceText(sourceRefs: Array<{ sourceId: string }>): string {
  const codes: string[] = [];
  for (const ref of sourceRefs) {
    const record = findSource(ref.sourceId);
    if (!record) {
      if (codes.indexOf(ref.sourceId) === -1) codes.push(ref.sourceId);
      continue;
    }
    const match = record.title.match(/（([^）]+)）|\(([^)]+)\)/);
    const code = match ? match[1] || match[2] : record.title;
    if (codes.indexOf(code) === -1) codes.push(code);
  }
  return codes.join('、');
}

// 只在明确的配料区内找单字差异，避免把品名、广告语或营养项目当成配料。
// 只提供候选，保留原文直到用户确认。
const corrections=new Map(Object.entries({
  '白砂塘':'白砂糖','白沙糖':'白砂糖','果葡糖桨':'果葡糖浆','麦芽糖桨':'麦芽糖浆',
  '葡萄糖桨':'葡萄糖浆','浓缩橙计':'浓缩橙汁','浓缩苹果计':'浓缩苹果汁',
  '柠檬酸纳':'柠檬酸钠','苯甲酸纳':'苯甲酸钠','碳酸氢纳':'碳酸氢钠','谷氨酸纳':'谷氨酸钠',
  '大豆磷酯':'大豆磷脂','大豆卵磷酯':'大豆卵磷脂','乳清蛋白份':'乳清蛋白粉',
  '小麦份':'小麦粉','花生由':'花生油','花生汕':'花生油','大豆汕':'大豆油','芝麻汕':'芝麻油',
  '麦芽糊睛':'麦芽糊精','食用香睛':'食用香精','脱脂乳份':'脱脂乳粉','全脂乳份':'全脂乳粉'
}));
const libraryNames=new Map<string,string>();
for(const entry of ingredients) if(entry.status==='approved'){
  for(const term of [entry.standardName,...(entry.aliases||[])]) libraryNames.set(normalizeName(term),entry.id);
}

function ingredientChecks(payload: AnalysisPayload): ResultView['ingredientChecks'] {
  const record = payload.recognitionSteps?.find(step => step.stage === '千问工作流');
  const section = record?.evidenceText ? extractIngredientSection(record.evidenceText) : null;
  const nodes = flattenNodes(payload.parse.nodes);
  const evidence = section?.found && section.text.length<=MAX_TEXT_LENGTH ? flattenNodes(parseIngredients({text:section.text}).nodes) : [];
  const checks: ResultView['ingredientChecks'] = [];
  const compact = (text:string) => text.replace(/\s/g, '');
  for (const node of nodes) {
    const name = compact(node.name);
    if (node.needsReview || node.role !== 'ingredient' || name.length < 2 ||
        payload.confirmedIngredients?.includes(node.name) ||
        nodes.filter(item => compact(item.name) === name).length !== 1 || !payload.text.startsWith(node.name,node.start)) continue;
    const key=libraryNames.get(normalizeName(name));
    const suggestion=corrections.get(name);
    if(!key && suggestion && libraryNames.has(normalizeName(suggestion)) &&
        !nodes.some(n=>compact(n.name)===suggestion)){
      checks.push({name:node.name,alternative:suggestion,start:node.start});
      continue;
    }
    if(!evidence.length || evidence.some(item=>compact(item.name)===name)) continue;
    const parent = nodes.find(item => item.id === node.parentId)?.name;
    const candidates = evidence.filter(item => {
      if (item.needsReview || item.role !== 'ingredient' || item.depth !== node.depth ||
          evidence.find(p => p.id === item.parentId)?.name !== parent) return false;
      const other = compact(item.name);
      if(nodes.some(n=>compact(n.name)===other)) return false;
      const otherKey=libraryNames.get(normalizeName(other));
      if(key && key===otherKey) return false;
      if(other.length===name.length) return !key && !!otherKey && name.length>=3 &&
        Array.from(name).filter((c,i)=>c!==other[i]).length===1;
      if(Math.abs(other.length-name.length)!==1) return false;
      const [longer, shorter] = other.length > name.length ? [other, name] : [name, other];
      return Array.from(longer).some((char,i) => /[一-龥]/.test(char) &&
        longer.slice(0,i) + longer.slice(i+1) === shorter);
    });
    if (candidates.length === 1 && payload.text.startsWith(node.name, node.start)) {
      checks.push({name:node.name, alternative:compact(candidates[0].name), start:node.start});
    }
  }
  return checks.filter(check => checks.filter(item => item.alternative === check.alternative).length === 1);
}

function brief(text:string) {
  const sentence=text.trim().split(/[。；]/)[0];
  return sentence.length>36 ? sentence.slice(0,35)+'…' : sentence;
}

function judgmentLabel(row:AssessedNutritionTable['rows'][number]) {
  const {level,detail,label}=row.assessment;
  if(row.reference) return row.reference.label;
  if(row.formReason) return '基准不明';
  if(level==='ungraded') return '暂无标准';
  if(level!=='pending') return label;
  if(detail.includes('2025版')) return '标准待支持';
  if(/食品形态|固体\/液体/.test(detail)) return '基准不明';
  if(detail.includes('反式脂肪')) return '缺关联值';
  if(/每份的重量|计量基准/.test(detail)) return '缺基准';
  if(/单位/.test(detail)) return '核对单位';
  if(detail.includes('能量值')) return '缺能量值';
  return '待核对';
}

// 路由和展示共用校验，避免被过滤的模型文本阻止查库。
function usableDrafts(payload:AnalysisPayload,checks:ResultView['ingredientChecks']){
  const accepted:{match:NodeMatch;text:string}[]=[];
  const context=[payload.product?.productName,payload.product?.category].join(' ').trim();
  for(const draft of payload.aiIngredients||[]){
    const name=draft.name?.trim();
    const text=draft.explanationDraft?.trim();
    if(!name || checks.some(c=>c.name===name) || payload.aiIngredients?.filter(x=>x.name.trim()===name).length!==1) continue;
    if (!text || text.length > 180 || /https?:|GB\s*[/T0-9]|治疗|致癌|建议|推荐|宜食|慎食|适量食用|少吃|多吃|少喝|多喝|购买|优先选择|值得|应当|尽量|最好|避免摄入|安全无害|降血|预防|治愈|减肥|无毒|绝对安全|适合人群/.test(text)) continue;
    if(!/[一-龥a-zA-Z]/.test(text) || /^(未知|无|暂无|未识别|无法判断|不详|暂无说明)[。！]?$/.test(text)) continue;
    const uses=text.match(/饮料|饮品|饼干|面包|酸奶|乳制品|糖果|果汁|酱料/g);
    if(context && uses && !uses.some(word=>context.includes(word)) && /^用于/.test(text)) continue;
    const matches=payload.match.matches.filter(m=>m.name===name);
    const match=matches[0];
    if(matches.length!==1 || match.needsReview || !['matched','not-found'].includes(match.status)) continue;
    accepted.push({match,text});
  }
  return accepted;
}

export function missingExplanations(payload:AnalysisPayload){
  const checks=ingredientChecks(payload);
  const explained=new Set(usableDrafts(payload,checks).map(d=>d.match.nodeId));
  return payload.match.matches.filter(m=>m.status==='not-found' && !m.needsReview &&
    !explained.has(m.nodeId) && !checks.some(c=>c.name===m.name));
}

export function buildResultView(payload: AnalysisPayload, assessmentOptions: NutritionAssessmentOptions = {}): ResultView {
  const checks = ingredientChecks(payload);
  const nodes=flattenNodes(payload.parse.nodes);
  const allergens=allergenView(nodes,payload.text,payload.allergenStatement,checks);
  const category=(name:string)=>allergens.hits.find(hit=>hit.name===name)?.groups || '';
  const items: ResultItemView[] = [];
  for (const match of payload.match.matches) {
    if (match.status !== 'matched' || !match.entry?.plainExplanation?.trim()) continue;
    items.push({
      nodeId: match.nodeId,
      name: match.name,
      rawText: match.rawText,
      indent: 0,
      kind: 'matched',
      allergen:category(match.name),
      tag: '',
      summary: brief(match.entry.plainExplanation),
      uses: brief(match.entry.commonUses),
      source: sourceText(match.entry.sourceRefs),
      needsReview: match.needsReview,
    });
  }

  const ambiguousItems: AmbiguousItemView[] = payload.match.matches
    .filter((match) => match.status === 'ambiguous')
    .map((match) => ({
      key: match.nodeId,
      name: match.name,
      rawText: match.rawText,
      message: match.message,
      candidates: candidateText(match),
    }));

  const reviewItems: PreviewIssueView[] = [];
  for (const node of flattenNodes(payload.parse.nodes)) {
    if (!node.needsReview) continue;
    reviewItems.push({
      key: node.id,
      name: node.name || node.rawText,
      rawText: node.rawText,
      message: node.issues.map((issue) => issue.message).join('；'),
    });
  }
  for (let index = 0; index < payload.parse.issues.length; index += 1) {
    reviewItems.push({
      key: `global-${index}`,
      name: '整体',
      rawText: '',
      message: payload.parse.issues[index].message,
    });
  }

  const sectionMap = new Map<string, string[]>();
  for (const match of payload.match.matches) {
    if (!match.entry) continue;
    for (const ref of match.entry.sourceRefs) {
      const sections = sectionMap.get(ref.sourceId);
      if (!sections) {
        sectionMap.set(ref.sourceId, [ref.section]);
      } else if (sections.indexOf(ref.section) === -1) {
        sections.push(ref.section);
      }
    }
  }

  const sourceViews: SourceSummaryView[] = [];
  sectionMap.forEach((sections, sourceId) => {
    const record = findSource(sourceId);
    const publishedAt = record ? record.publishedAt : '';
    const effectiveAt = record ? record.effectiveAt : '';
    const dateParts: string[] = [];
    if (publishedAt) dateParts.push(`发布：${publishedAt}`);
    if (effectiveAt) dateParts.push(`实施：${effectiveAt}`);
    sourceViews.push({
      sourceId,
      title: record ? record.title : sourceId,
      issuer: record ? record.issuer : '来源信息缺失',
      publishedAt,
      effectiveAt,
      dateText: dateParts.join(' · '),
      sectionsText: sections.join('；'),
    });
  });

  const stats: ResultStatsView[] = [
    { label: '已匹配', value: String(payload.match.summary.matchedCount) },
    { label: '未收录', value: String(payload.match.summary.notFoundCount) },
  ];
  if (payload.match.summary.ambiguousCount > 0) {
    stats.push({ label: '待确认', value: String(payload.match.summary.ambiguousCount) });
  }
  stats.push({ label: '待核对', value: String(payload.match.summary.needsReviewCount) });

  const hasPackagingHints = payload.parse.packagingHints.length > 0;
  const rawNutrition = checkReadings(nutrientTable(payload.nutrition || parseNutritionTable(payload.text)));
  const inferred=inferForm(rawNutrition.basis,payload.product);
  const options={...assessmentOptions,foodForm:inferred.form,formConflict:inferred.conflict};
  const estimates: Array<AssessedNutritionTable['rows'][number]['reference']>=[];
  const nutrition = assessNutrition(rawNutrition, {...options,
    inputMode:rawNutrition.modelChecked ? 'model' : payload.recognitionSteps?.length || rawNutrition.evidence ? 'ocr' : 'manual'},estimates);
  const hasNutritionPreview=rawNutrition.rows.some(row=>row.previewOnly && row.needsReview);
  // 仅在展示层按标签数字试算，不改变识别记录、正式判断和评分输入。
  const displayTable=hasNutritionPreview ? assessNutrition({...rawNutrition,
    needsReview:false,rows:rawNutrition.rows.map(row=>row.previewOnly && row.needsReview
      ? {...row,needsReview:false,confidence:undefined} : row)
  },{...options,inputMode:'manual'}) : nutrition;
  const nutritionColumns=(nutrition.columnLabels?.length?nutrition.columnLabels:[nutrition.basis||'含量','NRV%'])
    .map((label,index)=>({key:`column-${index}`,label}));
  const nutritionDisplayRows=nutrition.rows.map((row,index)=>{
    const ref=row.reference||estimates[index];
    const estimated=!!ref && !row.reference;
    const label=ref?.label||judgmentLabel(displayTable.rows[index]);
    return {key:`row-${index}`,name:row.name,estimated,label,
    tone:({高:'high',中:'medium',低:'low'} as Record<string,string>)[label] ||
      (displayTable.rows[index].assessment.level==='pending'?'pending':'neutral'),
    explanation:(row.userConfirmed?'已校正：':estimated?'识别值：':'包装标示：')+rawNutrition.basis+' '+row.displayValue+'\n'+
      (displayTable.rows[index].formReason?displayTable.rows[index].formReason+'\n':'')+
      (ref?'参考分级：'+ref.detail+'\n':'')+
      (assessmentOptions.standard==='GB28050-2025'?'标准说明：':'国标含量声称（2011 版）：')+row.assessment.detail,
    cells:(row.displayCells || [row.displayValue,row.displayNrv]).map((text,i)=>({key:`cell-${i}`,text})),
    assessment:displayTable.rows[index].assessment,needsReview:Boolean(row.needsReview)};});
  const aiDrafts: ResultView['aiDrafts'] = [];
  for(const {match,text} of usableDrafts(payload,checks)){
    const name=match.name;
    const parts=text.split(/[，。；]/).map(p=>p.trim()).filter(Boolean);
    const use=parts.slice(1).find(p=>/用于|用作|常见于|起到|可使/.test(p)) || '';
    const summary=brief(use?parts[0]:text);
    const item=items.find(i=>i.nodeId===match.nodeId);
    if(item){
      item.aiNote=text;
      item.summary=summary;
      item.tag='AI 解读';
      if(use) item.uses=brief(use);
      const contextual=parts.find(p=>/用于|起到|有助于|可使/.test(p) && /这款|本品|该产品|饮料|饮品|饼干|面包|酸奶|乳制品|糖果|果汁|酱料/.test(p));
      if(contextual) item.productUse=contextual+'。';
    } else {
      aiDrafts.push({name,text,nodeId:match.nodeId,brief:summary,uses:brief(use),allergen:category(name)});
    }
  }
  const explainedIds=new Set([...items,...aiDrafts].map(item=>item.nodeId));
  const matchedCount = items.length;
  const simpleOverview =
    matchedCount > 0
      ? `已整理 ${matchedCount} 项已收录配料的说明`
      : '暂时没有识别到已收录的配料';

  return {
    foodContext:inferred,
    score:foodScore(nutrition,[payload.product?.category,payload.product?.productName].join(' '),assessmentOptions.standard,inferred),
    allergens,
    retakeHint:payload.retakeHint || '',
    highlights:buildHighlights(payload,displayTable,checks,nodes.filter(n=>explainedIds.has(n.id))),
    ingredientOriginal:extractIngredientSection(payload.text).text,
    ingredientNames:nodes.map(node=>node.name).filter(Boolean),
    overview: payload.match.overview,
    simpleOverview,
    ingredientChecks: checks,
    aiDrafts,
    stats,
    items,
    nutrition,
    nutritionColumns,
    hasNutritionPreview,
    nutritionDisplayRows,
    nutritionAssessmentSource:NUTRITION_ASSESSMENT_SOURCE,
    nutritionDebug: payload.nutritionDebug || '',
    packagingHints: payload.parse.packagingHints.map((hint, index) => ({
      key: `${hint.label}-${index}`,
      label: hint.label,
      text: hint.text,
    })),
    reviewItems,
    ambiguousItems,
    sources: sourceViews,
    hasItems: items.length > 0,
    hasNutrition: nutrition.found || nutrition.rawText !== '',
    showNutritionRaw:
      nutrition.rawText !== '' &&
      nutritionNeedsReview(nutrition),
    emptyItemsText:
      '这张照片里的配料暂未收录，或文字没有识别清楚，可以重新拍照或手动输入。',
    hasPackagingHints,
    hasReview: reviewItems.length > 0 || ambiguousItems.length > 0,
    hasSources: sourceViews.length > 0,
    taskId: payload.taskId,
    textHash: payload.textHash,
  };
}

export interface DetailSourceView {
  key: string;
  title: string;
  issuer: string;
  publishedAt: string;
  effectiveAt: string;
  dateText: string;
  section: string;
  url: string;
  note: string;
}

export interface DetailView {
  found: boolean;
  hasEntry: boolean;
  name: string;
  rawText: string;
  standardName: string;
  matchedBy: string;
  explanation: string;
  commonUses: string;
  conditions: string;
  statusLabel: string;
  reviewMethod: string;
  version: string;
  updatedAt: string;
  message: string;
  candidateText: string;
  sources: DetailSourceView[];
  needsReview: boolean;
}

function emptyDetail(message: string): DetailView {
  return {
    found: false,
    hasEntry: false,
    name: '',
    rawText: '',
    standardName: '',
    matchedBy: '',
    explanation: '',
    commonUses: '',
    conditions: '',
    statusLabel: '',
    reviewMethod: '',
    version: '',
    updatedAt: '',
    message,
    candidateText: '',
    sources: [],
    needsReview: false,
  };
}

export function buildDetailMessage(message: string): DetailView {
  return emptyDetail(message);
}

export function buildDetailView(nodeId: string): DetailView {
  const analysis = getValidCurrentAnalysis();
  if (!analysis) {
    return emptyDetail(
      isCurrentAnalysisStale()
        ? '文字已修改，旧结果已失效，请返回核对页重新解读。'
        : '没有可展示的解读结果，请返回重新解析。',
    );
  }

  const match = analysis.match.matches.find((item) => item.nodeId === nodeId);
  if (!match) return emptyDetail('没有找到该成分的解读结果，请返回重新解析。');

  if (!match.entry) {
    return {
      found: true,
      hasEntry: false,
      name: match.name,
      rawText: match.rawText,
      standardName: '',
      matchedBy: '',
      explanation: '',
      commonUses: '',
      conditions: '',
      statusLabel: '',
      reviewMethod: '',
      version: '',
      updatedAt: '',
      message: match.message,
      candidateText: candidateText(match),
      sources: [],
      needsReview: match.needsReview,
    };
  }

  const entry = match.entry;
  const sourceViews: DetailSourceView[] = entry.sourceRefs.map((ref, index) => {
    const record = findSource(ref.sourceId);
    const publishedAt = record ? record.publishedAt : '';
    const effectiveAt = record ? record.effectiveAt : '';
    const dateParts: string[] = [];
    if (publishedAt) dateParts.push(`发布：${publishedAt}`);
    if (effectiveAt) dateParts.push(`实施：${effectiveAt}`);
    return {
      key: `${ref.sourceId}-${index}`,
      title: record ? record.title : ref.sourceId,
      issuer: record ? record.issuer : '来源信息缺失',
      publishedAt,
      effectiveAt,
      dateText: dateParts.join(' · '),
      section: ref.section,
      url: record ? record.url : '',
      note: record ? record.note : '',
    };
  });

  return {
    found: true,
    hasEntry: true,
    name: match.name,
    rawText: match.rawText,
    standardName: entry.standardName,
    matchedBy:
      match.method === 'alias'
        ? `库内别名“${match.matchedAlias}”`
        : '标准名称精确匹配',
    explanation: entry.plainExplanation,
    commonUses: entry.commonUses,
    conditions: entry.conditions,
    statusLabel: entry.reviewMethod?.includes('类别') ? '类别资料参考' : '来源核对通过',
    reviewMethod: entry.reviewMethod,
    version: entry.version,
    updatedAt: entry.updatedAt,
    message: '',
    candidateText: '',
    sources: sourceViews,
    needsReview: match.needsReview,
  };
}
