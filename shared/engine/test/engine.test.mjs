import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const engine = require('../../../build/shared-engine/index.js');
const library = require('../../../database/ingredients.json').filter(
  (item) => item.status === 'approved',
);

function parse(text) {
  return engine.parseIngredients({ text });
}

function names(nodes) {
  return nodes.map((node) => node.name);
}

function assertSourceSlices(result) {
  const walk = (nodes) => {
    for (const node of nodes) {
      assert.equal(result.rawText.slice(node.start, node.end), node.rawText);
      assert.equal(node.rawText.trim(), node.rawText);
      walk(node.children);
    }
  };
  walk(result.nodes);
}

test('共享引擎可被小程序与云函数共同加载', () => {
  assert.equal(typeof engine.ENGINE_VERSION, 'string');
});

test('按原顺序拆出顶层配料并保留子配料父子关系', () => {
  const result = parse('配料：配料A、复合配料B（成分C、成分D）、配料E');

  assert.deepEqual(names(result.nodes), ['配料A', '复合配料B', '配料E']);
  assert.deepEqual(result.nodes.map((node) => node.order), [0, 1, 2]);

  const compound = result.nodes[1];
  assert.equal(compound.bracketKind, 'subingredients');
  assert.deepEqual(names(compound.children), ['成分C', '成分D']);
  for (const child of compound.children) {
    assert.equal(child.parentId, compound.id);
    assert.equal(child.depth, 1);
    assert.equal(child.role, 'ingredient');
  }

  assert.equal(result.ingredientsText, '配料A、复合配料B（成分C、成分D）、配料E');
  assert.equal(result.needsReview, false);
  assertSourceSlices(result);
});

test('嵌套复合配料逐层保留，不遗漏子配料', () => {
  const result = parse('配料：复合配料B（成分C、复合配料D（成分E、成分F））、配料G');

  assert.deepEqual(names(result.nodes), ['复合配料B', '配料G']);
  const compoundB = result.nodes[0];
  assert.deepEqual(names(compoundB.children), ['成分C', '复合配料D']);

  const compoundD = compoundB.children[1];
  assert.deepEqual(names(compoundD.children), ['成分E', '成分F']);
  assert.equal(compoundD.depth, 1);
  assert.equal(compoundD.children[0].depth, 2);
  assert.equal(compoundD.children[1].parentId, compoundD.id);
  assert.equal(result.needsReview, false);
  assertSourceSlices(result);
});

test('食品添加剂作为类别包裹，子项单独列出，不当作未收录成分', () => {
  const result = parse('配料：食品添加剂（柠檬酸、山梨酸钾）、小麦粉');

  const wrapper = result.nodes[0];
  assert.equal(wrapper.name, '食品添加剂');
  assert.equal(wrapper.role, 'category');
  assert.equal(wrapper.bracketKind, 'subingredients');
  assert.deepEqual(names(wrapper.children), ['柠檬酸', '山梨酸钾']);
  assert.equal(result.nodes[1].name, '小麦粉');
  assert.equal(result.stats.categoryNodes, 1);
});

test('含量括号不被当作子配料', () => {
  const result = parse('配料：小麦粉（≥30%）、白砂糖');

  const flour = result.nodes[0];
  assert.equal(flour.bracketKind, 'content');
  assert.equal(flour.bracketText, '≥30%');
  assert.equal(flour.children.length, 0);
  assert.equal(result.nodes[1].bracketKind, null);
  assert.equal(result.needsReview, false);
});

test('限定说明括号不被当作子配料', () => {
  const result = parse('配料：柠檬酸（以柠檬酸计）、大豆（非转基因）、乳粉（含乳制品）');

  assert.deepEqual(
    result.nodes.map((node) => node.bracketKind),
    ['qualifier', 'qualifier', 'qualifier'],
  );
  for (const node of result.nodes) {
    assert.equal(node.children.length, 0);
  }
  assert.equal(result.needsReview, false);
});

test('在包装提示段前截断并单独保留提示原文', () => {
  const result = parse('配料：小麦粉、白砂糖。致敏物质提示：含有小麦、乳制品。净含量：100克');

  assert.equal(result.ingredientsText, '小麦粉、白砂糖。');
  assert.deepEqual(names(result.nodes), ['小麦粉', '白砂糖']);
  assert.deepEqual(
    result.packagingHints.map((hint) => hint.label),
    ['致敏物质提示', '净含量'],
  );
  assert.match(result.packagingHints[0].text, /含有小麦/);
  assert.equal(result.needsReview, false);
});

