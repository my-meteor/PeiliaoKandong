import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const engine = require('../../../build/shared-engine/index.js');
const reference = require('./fixtures/maccady-reference.json');

test('真实接口行号及 RowBr 保留包装七行含量和 NRV，不将相邻行合并', () => {
  const rows = [['项目', reference.basis, 'NRV%'], ...reference.rows.map((r) =>
    [r.name, `${r.value}${r.unit}`, r.nrv === null ? '-' : `${r.nrv}%`])];
  const cells = rows.flatMap((row, rowTl) => row.map((text, colTl) => ({
    text, rowTl, colTl, rowBr: rowTl + 1, colBr: colTl + 1,
  })));
  const parsed = engine.parseNutritionFromTables([{ cells }]);
  assert.equal(parsed.basis, reference.basis);
  assert.deepEqual(parsed.rows.map(({ name, value, unit, nrv }) => ({ name, value, unit, nrv })), reference.rows);
});

test('有明确两行跨度的单元格按行展开，避免漏掉蛋白质和脂肪', () => {
  const cells = [
    { text: '项目', rowTl: 0, colTl: 0 }, { text: '每100克', rowTl: 0, colTl: 1 },
    { text: 'NRV%', rowTl: 0, colTl: 2 },
    { text: '蛋白质\n脂肪', rowTl: 1, rowBr: 3, colTl: 0 },
    { text: '2.0克\n24.3克', rowTl: 1, rowBr: 3, colTl: 1 },
    { text: '3%\n40%', rowTl: 1, rowBr: 3, colTl: 2 },
  ];
  assert.deepEqual(engine.parseNutritionTableCells(cells).rows.map((r) => r.value), [2, 24.3]);
});

test('定位宽包装右侧营养表，包含百分比和钠行，排除左侧配料', () => {
  const lines = [textLine('营养成分表', 850, 30, 100),
    textLine('项目', 790, 65, 40), textLine('每100克', 900, 65, 65), textLine('NRV%', 1000, 65, 60),
    ...reference.rows.flatMap((r, i) => [textLine(r.name, 790, 100 + i * 45, 95),
      textLine(`${r.value}${r.unit}`, 900, 100 + i * 45, 70)]),
    textLine('配料：植物油、白砂糖', 40, 200, 400),
  ];
  const region = engine.findNutritionRegion(lines, 1280, 500);
  assert.ok(region.x > 700);
  assert.ok(region.x + region.width >= 1060);
  assert.ok(region.y + region.height >= 390);
  assert.equal(engine.findNutritionRegion([textLine('配料：白砂糖', 0, 0)], 1280, 500), null);
  assert.equal(engine.findNutritionRegion(lines, 0, 0), null);
});

const SAMPLE = `营养成分表
项目 每100克 NRV%
能量 2092千焦 25%
蛋白质 2.0克 3%
脂肪 24.3克 40%
—饱和脂肪 21.8克 109%
碳水化合物 68.2克 23%
—糖 17.8克
钠 0毫克 0%
儿童青少年应避免过量摄入盐油糖。`;

test('小数含量和 NRV 保留精度，不四舍五入为零', () => {
  const result = engine.parseNutritionTable('营养成分表 每100克 NRV% 蛋白质0.04克0.03% 钠0.25毫克0.125%');
  assert.equal(result.rows[0].displayValue, '0.04克');
  assert.equal(result.rows[1].displayValue, '0.25毫克');
  assert.equal(result.rows[1].displayNrv, '0.125%');
});

test('不把糖醇或脂肪酸当作糖和脂肪，不把负数改成正数', () => {
  for (const text of ['脂肪酸 2克', '脂肪 -0.5克']) {
    assert.equal(engine.parseNutritionTable('营养成分表 每100克 NRV% ' + text).rows.length, 0);
  }
});

