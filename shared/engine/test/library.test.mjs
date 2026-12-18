import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadLibrary, validateLibrary } from '../../../scripts/lib/library.mjs';

const library = loadLibrary();
const approved = library.ingredients.filter((item) => item.status === 'approved');

test('解释库整体校验无错误', () => {
  assert.deepEqual(validateLibrary(library), []);
});

test('每个 approved 条目至少关联一个来源', () => {
  for (const item of approved) {
    assert.ok(
      Array.isArray(item.sourceRefs) && item.sourceRefs.length > 0,
      `${item.id} 为 approved，但没有来源引用`,
    );
  }
});

test('每个来源都有真实网址、发布机构和日期', () => {
  for (const source of library.sources) {
    assert.match(source.url, /^https?:\/\//, `${source.id} 的 url 不是真实网址`);
    assert.ok(source.issuer, `${source.id} 缺少发布机构`);
    assert.ok(source.publishedAt || source.effectiveAt, `${source.id} 缺少发布日期或实施日期`);
  }
});

test('approved 条目引用的来源和章节都存在', () => {
  const sourceIds = new Set(library.sources.map((source) => source.id));

  for (const item of approved) {
    for (const ref of item.sourceRefs || []) {
      assert.ok(sourceIds.has(ref.sourceId), `${item.id} 引用了不存在的来源 ${ref.sourceId}`);
      assert.ok(ref.section, `${item.id} 引用 ${ref.sourceId} 时缺少对应章节`);
    }
  }
});

test('词库规模按去除大小写、空格和全半角差异后的独立名称计算',()=>{
  const names=new Set();
  for(const item of approved){
    for(const term of [item.standardName,...item.aliases]){
      const key=term.normalize('NFKC').toLowerCase().replace(/\s/g,'');
      assert.ok(key && !names.has(key),term);
      names.add(key);
    }
  }
  assert.ok(approved.length>=1200);
  assert.ok(names.size-approved.length>=3000);
});