test('括号不闭合时保留原文并标记待核对，不猜测补全', () => {
  const result = parse('配料：小麦粉（白砂糖、食用盐');

  assert.equal(result.nodes.length, 1);
  const flour = result.nodes[0];
  assert.equal(flour.name, '小麦粉');
  assert.equal(flour.rawText, '小麦粉（白砂糖、食用盐');
  assert.equal(flour.children.length, 0);
  assert.equal(flour.needsReview, true);
  assert.ok(flour.issues.some((issue) => issue.code === 'unclosed_bracket'));
  assert.equal(result.needsReview, true);
});

test('空括号保留原文并标记待核对', () => {
  const result = parse('配料：小麦粉（）、白砂糖');

  const flour = result.nodes[0];
  assert.equal(flour.bracketKind, null);
  assert.equal(flour.children.length, 0);
  assert.ok(flour.issues.some((issue) => issue.code === 'empty_bracket'));
  assert.equal(result.nodes[1].name, '白砂糖');
});

test('多余右括号保留原文并标记待核对', () => {
  const result = parse('配料：小麦粉）、白砂糖');

  assert.deepEqual(names(result.nodes), ['小麦粉）', '白砂糖']);
  assert.ok(result.nodes[0].issues.some((issue) => issue.code === 'unmatched_closing'));
  assert.equal(result.nodes[0].needsReview, true);
});

test('只有包装提示时不生成配料，并整体标记待核对', () => {
  const result = parse('净含量：100克');

  assert.equal(result.ingredientsText, '');
  assert.equal(result.nodes.length, 0);
  assert.ok(result.issues.some((issue) => issue.code === 'no_ingredients'));
  assert.equal(result.needsReview, true);
  assert.deepEqual(
    result.packagingHints.map((hint) => hint.label),
    ['净含量'],
  );
});

test('支持“配料表：”前缀并保留字符位置', () => {
  const result = parse('配料表：小麦粉、白砂糖');

  assert.equal(result.ingredientsStart, 4);
  assert.equal(
    result.rawText.slice(result.ingredientsStart, result.ingredientsEnd),
    '小麦粉、白砂糖',
  );
  assert.deepEqual(names(result.nodes), ['小麦粉', '白砂糖']);
  assertSourceSlices(result);
});

function match(text, customLibrary = library) {
  const parsed = parse(text);
  return engine.matchIngredients({ nodes: parsed.nodes, library: customLibrary });
}

test('名称规范化只做去首尾空白、全角半角和拉丁字母小写', () => {
  assert.equal(engine.normalizeName('　维生素Ｃ　'), '维生素c');
  assert.equal(engine.normalizeName('  ABC  '), 'abc');
  assert.equal(engine.normalizeName('维他命C'), '维他命c');
});

test('标准名称与已审核别名都能精确命中', () => {
  const result = match('配料：小麦粉、面粉、全脂奶粉、食用植物油、小苏打、维生素Ｃ');

  assert.deepEqual(
    result.matches.map((item) => item.status),
    ['matched', 'matched', 'matched', 'matched', 'matched', 'matched'],
  );
  assert.deepEqual(
    result.matches.map((item) => item.method),
    ['standard-name', 'alias', 'alias', 'alias', 'alias', 'standard-name'],
  );
  assert.deepEqual(
    result.matches.map((item) => item.entry.id),
    [
      'wheat-flour',
      'wheat-flour',
      'whole-milk-powder',
      'vegetable-oil',
      'sodium-bicarbonate',
      'vitamin-c',
    ],
  );
  assert.equal(result.matches[1].matchedAlias, '面粉');
  assert.equal(result.summary.matchedCount, 6);
  assert.equal(result.summary.notFoundCount, 0);
});

test('未收录成分固定提示核对，不生成解释', () => {
  const result = match('配料：神秘配料');
  const item = result.matches[0];

  assert.equal(item.status, 'not-found');
  assert.equal(item.entry, null);
  assert.equal(item.message, '暂未收录，建议核对名称');
  assert.equal(result.summary.notFoundCount, 1);
});

test('近似名称只作为候选，不自动套用解释', () => {
  const result = match('配料：柠檬酸镁');
  const item = result.matches[0];

  assert.equal(item.status, 'not-found');
  assert.equal(item.entry, null);
  assert.equal(item.message, '暂未收录，建议核对名称');
  assert.ok(
    item.candidates.some(
      (candidate) => candidate.standardName === '柠檬酸' && candidate.reason === 'near-name',
    ),
  );
});