test('只拼接带明确小数点的碎片，不采用多余数字或不等号后的阈值', () => {
  const cells = [tableCell('营养成分表', 0, 0), tableCell('项目', 0, 40),
    tableCell('每100克', 120, 40), tableCell('NRV%', 240, 40),
    tableCell('脂肪', 0, 80), tableCell('21', 120, 80, 20), tableCell('.8克', 145, 80), tableCell('10%', 240, 80)];
  assert.equal(engine.parseNutritionFromColumns(cells).rows[0].value, 21.8);
  for (const text of ['脂肪 21 1.8克', '脂肪 1克 2克']) {
    assert.equal(engine.parseNutritionTable('营养成分表 每100克 NRV% ' + text).rows.length, 0);
  }
});

test('择优考虑 NRV 完整性，补齐必须同基准同数值同单位，完整性不按七行判断', () => {
  const target = engine.parseNutritionTable('营养成分表 每100克 NRV% 蛋白质2克 脂肪3克');
  const donor = engine.parseNutritionTable('营养成分表 每100克 NRV% 蛋白质2克3% 脂肪3克5%');
  assert.equal(engine.pickBestNutrition([{name:'a',table:target},{name:'b',table:donor}]).name, 'b');
  assert.equal(engine.nutritionNeedsReview(donor), false);
  assert.equal(engine.nutritionNeedsReview(target), true);
  assert.equal(engine.fillMissingNrv(target, donor).rows[0].nrv, 3);
  for (const changed of [{ ...donor, basis: '每100毫升' }, { ...donor, basis: '' },
    { ...donor, rows: donor.rows.map(row => ({ ...row, value: row.value + 1 })) },
    { ...donor, rows: donor.rows.map(row => ({ ...row, unit: '毫克' })) }]) {
    assert.equal(engine.fillMissingNrv(target, changed).rows[0].nrv, null);
  }
  const seven = engine.parseNutritionTable(SAMPLE);
  seven.rows[0].nrv = null;
  assert.equal(engine.nutritionNeedsReview(seven), true);
});

test('解析每100克营养表并保留项目、数值和 NRV', () => {
  const table = engine.parseNutritionTable(SAMPLE);
  assert.equal(table.found, true);
  assert.equal(table.basis, '每100克');
  assert.deepEqual(
    table.rows.map((row) => row.name),
    ['能量', '蛋白质', '脂肪', '饱和脂肪', '碳水化合物', '糖', '钠'],
  );

  const energy = table.rows[0];
  assert.equal(energy.value, 2092);
  assert.equal(energy.unit, '千焦');
  assert.equal(energy.displayValue, '2092千焦');
  assert.equal(energy.displayNrv, '25%');

  const saturated = table.rows[3];
  assert.equal(saturated.value, 21.8);
  assert.equal(saturated.unit, '克');
  assert.equal(saturated.displayNrv, '109%');

  const sugar = table.rows[5];
  assert.equal(sugar.value, 17.8);
  assert.equal(sugar.nrv, null);
  assert.equal(sugar.displayNrv, '-');

  const sodium = table.rows[6];
  assert.equal(sodium.value, 0);
  assert.equal(sodium.displayValue, '0毫克');
});

test('同一行合并多个项目时也能拆开', () => {
  const table = engine.parseNutritionTable(
    '营养成分表 每100克 NRV% 能量2092千焦25% 蛋白质2.0克3% 脂肪24.3克40% 饱和脂肪21.8克109% 碳水化合物68.2克23% 糖17.8克 钠0毫克0%',
  );
  assert.equal(table.found, true);
  assert.equal(table.rows.length, 7);
  assert.equal(table.rows[0].displayValue, '2092千焦');
  assert.equal(table.rows[5].displayNrv, '-');
});

test('支持每100毫升的饮料营养表', () => {
  const table = engine.parseNutritionTable(
    '营养成分表 每100毫升 NRV% 能量 100千焦 1% 蛋白质 0克 0% 脂肪 0克 0% 碳水化合物 5.0克 2% 糖 4.5克 钠 10毫克 1%',
  );
  assert.equal(table.found, true);
  assert.equal(table.basis, '每100毫升');
  assert.equal(table.rows.length, 6);
});

