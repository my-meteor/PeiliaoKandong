/** 解析结果的数据结构。小程序端与云函数共用。 */

/** 括号内容的分类。 */
export type BracketKind = 'subingredients' | 'content' | 'qualifier';

/** 待核对原因。 */
export type ParseIssueCode =
  | 'no_ingredients'
  | 'empty_bracket'
  | 'unclosed_bracket'
  | 'mismatched_bracket'
  | 'unmatched_closing'
  | 'unexpected_trailing'
  | 'missing_name'
  | 'empty_item'
  | 'unparseable';

export interface ParseIssue {
  code: ParseIssueCode;
  message: string;
}

export interface IngredientNode {
  /** 稳定且在单次结果内唯一的节点 ID */
  id: string;
  /** 原文片段（含括号，去首尾空白） */
  rawText: string;
  /** 括号前的名称；无法拆出名称时等于原文 */
  name: string;
  /** 在原始输入中的起始位置（含） */
  start: number;
  /** 在原始输入中的结束位置（不含） */
  end: number;
  /** 层级，顶层为 0 */
  depth: number;
  /** 同级内的原始顺序，从 0 开始 */
  order: number;
  /** 父节点 ID，顶层为 null */
  parentId: string | null;
  /** category 表示“食品添加剂”等类别包裹，不应作为未收录成分展示 */
  role: 'ingredient' | 'category';
  /** 名称后括号的类别；无括号或括号不可用时为 null */
  bracketKind: BracketKind | null;
  /** 括号内原文（去首尾空白）；无括号时为 null */
  bracketText: string | null;
  children: IngredientNode[];
  /** 该节点自身是否有需要人工核对的问题 */
  needsReview: boolean;
  issues: ParseIssue[];
}

/** 从配料区截断出来的包装提示段落。 */
export interface PackagingHint {
  /** 命中的段头，如“致敏物质提示” */
  label: string;
  /** 原文摘录（去首尾空白） */
  text: string;
  /** 在原始输入中的起始位置 */
  start: number;
  /** 在原始输入中的结束位置（不含） */
  end: number;
}

export interface ParseStats {
  /** 全部节点数（含子配料） */
  totalNodes: number;
  /** 顶层节点数 */
  topLevelNodes: number;
  /** 需要核对的节点数 */
  needsReviewNodes: number;
  /** 类别包裹节点数 */
  categoryNodes: number;
}

export interface ParseResult {
  /** 用户输入的原始文字 */
  rawText: string;
  /** 分离出的配料区文字（去首尾空白） */
  ingredientsText: string;
  /** 配料区在原始输入中的起始位置 */
  ingredientsStart: number;
  /** 配料区在原始输入中的结束位置（不含） */
  ingredientsEnd: number;
  /** 顶层配料节点，children 递归保存子配料 */
  nodes: IngredientNode[];
  /** 配料区之后识别出的包装提示 */
  packagingHints: PackagingHint[];
  /** 整体是否需要人工核对 */
  needsReview: boolean;
  /** 结果级问题（如没有配料区） */
  issues: ParseIssue[];
  stats: ParseStats;
}

export interface ParseOptions {
  /** 原始配料文字 */
  text: string;
}

/** 解释库中的来源引用。 */
export interface SourceRef {
  sourceId: string;
  section: string;
}

/** 来源登记表条目（与 database/sources.json 的字段保持一致）。 */
export interface SourceRecord {
  id: string;
  title: string;
  issuer: string;
  url: string;
  publishedAt: string;
  effectiveAt: string;
  note: string;
}

/** 解释库条目（与 database/ingredients.json 的字段保持一致）。 */
export interface LibraryIngredient {
  id: string;
  standardName: string;
  aliases: string[];
  category: string;
  plainExplanation: string;
  commonUses: string;
  conditions: string;
  sourceRefs: SourceRef[];
  status: 'approved' | 'draft';
  reviewMethod: string;
  version: string;
  updatedAt: string;
}

export type MatchMethod = 'standard-name' | 'alias';
export type MatchStatus = 'matched' | 'not-found' | 'ambiguous' | 'category';
export type MatchCandidateReason = 'alias-conflict' | 'near-name' | 'near-alias';

/** 未自动采用、仅展示给用户核对的候选。 */
export interface MatchCandidate {
  ingredientId: string;
  standardName: string;
  /** 产生候选的标准名称或别名原文 */
  matchedText: string;
  reason: MatchCandidateReason;
}

export interface NodeMatch {
  nodeId: string;
  rawText: string;
  name: string;
  normalizedName: string;
  depth: number;
  order: number;
  parentId: string | null;
  role: 'ingredient' | 'category';
  status: MatchStatus;
  /** 命中方式；未命中时为 null */
  method: MatchMethod | null;
  /** 命中别名时记录库中别名原文 */
  matchedAlias: string | null;
  /** 命中时对应的解释库条目；未命中、歧义或类别包裹时为 null */
  entry: LibraryIngredient | null;
  /** 近似名称或歧义候选，均未自动采用 */
  candidates: MatchCandidate[];
  /** 面向界面的中性提示 */
  message: string;
  /** 继承解析阶段的待核对标记 */
  needsReview: boolean;
}

/** 解释库内部的别名冲突，用于提示数据需要核对。 */
export interface AliasConflict {
  alias: string;
  normalizedAlias: string;
  ingredientIds: string[];
  standardNames: string[];
}

export interface MatchSummary {
  /** 参与匹配的配料项数（不含类别包裹） */
  totalIngredients: number;
  matchedCount: number;
  notFoundCount: number;
  ambiguousCount: number;
  /** 复合配料数 */
  compoundCount: number;
  /** 复合配料直接包含的子配料数 */
  compoundChildCount: number;
  /** 类别包裹数（如“食品添加剂”） */
  categoryCount: number;
  /** 类别包裹直接包含的子配料数 */
  categoryChildCount: number;
  /** 带待核对标记的节点数 */
  needsReviewCount: number;
}

export interface MatchResult {
  matches: NodeMatch[];
  summary: MatchSummary;
  /** 只描述数量与结构的中性概览 */
  overview: string;
  /** 解释库中已存在的别名冲突 */
  aliasConflicts: AliasConflict[];
}

export interface MatchOptions {
  nodes: IngredientNode[];
  library: LibraryIngredient[];
}
