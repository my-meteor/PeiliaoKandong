import type { LibraryIngredient, SourceRecord } from '../shared/engine/types';

export declare const ingredients: LibraryIngredient[];
export declare const sources: SourceRecord[];
export declare const meta: {
  version: string;
  updatedAt: string;
  coverage: string;
  categories: string[];
  excluded: string;
  reviewPolicy: string;
  total: number;
  approved: number;
  draft: number;
};