test('表格每个单元格单独一行时也能解析', () => {
  const table = engine.parseNutritionTable(
    `营养成分表
项目
每100克
NRV%
能量
2092
千焦
25%
蛋白质
2.0
克
3%
脂肪
24.3
克
40%
饱和脂肪
21.8
克
109%
碳水化合物
68.2
克
23%
糖
17.8
克
钠
0
毫克
0%`,
  );
  assert.equal(table.found, true);
  assert.equal(table.basis, '每100克');
  assert.equal(table.rows.length, 7);
  assert.equal(table.rows[0].displayValue, '2092千焦');
  assert.equal(table.rows[5].displayNrv, '-');
});

test('解析失败但出现营养表时保留识别原文', () => {
  const table = engine.parseNutritionTable(
    '营养成分表 项目 每100克 NRV% 能量 两千零九十二千焦 蛋白质 两克',
  );
  assert.equal(table.found, false);
  assert.equal(table.rawText.length > 0, true);
});

test('没有营养成分表时不猜测', () => {
  const table = engine.parseNutritionTable('配料：小麦粉、白砂糖、植物油');
  assert.equal(table.found, false);
  assert.equal(table.rows.length, 0);
  assert.equal(table.rawText, '');
});

test('按表格单元格行列重建营养表', () => {
  const cells = [
    { text: '项目', rowTl: 0, colTl: 0 },
    { text: '每100克', rowTl: 0, colTl: 1 },
    { text: 'NRV%', rowTl: 0, colTl: 2 },
    { text: '能量', rowTl: 1, colTl: 0 },
    { text: '2092千焦', rowTl: 1, colTl: 1 },
    { text: '25%', rowTl: 1, colTl: 2 },
    { text: '蛋白质', rowTl: 2, colTl: 0 },
    { text: '2.0克', rowTl: 2, colTl: 1 },
    { text: '3%', rowTl: 2, colTl: 2 },
    { text: '脂肪', rowTl: 3, colTl: 0 },
    { text: '24.3克', rowTl: 3, colTl: 1 },
    { text: '40%', rowTl: 3, colTl: 2 },
    { text: '饱和脂肪', rowTl: 4, colTl: 0 },
    { text: '21.8克', rowTl: 4, colTl: 1 },
    { text: '109%', rowTl: 4, colTl: 2 },
    { text: '碳水化合物', rowTl: 5, colTl: 0 },
    { text: '68.2克', rowTl: 5, colTl: 1 },
    { text: '23%', rowTl: 5, colTl: 2 },
    { text: '糖', rowTl: 6, colTl: 0 },
    { text: '17.8克', rowTl: 6, colTl: 1 },
    { text: '钠', rowTl: 7, colTl: 0 },
    { text: '0毫克', rowTl: 7, colTl: 1 },
    { text: '0%', rowTl: 7, colTl: 2 },
  ];
  const table = engine.parseNutritionTableCells(cells);
  assert.equal(table.found, true);
  assert.equal(table.basis, '每100克');
  assert.equal(table.rows.length, 7);
  assert.equal(table.rows[0].displayValue, '2092千焦');
  assert.equal(table.rows[6].displayValue, '0毫克');
});

