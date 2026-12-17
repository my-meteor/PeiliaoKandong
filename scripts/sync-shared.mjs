import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');

// 1. 用 shared/engine/tsconfig.json 编译到 build/shared-engine
execSync('npx tsc -p shared/engine/tsconfig.json', { cwd: root, stdio: 'inherit' });

// 2. 同步到小程序和云函数消费方
const source = path.join(root, 'build/shared-engine');
const targets = ['miniprogram/shared/engine', 'cloudfunctions/shared/engine'];

for (const target of targets) {
  const dest = path.join(root, target);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(source, dest, { recursive: true });
}

// 3. 每个云函数单独部署，必须把共享引擎和云端公共代码放进函数目录
const cloudFunctionNames = [
  'explainIngredients',
  'getIngredientDetail',
  'recognizeLabel',
  'recognizeFoodByAI',
  'recognizeNutritionTable',
  'createImageUpload',
  'finishImageUpload',
  'cleanupImageUploads',
];
const cloudSharedSource = path.join(root, 'shared/cloud');

for (const functionName of cloudFunctionNames) {
  const functionDir = path.join(root, 'cloudfunctions', functionName);
  fs.mkdirSync(functionDir, { recursive: true });

  const engineDest = path.join(functionDir, 'shared/engine');
  fs.rmSync(engineDest, { recursive: true, force: true });
  fs.mkdirSync(engineDest, { recursive: true });
  fs.cpSync(source, engineDest, { recursive: true });

  const cloudDest = path.join(functionDir, 'shared/cloud');
  fs.rmSync(cloudDest, { recursive: true, force: true });
  fs.mkdirSync(cloudDest, { recursive: true });
  fs.cpSync(cloudSharedSource, cloudDest, {
    recursive: true,
    filter: (file) => !file.endsWith('.test.mjs'),
  });
}

// 4. 生成小程序本地模式使用的解释库数据（避免在页面里直接读取 JSON）
const databaseDir = path.join(root, 'database');
const dataDir = path.join(root, 'miniprogram/data');
const readJson = (name) =>
  JSON.parse(fs.readFileSync(path.join(databaseDir, name), 'utf8'));

const payload = {
  ingredients: readJson('ingredients.json'),
  sources: readJson('sources.json'),
  meta: readJson('library-meta.json'),
};

fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(
  path.join(dataDir, 'library.js'),
  `// 由 npm run sync:shared 从 database/*.json 生成，勿手改。\nmodule.exports = ${JSON.stringify(payload, null, 2)};\n`,
  'utf8',
);

console.log(`共享引擎已同步到：${[...targets, ...cloudFunctionNames.map((name) => `${name}/shared`)]
  .join('、')}`);
console.log('本地解释库数据已生成：miniprogram/data/library.js');
