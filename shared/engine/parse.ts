import type {
  IngredientNode,
  PackagingHint,
  ParseIssue,
  ParseIssueCode,
  ParseOptions,
  ParseResult,
  ParseStats,
} from './types';

/** 顶层与括号内容共用的配料分隔符。 */
const TOP_LEVEL_SEPARATORS: ReadonlySet<string> = new Set([
  '、',
  '，',
  ',',
  ';',
  '；',
  '。',
]);

const OPEN_BRACKETS: ReadonlySet<string> = new Set(['（', '(']);
const CLOSE_BRACKETS: ReadonlySet<string> = new Set(['）', ')']);
const BRACKET_PAIRS: Readonly<Record<string, string>> = { '（': '）', '(': ')' };

/** 这些名称只是类别包裹，本身不是需要匹配的配料。 */
const CATEGORY_NAMES: ReadonlySet<string> = new Set(['食品添加剂', '复配食品添加剂']);

/** 支持“配料表：”“配料：”，允许出现在整段文字中。 */
const INGREDIENTS_PREFIX = /(配料表|配料)\s*[:：]\s*/;

/** 配料区结束标记；命中后剩余文字按包装提示处理。 */
const PACKAGING_MARKERS: readonly string[] = [
  '致敏物质提示',
  '致敏物质',
  '致敏原信息',
  '过敏原信息',
  '致敏原',
  '可能含有',
  '净含量',
  '保质期',
  '产品标准号',
  '产品标准代号',
  '生产日期',
  '贮存条件',
  '储存条件',
  '生产许可证编号',
  '执行标准',
  '食用方法',
  '温馨提示',
  '注意事项',
];

interface Range {
  start: number;
  end: number;
}

interface ParseContext {
  text: string;
  nextId: number;
}

interface MarkerHit {
  index: number;
  marker: string;
}

function trimRange(text: string, start: number, end: number): Range {
  let from = start;
  let to = end;
  while (from < to && /\s/.test(text[from])) from += 1;
  while (to > from && /\s/.test(text[to - 1])) to -= 1;
  return { start: from, end: to };
}

function pushRange(ranges: Range[], range: Range): void {
  if (range.end > range.start) ranges.push(range);
}

/** 只在括号层级为 0 的位置切分配料。 */
function splitTopLevel(text: string, from: number, to: number): Range[] {
  const ranges: Range[] = [];
  let depth = 0;
  let segmentStart = from;

  for (let i = from; i < to; i += 1) {
    const ch = text[i];
    if (OPEN_BRACKETS.has(ch)) {
      depth += 1;
    } else if (CLOSE_BRACKETS.has(ch)) {
      if (depth > 0) depth -= 1;
    } else if (depth === 0 && TOP_LEVEL_SEPARATORS.has(ch)) {
      pushRange(ranges, trimRange(text, segmentStart, i));
      segmentStart = i + 1;
    }
  }

  pushRange(ranges, trimRange(text, segmentStart, to));
  return ranges;
}

function findFirstOpen(text: string): number {
  const full = text.indexOf('（');
  const half = text.indexOf('(');
  if (full === -1) return half;
  if (half === -1) return full;
  return Math.min(full, half);
}

type BracketMatch =
  | { closeIndex: number }
  | { error: 'unclosed_bracket' | 'mismatched_bracket' };

function matchBracket(text: string, openIndex: number): BracketMatch {
  const stack: string[] = [];
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (OPEN_BRACKETS.has(ch)) {
      stack.push(ch);
      continue;
    }
    if (!CLOSE_BRACKETS.has(ch)) continue;

    const top = stack[stack.length - 1];
    if (!top || BRACKET_PAIRS[top] !== ch) return { error: 'mismatched_bracket' };
    stack.pop();
    if (stack.length === 0) return { closeIndex: i };
  }
  return { error: 'unclosed_bracket' };
}