test('多个表格时选择营养项目最多的一个', () => {
  const tables = [
    {
      cells: [
        { text: '项目', rowTl: 0, colTl: 0 },
        { text: 'NRV%', rowTl: 0, colTl: 1 },
        { text: '能量', rowTl: 1, colTl: 0 },
        { text: '100千焦', rowTl: 1, colTl: 1 },
      ],
    },
    {
      cells: [
        { text: '项目', rowTl: 0, colTl: 0 },
        { text: '每100毫升', rowTl: 0, colTl: 1 },
        { text: 'NRV%', rowTl: 0, colTl: 2 },
        { text: '能量', rowTl: 1, colTl: 0 },
        { text: '100千焦', rowTl: 1, colTl: 1 },
        { text: '1%', rowTl: 1, colTl: 2 },
        { text: '蛋白质', rowTl: 2, colTl: 0 },
        { text: '0克', rowTl: 2, colTl: 1 },
        { text: '0%', rowTl: 2, colTl: 2 },
        { text: '脂肪', rowTl: 3, colTl: 0 },
        { text: '0克', rowTl: 3, colTl: 1 },
        { text: '0%', rowTl: 3, colTl: 2 },
      ],
    },
  ];
  const table = engine.parseNutritionFromTables(tables);
  assert.equal(table.found, true);
  assert.equal(table.basis, '每100毫升');
  assert.equal(table.rows.length, 3);
});

test('像素位置有偏差时通过 polygon 聚为一行，行索引不当成像素', () => {
  const cells = [
    { text: '项目', rowTl: 100, colTl: 0, rowBr: 130 },
    { text: '每100克', rowTl: 103, colTl: 1, rowBr: 133 },
    { text: 'NRV%', rowTl: 105, colTl: 2, rowBr: 135 },
    { text: '能量', rowTl: 160, colTl: 0, rowBr: 190 },
    { text: '2092千焦', rowTl: 162, colTl: 1, rowBr: 192 },
    { text: '25%', rowTl: 164, colTl: 2, rowBr: 194 },
    { text: '蛋白质', rowTl: 220, colTl: 0, rowBr: 250 },
    { text: '2.0克', rowTl: 221, colTl: 1, rowBr: 251 },
    { text: '3%', rowTl: 223, colTl: 2, rowBr: 253 },
  ];
  for (const cell of cells) {
    cell.polygon = textLine(cell.text, 100 + cell.colTl * 120, cell.rowTl, 80, cell.rowBr - cell.rowTl).polygon;
    cell.rowTl = -1; cell.colTl = -1; cell.rowBr = -1;
  }
  const table = engine.parseNutritionTableCells(cells);
  assert.equal(table.found, true);
  assert.equal(table.basis, '每100克');
  assert.equal(table.rows.length, 2);
  assert.equal(table.rows[0].displayValue, '2092千焦');
  assert.equal(table.rows[1].displayNrv, '3%');
});

function textLine(text, x, y, width = 80, height = 20) {
  return {
    text,
    polygon: [
      { X: x, Y: y },
      { X: x + width, Y: y },
      { X: x + width, Y: y + height },
      { X: x, Y: y + height },
    ],
  };
}

test('用通用文字识别的行坐标按行列重建营养表', () => {
  const lines = [
    textLine('营养成分表', 100, 100, 140, 24),
    textLine('项目', 100, 150),
    textLine('每100克', 220, 152),
    textLine('NRV%', 340, 151),
    textLine('能量', 100, 190),
    textLine('2092千焦', 220, 191),
    textLine('25%', 340, 190),
    textLine('蛋白质', 100, 230),
    textLine('2.0克', 220, 231),
    textLine('3%', 340, 230),
    textLine('脂肪', 100, 270),
    textLine('24.3克', 220, 271),
    textLine('40%', 340, 270),
    textLine('温馨提示：请置于阴凉干燥处', 100, 320, 300, 24),
  ];
  const table = engine.parseNutritionFromLines(lines);
  assert.equal(table.found, true);
  assert.equal(table.basis, '每100克');
  assert.equal(table.rows.length, 3);
  assert.deepEqual(
    table.rows.map((row) => row.name),
    ['能量', '蛋白质', '脂肪'],
  );
  assert.equal(table.rows[0].displayValue, '2092千焦');
  assert.equal(table.rows[2].displayNrv, '40%');
});

