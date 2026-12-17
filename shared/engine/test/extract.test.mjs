import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const engine = require('../../../build/shared-engine/index.js');

function extract(text) {
  return engine.extractIngredientSection(text);
}

test('有配料标题时只保留配料区，产品名称单独返回', () => {
  const result = extract(
    [
      '香蕉干',
      '含量说明：含量≥75%',
      '配料：植物油、白砂糖',
      '温馨提示：干燥剂不可食用',
      '生产日期：2027/05/05',
    ].join('\n'),
  );

  assert.equal(result.found, true);
  assert.equal(result.text, '配料：植物油、白砂糖');
  assert.equal(result.productInfo, '香蕉干');
});

test('配料表独占一行时也能提取后面的配料', () => {
  const result = extract(
    ['配料表', '植物油', '白砂糖', '净含量：100克'].join('\n'),
  );

  assert.equal(result.found, true);
  assert.equal(result.text, '配料：植物油、白砂糖');
});

test('同一行内的净含量会被截断', () => {
  const result = extract(
    '产品名称：香蕉干 配料：植物油、白砂糖 净含量：100克',
  );

  assert.equal(result.found, true);
  assert.equal(result.text, '配料：植物油、白砂糖');
  assert.equal(result.productInfo, '香蕉干');
});

test('没有配料标题时过滤日期、营养信息和提示，只留配料行', () => {
  const result = extract(
    [
      '香蕉干',
      '含量说明：含量≥75%',
      '植物油',
      '白砂糖',
      '脂肪',
      '24',
      '3克',
      '温馨提示：干燥剂不可食用',
      '生产日期：2027/05/05',
    ].join('\n'),
  );

  assert.equal(result.found, false);
  assert.equal(result.text, '配料：植物油、白砂糖');
  assert.equal(result.productInfo, '香蕉干');
});

test('只有包装提示时保留原文，不伪造配料', () => {
  const input = ['温馨提示：干燥剂不可食用', '生产日期：2027/05/05'].join('\n');
  const result = extract(input);

  assert.equal(result.found, false);
  assert.equal(result.text, input);
  assert.equal(result.productInfo, '');
});
