import fs from 'node:fs';
import path from 'node:path';

export const root = path.resolve(import.meta.dirname, '../..');

export const libraryPaths = {
  ingredients: path.join(root, 'database/ingredients.json'),
  sources: path.join(root, 'database/sources.json'),
  meta: path.join(root, 'database/library-meta.json'),
};

export function loadLibrary() {
  return {
    ingredients: JSON.parse(fs.readFileSync(libraryPaths.ingredients, 'utf8')),
    sources: JSON.parse(fs.readFileSync(libraryPaths.sources, 'utf8')),
    meta: JSON.parse(fs.readFileSync(libraryPaths.meta, 'utf8')),
  };
}

function normalizeName(name) {
  return String(name).normalize('NFKC').trim().toLowerCase().replace(/\s+/g, '');
}

const REQUIRED_INGREDIENT_FIELDS = [
  'id',
  'standardName',
  'category',
  'plainExplanation',
  'commonUses',
  'conditions',
  'version',
  'updatedAt',
];

export function validateLibrary({ ingredients, sources, meta }) {
  const errors = [];

  if (!Array.isArray(sources) || sources.length === 0) {
    errors.push('sources.json 为空');
  }
  if (!Array.isArray(ingredients) || ingredients.length === 0) {
    errors.push('ingredients.json 为空');
  }

  const sourceIds = new Set();
  for (const source of sources || []) {
    for (const field of ['id', 'title', 'issuer', 'url', 'publishedAt']) {
      if (!source[field]) {
        errors.push(`来源 ${source.id || '(无 id)'} 缺少字段 ${field}`);
      }
    }
    if (source.url && !/^https?:\/\//.test(source.url)) {
      errors.push(`来源 ${source.id} 的 url 不是真实网址：${source.url}`);
    }
    if (sourceIds.has(source.id)) {
      errors.push(`来源 id 重复：${source.id}`);
    }
    sourceIds.add(source.id);
  }

  const ingredientIds = new Set();
  const nameOwners = new Map();
  (ingredients || []).forEach((item, index) => {
    const label = item.id || `第 ${index + 1} 条`;
    for (const field of REQUIRED_INGREDIENT_FIELDS) {
      if (!item[field]) {
        errors.push(`${label} 缺少字段 ${field}`);
      }
    }
    if (item.status !== 'approved' && item.status !== 'draft') {
      errors.push(`${label} 的 status 只能是 approved 或 draft`);
    }
    if (ingredientIds.has(item.id)) {
      errors.push(`解释 id 重复：${item.id}`);
    }
    ingredientIds.add(item.id);

    const names = [item.standardName, ...(item.aliases || [])];
    for (const name of names) {
      if (!name) {
        errors.push(`${label} 含空别名`);
        continue;
      }
      const key = normalizeName(name);
      if (nameOwners.has(key) && nameOwners.get(key) !== item.id) {
        errors.push(`名称冲突：“${name}”同时属于 ${nameOwners.get(key)} 与 ${item.id}`);
      } else if (!nameOwners.has(key)) {
        nameOwners.set(key, item.id);
      }
    }

    if (item.status === 'approved') {
      if (!Array.isArray(item.sourceRefs) || item.sourceRefs.length === 0) {
        errors.push(`${label} 为 approved，但没有关联来源`);
      }
      for (const ref of item.sourceRefs || []) {
        if (!sourceIds.has(ref.sourceId)) {
          errors.push(`${label} 引用了不存在的来源：${ref.sourceId}`);
        }
        if (!ref.section) {
          errors.push(`${label} 引用来源 ${ref.sourceId} 时缺少对应章节`);
        }
      }
    }
  });

  const approved = (ingredients || []).filter((item) => item.status === 'approved').length;
  const draft = (ingredients || []).filter((item) => item.status === 'draft').length;
  if (meta.total !== (ingredients || []).length) {
    errors.push(`library-meta.total=${meta.total} 与实际条数 ${(ingredients || []).length} 不一致`);
  }
  if (meta.approved !== approved || meta.draft !== draft) {
    errors.push(`library-meta 的 approved/draft 计数与实际不一致`);
  }
  if (!meta.coverage) {
    errors.push('library-meta 缺少覆盖范围说明');
  }

  return errors;
}