test('文字行没有坐标时不重建营养表', () => {
  const table = engine.parseNutritionFromLines([
    { text: '营养成分表' },
    { text: '能量 2092千焦 25%' },
  ]);
  assert.equal(table.found, false);
  assert.equal(table.rows.length, 0);
  assert.equal(table.rawText, '');
});

test('营养表左侧的配料文字不并入表格', () => {
  const lines = [
    textLine('营养成分表', 100, 100, 300, 24),
    textLine('项目', 100, 140),
    textLine('每100克', 250, 141),
    textLine('NRV%', 360, 140),
    textLine('配料：植物油、白砂糖', 0, 150, 90, 20),
    textLine('能量', 100, 180),
    textLine('2092千焦', 250, 181),
    textLine('25%', 360, 180),
    textLine('蛋白质', 100, 220),
    textLine('2.0克', 250, 221),
    textLine('3%', 360, 220),
  ];
  const table = engine.parseNutritionFromLines(lines);
  assert.equal(table.found, true);
  assert.deepEqual(
    table.rows.map((row) => row.name),
    ['能量', '蛋白质'],
  );
  assert.equal(table.rows[0].displayValue, '2092千焦');
});

test('NRV 数值单独成行时吸附回对应营养项目', () => {
  const lines = [
    textLine('营养成分表', 100, 100, 300, 24),
    textLine('项目', 100, 140),
    textLine('每100克', 250, 141),
    textLine('NRV%', 360, 140),
    textLine('能量', 100, 180),
    textLine('2092千焦', 250, 181),
    textLine('25%', 360, 204),
    textLine('蛋白质', 100, 230),
    textLine('2.0克', 250, 231),
    textLine('3%', 360, 254),
  ];
  const table = engine.parseNutritionFromLines(lines);
  assert.equal(table.found, true);
  assert.equal(table.rows.length, 2);
  assert.equal(table.rows[0].displayNrv, '25%');
  assert.equal(table.rows[1].displayNrv, '3%');
});

function tableCell(text, x, y, width = 80, height = 20) {
  return {
    text,
    rowTl: -1,
    colTl: -1,
    polygon: [
      { X: x, Y: y },
      { X: x + width, Y: y },
      { X: x + width, Y: y + height },
      { X: x, Y: y + height },
    ],
  };
}

test('表格单元格行列索引为 -1 时用多边形坐标重建', () => {
  const cells = [
    tableCell('项目', 0, 100),
    tableCell('每100克', 120, 101),
    tableCell('NRV%', 240, 102),
    tableCell('能量', 0, 140),
    tableCell('2092千焦', 120, 141),
    tableCell('25%', 240, 140),
    tableCell('蛋白质', 0, 180),
    tableCell('2.0克', 120, 181),
    tableCell('3%', 240, 182),
    tableCell('钠', 0, 220),
    tableCell('0毫克', 120, 221),
    tableCell('0%', 240, 220),
  ];
  const table = engine.parseNutritionTableCells(cells);
  assert.equal(table.found, true);
  assert.equal(table.basis, '每100克');
  assert.equal(table.rows.length, 3);
  assert.equal(table.rows[0].displayValue, '2092千焦');
  assert.equal(table.rows[2].displayValue, '0毫克');
});

test('伪表格没有坐标时不参与重建', () => {
  const tables = [
    {
      cells: [
        { text: '项目', rowTl: -1, colTl: -1 },
        { text: '每100克', rowTl: -1, colTl: -1 },
        { text: 'NRV%', rowTl: -1, colTl: -1 },
      ],
    },
    {
      cells: [
        { text: '能量', rowTl: -1, colTl: -1 },
        { text: '2092千焦', rowTl: -1, colTl: -1 },
        { text: '25%', rowTl: -1, colTl: -1 },
      ],
    },
  ];
  const table = engine.parseNutritionFromTables(tables);
  assert.equal(table.found, false);
  assert.equal(table.rows.length, 0);
});

