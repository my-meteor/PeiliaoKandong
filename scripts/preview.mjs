import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const engine = require(path.resolve(import.meta.dirname, '../build/shared-engine/index.js'));

const library = JSON.parse(
  fs.readFileSync(path.resolve(import.meta.dirname, '../database/ingredients.json'), 'utf8'),
).filter((item) => item.status === 'approved');

const sources = JSON.parse(
  fs.readFileSync(path.resolve(import.meta.dirname, '../database/sources.json'), 'utf8'),
);

const text = process.argv.slice(2).join(' ').trim();

if (!text) {
  console.log('用法：npm run preview -- "配料：小麦粉、白砂糖"');
  process.exit(1);
}

function collectSources(matches) {
  const sourceById = new Map(sources.map((source) => [source.id, source]));
  const used = new Map();
  const issues = [];

  for (const item of matches) {
    if (!item.entry) continue;

    const refs = item.entry.sourceRefs || [];
    if (refs.length === 0) {
      issues.push({
        ingredientId: item.entry.id,
        standardName: item.entry.standardName,
        message: 'approved 条目没有来源引用',
      });
      continue;
    }

    for (const ref of refs) {
      const source = sourceById.get(ref.sourceId);
      if (!source) {
        issues.push({
          ingredientId: item.entry.id,
          sourceId: ref.sourceId,
          message: '引用了不存在的来源',
        });
        continue;
      }

      const existing = used.get(ref.sourceId) || {
        id: source.id,
        title: source.title,
        issuer: source.issuer,
        url: source.url,
        publishedAt: source.publishedAt,
        effectiveAt: source.effectiveAt,
        note: source.note,
        sections: [],
      };

      if (ref.section && !existing.sections.includes(ref.section)) {
        existing.sections.push(ref.section);
      }

      used.set(ref.sourceId, existing);
    }
  }

  return { sources: [...used.values()], issues };
}

try {
  const parse = engine.parseIngredients({ text });
  const match = engine.matchIngredients({ nodes: parse.nodes, library });
  const resolved = collectSources(match.matches);
  console.log(
    JSON.stringify(
      {
        parse,
        match,
        sources: resolved.sources,
        sourceIssues: resolved.issues,
      },
      null,
      2,
    ),
  );
} catch (error) {
  console.log(`[解析失败] ${error.message}`);
}