function hasStrayClosing(text: string): boolean {
  let depth = 0;
  for (const ch of text) {
    if (OPEN_BRACKETS.has(ch)) {
      depth += 1;
    } else if (CLOSE_BRACKETS.has(ch)) {
      if (depth === 0) return true;
      depth -= 1;
    }
  }
  return false;
}

function hasTopLevelSeparator(text: string): boolean {
  let depth = 0;
  for (const ch of text) {
    if (OPEN_BRACKETS.has(ch)) {
      depth += 1;
    } else if (CLOSE_BRACKETS.has(ch)) {
      if (depth > 0) depth -= 1;
    } else if (depth === 0 && TOP_LEVEL_SEPARATORS.has(ch)) {
      return true;
    }
  }
  return false;
}

/** 含量说明：百分比或“≥/≤/约”等数量前缀。 */
function isContentBracket(content: string): boolean {
  if (/[%％]/.test(content)) return true;
  if (/^[≥≤><约≈]/.test(content)) return true;
  return false;
}

/** 限定说明：以…计、非转基因、含/不含、来源/天然等。 */
function isQualifierBracket(content: string): boolean {
  if (/以.{0,12}计$/.test(content)) return true;
  if (/转基因/.test(content)) return true;
  if (/^(含|含有|不含|未含|未添加|不添加|添加)/.test(content)) return true;
  if (/^(非|仅|限|适用于|用于|来源|天然|合成|提取)/.test(content)) return true;
  return false;
}

function addIssue(node: IngredientNode, code: ParseIssueCode, message: string): void {
  node.issues.push({ code, message });
  node.needsReview = true;
}

function collectPackagingHints(text: string, ingredientsStart: number): PackagingHint[] {
  const hits: MarkerHit[] = [];
  for (const marker of PACKAGING_MARKERS) {
    let index = text.indexOf(marker);
    while (index !== -1) {
      hits.push({ index, marker });
      index = text.indexOf(marker, index + marker.length);
    }
  }

  // 同一位置优先采用更长的段头，避免“致敏物质”和“致敏物质提示”重复。
  hits.sort((a, b) => a.index - b.index || b.marker.length - a.marker.length);

  const filtered: MarkerHit[] = [];
  let lastEnd = -1;
  for (const hit of hits) {
    if (hit.index < lastEnd) continue;
    filtered.push(hit);
    lastEnd = hit.index + hit.marker.length;
  }

  return filtered.map((hit, index) => {
    const start = hit.index;
    let end = index + 1 < filtered.length ? filtered[index + 1].index : text.length;
    // 位于配料前缀之前的提示，只截到前缀开始处，避免把配料区包进提示原文。
    if (ingredientsStart > start && ingredientsStart < end) end = ingredientsStart;
    return {
      label: hit.marker,
      text: text.slice(start, end).trim(),
      start,
      end,
    };
  });
}

