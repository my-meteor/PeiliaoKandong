/**
 * 配料解析引擎（唯一实现来源）。
 *
 * 小程序本地模式与云函数都通过 npm run sync:shared 使用同一份编译产物：
 * - miniprogram/shared/engine
 * - cloudfunctions/shared/engine
 */

export type {
  BracketKind,
  ParseIssueCode,
  ParseIssue,
  IngredientNode,
  PackagingHint,
  ParseStats,
  ParseResult,
  ParseOptions,
  SourceRef,
  SourceRecord,
  LibraryIngredient,
  MatchMethod,
  MatchStatus,
  MatchCandidateReason,
  MatchCandidate,
  NodeMatch,
  AliasConflict,
  MatchSummary,
  MatchResult,
  MatchOptions,
} from './types';

export { parseIngredients } from './parse';
export { extractIngredientSection } from './extract';
export type { IngredientExtraction } from './extract';
export {
  nutritionScore,
  pickBestNutrition,
  fillMissingNrv,
  verifyAiNutrition,
  nutritionNeedsReview,
  parseNutritionTable,
  parseNutritionTableCells,
  parseNutritionFromTables,
  parseNutritionFromLines,
  parseNutritionFromColumns,
} from './nutrition';
export type {
  NutritionCell,
  NutritionRow,
  NutritionTable,
  NutritionTableDetection,
  NutritionTextLine,
  NutritionPolygonPoint,
} from './nutrition';
export { matchIngredients, normalizeName } from './match';
export { hashText } from './hash';
export { parseGeometricNutrition, parseIndexedNutrition } from './nutrition-layout';
export { nutritionBasis } from './nutrition-schema';
export { findNutritionRegion } from './nutrition-region';
export type { NutritionRegion } from './nutrition-region';
export { assessNutrition, NUTRITION_ASSESSMENT_SOURCE } from './nutrition-assessment';
export type { FoodForm, NutritionLevel, NutritionAssessment, NutritionAssessmentOptions, AssessedNutritionTable } from './nutrition-assessment';

export const ENGINE_VERSION = '1.7.0';