test('伪表格带坐标时用单元格坐标重建，拆开的汉字也能合并', () => {
  const tables = [
    {
      cells: [
        tableCell('营养成分表', 670, 60, 100, 24),
        tableCell('项目', 610, 100),
        tableCell('每100克', 700, 101),
        tableCell('NRV%', 810, 100),
      ],
    },
    {
      cells: [
        tableCell('能', 610, 150),
        tableCell('量', 627, 151),
        tableCell('2092千焦', 680, 150),
        tableCell('25%', 810, 149),
      ],
    },
    {
      cells: [
        tableCell('蛋白质', 610, 190),
        tableCell('2.0克', 710, 191),
        tableCell('3%', 810, 192),
      ],
    },
    {
      cells: [
        tableCell('配料：植物油、白砂糖', 0, 160, 200, 20),
      ],
    },
  ];
  const table = engine.parseNutritionFromTables(tables);
  assert.equal(table.found, true);
  assert.equal(table.rows.length, 2);
  assert.deepEqual(
    table.rows.map((row) => row.name),
    ['能量', '蛋白质'],
  );
  assert.equal(table.rows[0].displayValue, '2092千焦');
  assert.equal(table.rows[0].displayNrv, '25%');
  assert.equal(table.rows[1].displayNrv, '3%');
});

test('按名称列、数值列、百分比列三列配对', () => {
  const cells = [
    tableCell('营养成分表', 769, 676, 101, 42),
    tableCell('项目', 710, 717, 37, 36),
    tableCell('每100克', 793, 715, 63, 38),
    tableCell('NRV%', 856, 715, 34, 38),
    tableCell('能', 710, 768, 18, 34),
    tableCell('量', 726, 767, 20, 35),
    tableCell('2092千焦', 779, 765, 74, 42),
    tableCell('25%', 856, 765, 34, 42),
    tableCell('蛋白质', 709, 797, 52, 39),
    tableCell('2.0克', 807, 800, 43, 36),
    tableCell('3%', 856, 797, 34, 39),
  ];
  const table = engine.parseNutritionFromColumns(cells);
  assert.equal(table.found, true);
  assert.equal(table.basis, '每100克');
  assert.equal(table.rows.length, 2);
  assert.deepEqual(
    table.rows.map((row) => row.name),
    ['能量', '蛋白质'],
  );
  assert.equal(table.rows[0].displayValue, '2092千焦');
  assert.equal(table.rows[0].displayNrv, '25%');
  assert.equal(table.rows[1].displayValue, '2克');
  assert.equal(table.rows[1].displayNrv, '3%');
});

test('歧义数值碎片不补小数点或千焦单位，保留原文', () => {
  const lines = [
    textLine('营养成分表', 698, 666, 92, 40),
    textLine('项目', 644, 706, 36, 36),
    textLine('每100克', 722, 704, 62, 36),
    textLine('NRV%', 784, 702, 52, 36),
    textLine('25%', 790, 749, 39, 126),
    textLine('能量', 642, 754, 36, 34),
    textLine('2092', 712, 750, 48, 42),
    textLine('焦', 760, 752, 18, 34),
    textLine('蛋白质', 646, 782, 48, 38),
    textLine('2.0克', 738, 786, 40, 28),
    textLine('24.3克', 730, 810, 46, 40),
    textLine('脂肪', 646, 818, 34, 16),
    textLine('饱和脂肪', 646, 844, 74, 34),
    textLine('21', 728, 846, 26, 34),
    textLine('1.8克', 754, 849, 24, 33),
    textLine('碳水化合物', 645, 875, 77, 41),
    textLine('68', 728, 880, 26, 44),
    textLine('2克', 750, 880, 26, 28),
  ];
  const table = engine.parseNutritionFromColumns(lines);
  assert.equal(table.found, true);
  assert.deepEqual(table.rows.map(row => row.name), ['蛋白质', '脂肪']);
  assert.equal(table.rows[1].displayValue, '24.3克');
  assert.match(table.rawText, /21 1.8克/);
  assert.match(table.rawText, /68 2克/);
  assert.equal(engine.nutritionNeedsReview(table), true);
});

