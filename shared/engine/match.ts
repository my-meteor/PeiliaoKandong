import type {
  AliasConflict,
  IngredientNode,
  LibraryIngredient,
  MatchCandidate,
  MatchOptions,
  MatchResult,
  MatchSummary,
  NodeMatch,
} from './types';

export const NOT_FOUND_MESSAGE = '暂未收录，建议核对名称';
export const AMBIGUOUS_MESSAGE = '存在多个候选，未自动采用，请核对名称';
const CATEGORY_MESSAGE = '类别包裹，不参与匹配';

interface AliasHit {
  entry: LibraryIngredient;
  alias: string;
}

interface NearEntry {
  entry: LibraryIngredient;
  text: string;
  normalized: string;
  kind: 'name' | 'alias';
}

interface LibraryIndex {
  standard: Map<string, LibraryIngredient>;
  aliases: Map<string, AliasHit[]>;
  aliasConflicts: AliasConflict[];
  near: NearEntry[];
}

/**
 * 名称规范化：去首尾空白、全角转半角、拉丁字母转小写。
 * 不做模糊替换、不做同义词替换。
 */
export function normalizeName(value: string): string {
  let result = '';
  for (const ch of value.trim()) {
    const code = ch.codePointAt(0);
    if (code === 0x3000) {
      result += ' ';
      continue;
    }
    if (code !== undefined && code >= 0xff01 && code <= 0xff5e) {
      result += String.fromCodePoint(code - 0xfee0);
      continue;
    }
    result += ch;
  }
  // OCR 常把同一中文名称切成若干块。保留英文词界、换行和原文坐标。
  return result.toLowerCase().replace(/([\u3400-\u9fff])[ \t]+(?=[\u3400-\u9fff])/g,'$1');
}

function uniqueById(hits: AliasHit[]): AliasHit[] {
  const map = new Map<string, AliasHit>();
  for (const hit of hits) {
    if (!map.has(hit.entry.id)) map.set(hit.entry.id, hit);
  }
  return Array.from(map.values());
}

function buildIndex(library: LibraryIngredient[]): LibraryIndex {
  const standard = new Map<string, LibraryIngredient>();
  const aliases = new Map<string, AliasHit[]>();
  const near: NearEntry[] = [];

  for (const entry of library) {
    if (entry.status !== 'approved') continue;

    const normalizedName = normalizeName(entry.standardName);
    if (normalizedName) {
      if (!standard.has(normalizedName)) standard.set(normalizedName, entry);
      near.push({ entry, text: entry.standardName, normalized: normalizedName, kind: 'name' });
    }

    const seenAlias = new Set<string>();
    for (const alias of entry.aliases) {
      const normalizedAlias = normalizeName(alias);
      if (!normalizedAlias || seenAlias.has(normalizedAlias)) continue;
      seenAlias.add(normalizedAlias);

      const hits = aliases.get(normalizedAlias);
      if (hits) {
        hits.push({ entry, alias });
      } else {
        aliases.set(normalizedAlias, [{ entry, alias }]);
      }
      near.push({ entry, text: alias, normalized: normalizedAlias, kind: 'alias' });
    }
  }

  const aliasConflicts: AliasConflict[] = [];
  for (const [normalizedAlias, hits] of aliases) {
    const unique = uniqueById(hits);
    if (unique.length > 1) {
      aliasConflicts.push({
        alias: unique[0].alias,
        normalizedAlias,
        ingredientIds: unique.map((hit) => hit.entry.id),
        standardNames: unique.map((hit) => hit.entry.standardName),
      });
    }
  }

  return { standard, aliases, aliasConflicts, near };
}

/** 判断是否为保守的近似名称，仅用于生成候选，不用于自动匹配。 */
function isNearName(a: string, b: string): boolean {
  if (a === b) return false;
  if (Math.min(a.length, b.length) < 2) return false;
  if (a.includes(b) || b.includes(a)) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  return withinEditDistance(a, b, 1);
}

function withinEditDistance(a: string, b: string, limit: number): boolean {
  if (Math.abs(a.length - b.length) > limit) return false;

  let previous: number[] = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current: number[] = new Array(b.length + 1);
    current[0] = i;
    let rowMin = current[0];

    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const value = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
      current[j] = value;
      if (value < rowMin) rowMin = value;
    }

    if (rowMin > limit) return false;
    previous = current;
  }

  return previous[b.length] <= limit;
}

function findNearCandidates(normalized: string, index: LibraryIndex): MatchCandidate[] {
  if (!normalized) return [];

  const found = new Map<string, MatchCandidate>();
  for (const item of index.near) {
    if (!item.normalized || item.normalized === normalized) continue;
    if (found.has(item.entry.id)) continue;
    if (!isNearName(normalized, item.normalized)) continue;

    found.set(item.entry.id, {
      ingredientId: item.entry.id,
      standardName: item.entry.standardName,
      matchedText: item.text,
      reason: item.kind === 'name' ? 'near-name' : 'near-alias',
    });
  }
  return Array.from(found.values());
}

