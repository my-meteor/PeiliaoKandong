import fs from 'node:fs';
import path from 'node:path';
import { loadLibrary, root, validateLibrary } from './lib/library.mjs';

const library = loadLibrary();
const errors = validateLibrary(library);

if (errors.length > 0) {
  console.error('解释库校验失败，未生成导入文件：');
  for (const error of errors) {
    console.error(`- ${error}`);
  }
  process.exit(1);
}

const outputDir = path.join(root, 'database/import');
const cloudOutputDir = path.join(outputDir, 'cloud');
fs.mkdirSync(outputDir, { recursive: true });
fs.mkdirSync(cloudOutputDir, { recursive: true });

function writeJsonLinesTo(dir, fileName, records) {
  const content = records.map((record) => JSON.stringify(record)).join('\n');
  fs.writeFileSync(path.join(dir, fileName), `${content}\n`, 'utf8');
}

function writeJsonLines(fileName, records) {
  writeJsonLinesTo(outputDir, fileName, records);
}

const sourceRecords = library.sources.map((source) => ({
  _id: source.id,
  title: source.title,
  issuer: source.issuer,
  url: source.url,
  publishedAt: source.publishedAt,
  effectiveAt: source.effectiveAt || '',
  note: source.note || '',
}));

const ingredientRecords = library.ingredients.map((item) => ({
  _id: item.id,
  standardName: item.standardName,
  aliases: item.aliases || [],
  category: item.category,
  plainExplanation: item.plainExplanation,
  commonUses: item.commonUses,
  conditions: item.conditions,
  sourceRefs: item.sourceRefs || [],
  status: item.status,
  reviewMethod: item.reviewMethod,
  version: item.version,
  updatedAt: item.updatedAt,
}));

writeJsonLines('sources.jsonl', sourceRecords);
writeJsonLines('ingredients.jsonl', ingredientRecords);

// 云开发控制台导入通常只接受 .json/.csv 扩展名，内容仍是一行一个 JSON 对象。
writeJsonLinesTo(cloudOutputDir, 'sources.json', sourceRecords);
writeJsonLinesTo(cloudOutputDir, 'ingredients.json', ingredientRecords);

console.log(`已生成 database/import/sources.jsonl（${sourceRecords.length} 条）`);
console.log(`已生成 database/import/ingredients.jsonl（${ingredientRecords.length} 条）`);
console.log(`已生成 database/import/cloud/sources.json（${sourceRecords.length} 条）`);
console.log(`已生成 database/import/cloud/ingredients.json（${ingredientRecords.length} 条）`);