function parseItem(
  ctx: ParseContext,
  range: Range,
  depth: number,
  parentId: string | null,
  order: number,
): IngredientNode {
  const { text } = ctx;
  const trimmed = trimRange(text, range.start, range.end);
  const rawText = text.slice(trimmed.start, trimmed.end);
  const node: IngredientNode = {
    id: `n${(ctx.nextId += 1)}`,
    rawText,
    name: rawText,
    start: trimmed.start,
    end: trimmed.end,
    depth,
    order,
    parentId,
    role: 'ingredient',
    bracketKind: null,
    bracketText: null,
    children: [],
    needsReview: false,
    issues: [],
  };

  if (!rawText) {
    addIssue(node, 'empty_item', '空配料片段');
    return node;
  }

  const openIndex = findFirstOpen(rawText);

  if (openIndex === -1) {
    if (hasStrayClosing(rawText)) {
      addIssue(node, 'unmatched_closing', '存在多余的右括号，无法确认配对');
    }
    if (CATEGORY_NAMES.has(node.name)) node.role = 'category';
    return node;
  }

  const name = rawText.slice(0, openIndex).trim();
  node.name = name || rawText;
  if (hasStrayClosing(rawText.slice(0, openIndex))) {
    addIssue(node, 'unmatched_closing', '括号前存在多余的右括号');
  }

  const matched = matchBracket(rawText, openIndex);
  if ('error' in matched) {
    if (matched.error === 'unclosed_bracket') {
      addIssue(node, 'unclosed_bracket', '括号未闭合，已保留原文待核对');
    } else {
      addIssue(node, 'mismatched_bracket', '括号类型不匹配，已保留原文待核对');
    }
    return node;
  }

  if (!name) addIssue(node, 'missing_name', '括号前缺少配料名称');
  if (rawText.slice(matched.closeIndex + 1).trim()) {
    addIssue(node, 'unexpected_trailing', '括号后仍有文字，已保留原文待核对');
  }

  const contentStart = trimmed.start + openIndex + 1;
  const contentEnd = trimmed.start + matched.closeIndex;
  const content = text.slice(contentStart, contentEnd).trim();

  if (!content) {
    addIssue(node, 'empty_bracket', '空括号，已保留原文待核对');
    return node;
  }

  if (isContentBracket(content)) {
    node.bracketKind = 'content';
    node.bracketText = content;
    return node;
  }

  if (!hasTopLevelSeparator(content) && isQualifierBracket(content)) {
    node.bracketKind = 'qualifier';
    node.bracketText = content;
    return node;
  }

  node.bracketKind = 'subingredients';
  node.bracketText = content;
  if (CATEGORY_NAMES.has(node.name)) node.role = 'category';

  node.children = splitTopLevel(text, contentStart, contentEnd).map((childRange, childOrder) =>
    parseItem(ctx, childRange, depth + 1, node.id, childOrder),
  );

  if (node.children.length === 0) {
    addIssue(node, 'unparseable', '括号内没有可识别的配料，已保留原文待核对');
  }

  return node;
}

/**
 * 把配料文字拆成保留原始顺序、原始文本和父子关系的配料树。
 * 不做名称匹配与解释，不猜测补全无法解析的片段。
 */
export function parseIngredients(options: ParseOptions): ParseResult {
  if (!options || typeof options.text !== 'string') {
    throw new TypeError('parseIngredients: text 必须是字符串');
  }

  const text = options.text;
  const prefixMatch = INGREDIENTS_PREFIX.exec(text);
  const regionStartRaw = prefixMatch ? prefixMatch.index + prefixMatch[0].length : 0;
  const packagingHints = collectPackagingHints(text, regionStartRaw);

  const firstHintAfterStart = packagingHints.find((hint) => hint.start >= regionStartRaw);
  const regionEndRaw = firstHintAfterStart ? firstHintAfterStart.start : text.length;
  const region = trimRange(text, regionStartRaw, Math.max(regionStartRaw, regionEndRaw));

  const issues: ParseIssue[] = [];
  const ctx: ParseContext = { text, nextId: 0 };
  const nodes = splitTopLevel(text, region.start, region.end).map((range, order) =>
    parseItem(ctx, range, 0, null, order),
  );

  if (!text.slice(region.start, region.end)) {
    issues.push({ code: 'no_ingredients', message: '未找到配料区文字' });
  } else if (nodes.length === 0) {
    issues.push({ code: 'unparseable', message: '配料区没有可识别的配料片段' });
  }

  let totalNodes = 0;
  let needsReviewNodes = 0;
  let categoryNodes = 0;
  const visit = (list: IngredientNode[]): void => {
    for (const node of list) {
      totalNodes += 1;
      if (node.needsReview) needsReviewNodes += 1;
      if (node.role === 'category') categoryNodes += 1;
      visit(node.children);
    }
  };
  visit(nodes);

  const stats: ParseStats = {
    totalNodes,
    topLevelNodes: nodes.length,
    needsReviewNodes,
    categoryNodes,
  };

  return {
    rawText: text,
    ingredientsText: text.slice(region.start, region.end),
    ingredientsStart: region.start,
    ingredientsEnd: region.end,
    nodes,
    packagingHints,
    needsReview: issues.length > 0 || needsReviewNodes > 0,
    issues,
    stats,
  };
}