function createBaseMatch(node: IngredientNode): NodeMatch {
  return {
    nodeId: node.id,
    rawText: node.rawText,
    name: node.name,
    normalizedName: normalizeName(node.name),
    depth: node.depth,
    order: node.order,
    parentId: node.parentId,
    role: node.role,
    status: 'not-found',
    method: null,
    matchedAlias: null,
    entry: null,
    candidates: [],
    message: NOT_FOUND_MESSAGE,
    needsReview: node.needsReview,
  };
}

function matchNode(node: IngredientNode, index: LibraryIndex): NodeMatch {
  const match = createBaseMatch(node);

  if (node.role === 'category') {
    match.status = 'category';
    match.message = CATEGORY_MESSAGE;
    return match;
  }

  const normalized = match.normalizedName;
  const standardEntry = normalized ? index.standard.get(normalized) : undefined;
  if (standardEntry) {
    match.status = 'matched';
    match.method = 'standard-name';
    match.entry = standardEntry;
    match.message = '';
    return match;
  }

  const aliasHits = normalized ? index.aliases.get(normalized) : undefined;
  if (aliasHits && aliasHits.length > 0) {
    const unique = uniqueById(aliasHits);
    if (unique.length === 1) {
      match.status = 'matched';
      match.method = 'alias';
      match.matchedAlias = unique[0].alias;
      match.entry = unique[0].entry;
      match.message = '';
      return match;
    }

    match.status = 'ambiguous';
    match.message = AMBIGUOUS_MESSAGE;
    match.candidates = unique.map((hit) => ({
      ingredientId: hit.entry.id,
      standardName: hit.entry.standardName,
      matchedText: hit.alias,
      reason: 'alias-conflict',
    }));
    return match;
  }

  match.candidates = findNearCandidates(normalized, index);
  return match;
}

function buildOverview(summary: MatchSummary): string {
  let text =
    `共拆分出 ${summary.totalIngredients} 项配料，` +
    `其中 ${summary.compoundCount} 项复合配料包含 ${summary.compoundChildCount} 项子配料；`;

  if (summary.categoryCount > 0) {
    text += `另有 ${summary.categoryCount} 个类别包裹包含 ${summary.categoryChildCount} 项子配料；`;
  }

  text += `已匹配 ${summary.matchedCount} 项，未收录 ${summary.notFoundCount} 项。`;

  if (summary.ambiguousCount > 0) {
    text += `另有 ${summary.ambiguousCount} 项存在歧义待核对。`;
  }
  return text;
}

/**
 * 用已审核解释库匹配解析树。
 * 顺序：标准名称精确匹配 → 已审核别名精确匹配 → 未收录（仅给候选，不自动采用）。
 */
export function matchIngredients(options: MatchOptions): MatchResult {
  if (!options || !Array.isArray(options.nodes) || !Array.isArray(options.library)) {
    throw new TypeError('matchIngredients: 需要 nodes 与 library 数组');
  }

  const index = buildIndex(options.library);
  const matches: NodeMatch[] = [];
  let compoundCount = 0;
  let compoundChildCount = 0;
  let categoryChildCount = 0;

  const visit = (nodes: IngredientNode[]): void => {
    for (const node of nodes) {
      matches.push(matchNode(node, index));
      if (node.role === 'category') {
        categoryChildCount += node.children.length;
      } else if (node.children.length > 0) {
        compoundCount += 1;
        compoundChildCount += node.children.length;
      }
      visit(node.children);
    }
  };
  visit(options.nodes);

  let totalIngredients = 0;
  let matchedCount = 0;
  let notFoundCount = 0;
  let ambiguousCount = 0;
  let categoryCount = 0;
  let needsReviewCount = 0;

  for (const match of matches) {
    if (match.needsReview) needsReviewCount += 1;
    if (match.role === 'category') {
      categoryCount += 1;
      continue;
    }
    totalIngredients += 1;
    if (match.status === 'matched') matchedCount += 1;
    else if (match.status === 'not-found') notFoundCount += 1;
    else if (match.status === 'ambiguous') ambiguousCount += 1;
  }

  const summary: MatchSummary = {
    totalIngredients,
    matchedCount,
    notFoundCount,
    ambiguousCount,
    compoundCount,
    compoundChildCount,
    categoryCount,
    categoryChildCount,
    needsReviewCount,
  };

  return {
    matches,
    summary,
    overview: buildOverview(summary),
    aliasConflicts: index.aliasConflicts,
  };
}