test('多个有效表格时选择营养项目最多的一个', () => {
  const tables = [
    {
      cells: [
        { text: '项目', rowTl: 0, colTl: 0 },
        { text: '每100毫升', rowTl: 0, colTl: 1 },
        { text: 'NRV%', rowTl: 0, colTl: 2 },
        { text: '能量', rowTl: 1, colTl: 0 },
        { text: '100千焦', rowTl: 1, colTl: 1 },
        { text: '1%', rowTl: 1, colTl: 2 },
      ],
    },
    {
      cells: [
        { text: '项目', rowTl: 0, colTl: 0 },
        { text: '每100克', rowTl: 0, colTl: 1 },
        { text: 'NRV%', rowTl: 0, colTl: 2 },
        { text: '能量', rowTl: 1, colTl: 0 },
        { text: '2000千焦', rowTl: 1, colTl: 1 },
        { text: '24%', rowTl: 1, colTl: 2 },
        { text: '蛋白质', rowTl: 2, colTl: 0 },
        { text: '5克', rowTl: 2, colTl: 1 },
        { text: '8%', rowTl: 2, colTl: 2 },
      ],
    },
  ];
  const table = engine.parseNutritionFromTables(tables);
  assert.equal(table.found, true);
  assert.equal(table.rows.length, 2);
  assert.equal(table.basis, '每100克');
});

test('饮料首行粘连只在两组含量和百分比明确时拆分，保留原文', () => {
  const parse=(rates,amount='173千焦 0克')=>engine.parseNutritionFromTables([{cells:[
    ['', '开封后须冷藏并尽快饮用。',''],
    ['项目','后须冷藏并尽快饮用。 每100毫升','NRV%'],
    ['蛋白质',amount,rates],['碳水化合物','10.2克','3%'],['钠','24毫克','1%']
  ].flatMap((row,rowTl)=>row.map((text,colTl)=>({text,rowTl,colTl,rowBr:rowTl+1,colBr:colTl+1,confidence:98})))}]);
  const table=parse('2% 0%');
  assert.equal(table.columnLabels[0],'每100毫升');
  assert.match(table.rawText,/173千焦 0克/);
  assert.deepEqual(table.rows.map(r=>[r.name,r.value,r.nrv]),[
    ['能量',173,2],['蛋白质',0,0],['碳水化合物',10.2,3],['钠',24,1]
  ]);
  assert.equal(parse('2%').rows[0].value,null);
  assert.equal(parse('2% 0%','2克 0克').rows[0].value,null);
});

test('顺时针侧转的文字框按阅读方向还原中英文单位和百分比',()=>{
  const grid=[['项目','每100克(g)','NRV%'],['能量','2196千焦(kJ)','26%'],['蛋白质','6.7克(g)','11%'],['脂肪','26.4克(g)','44%'],['钠','257毫克(mg)','13%']];
  const lines=grid.flatMap((row,r)=>row.map((text,c)=>{
    const x=100+c*180,y=80+r*36;
    return {text,confidence:98,polygon:[[x,y],[x+90,y],[x+90,y+20],[x,y+20]].map(([a,b])=>({X:500-b,Y:a}))};
  }));
  const region=engine.findNutritionRegion(lines,800,900);
  assert.ok(region && region.x<=256 && region.x+region.width>=420 && region.y<=100 && region.y+region.height>=550);
  const t=engine.parseGeometricNutrition(lines);
  assert.equal(t.basis,'每100克');
  assert.deepEqual(t.rows.map(r=>[r.value,r.nrv]),[[2196,26],[6.7,11],[26.4,44],[257,13]]);
});