test('别名冲突时不自动采用，只展示候选并记录冲突', () => {
  const base = library[0];
  const conflictLibrary = [
    { ...base, id: 'fake-a', standardName: '虚构配料A', aliases: ['共享别名'] },
    { ...base, id: 'fake-b', standardName: '虚构配料B', aliases: ['共享别名'] },
  ];
  const result = match('配料：共享别名', conflictLibrary);
  const item = result.matches[0];

  assert.equal(item.status, 'ambiguous');
  assert.equal(item.entry, null);
  assert.deepEqual(
    item.candidates.map((candidate) => candidate.ingredientId),
    ['fake-a', 'fake-b'],
  );
  assert.equal(item.message, '存在多个候选，未自动采用，请核对名称');
  assert.equal(result.aliasConflicts.length, 1);
  assert.deepEqual(result.aliasConflicts[0].ingredientIds, ['fake-a', 'fake-b']);
  assert.equal(result.summary.ambiguousCount, 1);
});

test('类别包裹不参与匹配，子项正常匹配', () => {
  const result = match('配料：食品添加剂（柠檬酸、山梨酸钾）');

  assert.equal(result.matches[0].status, 'category');
  assert.equal(result.matches[0].entry, null);
  assert.deepEqual(
    result.matches.slice(1).map((item) => item.status),
    ['matched', 'matched'],
  );
  assert.equal(result.summary.totalIngredients, 2);
  assert.equal(result.summary.matchedCount, 2);
  assert.equal(result.summary.categoryCount, 1);
});

test('类别包裹的子配料数量在概览中单独说明', () => {
  const result = match('配料：食品添加剂（柠檬酸、山梨酸钾）、小麦粉');

  assert.equal(result.summary.categoryCount, 1);
  assert.equal(result.summary.categoryChildCount, 2);
  assert.match(result.overview, /另有 1 个类别包裹包含 2 项子配料/);
});

test('概览只描述数量与结构，不评价健康', () => {
  const result = match('配料：配料A、复合配料B（成分C、成分D）、小麦粉');

  assert.equal(result.summary.totalIngredients, 5);
  assert.equal(result.summary.compoundCount, 1);
  assert.equal(result.summary.compoundChildCount, 2);
  assert.equal(result.summary.matchedCount, 1);
  assert.equal(result.summary.notFoundCount, 4);
  assert.equal(
    result.overview,
    '共拆分出 5 项配料，其中 1 项复合配料包含 2 项子配料；已匹配 1 项，未收录 4 项。',
  );
  assert.doesNotMatch(result.overview, /不健康|健康评分|风险|红绿灯|超标|摄入建议|警告/);
});

test('draft 条目不参与匹配', () => {
  const base = library[0];
  const draftLibrary = [
    { ...base, id: 'draft-x', standardName: '草稿配料', aliases: [], status: 'draft' },
  ];
  const result = match('配料：草稿配料', draftLibrary);

  assert.equal(result.matches[0].status, 'not-found');
  assert.equal(result.matches[0].entry, null);
  assert.equal(result.summary.matchedCount, 0);
});

test('文本指纹稳定，内容变化后立即不同', () => {
  const original = engine.hashText('配料：小麦粉、白砂糖');
  const same = engine.hashText('配料：小麦粉、白砂糖');
  const changed = engine.hashText('配料：小麦粉、白砂糖、食用盐');
  const extended = engine.hashText('配料：小麦粉、白砂糖 ');

  assert.equal(original, same);
  assert.match(original, /^[0-9a-f]{8}$/);
  assert.notEqual(original, changed);
  assert.notEqual(original, extended);
});


test('库内所有标准名与别名均能精确回到所属条目',()=>{
  const terms=library.flatMap(item=>[item.standardName,...item.aliases].map(name=>({name,id:item.id})));
  const nodes=terms.map(({name},i)=>({...parse('水').nodes[0],id:String(i),name,rawText:name}));
  const result=engine.matchIngredients({nodes,library});
  assert.equal(result.matches.length,terms.length);
  result.matches.forEach((m,i)=>assert.equal(m.entry?.id,terms[i].id,terms[i].name));
});
test('中文识别碎片合并后命中本地库并保留原始坐标',()=>{
  const parsed=parse('浓 缩 橙 汁、柠 檬 酸 钠、澄 粉');
  assertSourceSlices(parsed);
  const result=engine.matchIngredients({nodes:parsed.nodes,library});
  assert.deepEqual(result.matches.map(m=>m.entry?.standardName),['浓缩橙汁','柠檬酸钠','小麦淀粉']);
  assert.notEqual(engine.normalizeName('soy bean'),engine.normalizeName('soybean'));
});
