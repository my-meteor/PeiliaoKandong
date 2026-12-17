import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
const require=createRequire(import.meta.url);
const engine=require('../../../build/shared-engine/index.js');

function cells(rows) {
  return rows.flatMap((row,rowTl)=>row.map((text,colTl)=>({text,rowTl,colTl,rowBr:rowTl+1,colBr:colTl+1})));
}
function line(text,x,y,angle=0,width=80) {
  const c=Math.cos(angle),s=Math.sin(angle);
  return {text,polygon:[[x,y],[x+width,y],[x+width,y+20],[x,y+20]].map(([X,Y])=>({X:X*c-Y*s+200,Y:X*s+Y*c+50}))};
}

test('不同基准、维生素和微克单位，包括阈值限定符都按原文保留',()=>{
  const table=engine.parseNutritionTable('营养成分表 每250毫升 NRV%\n维生素C 30毫克 30%\n维生素B12 0.40微克 16%\n脂肪 ≤0.5克 1%\n糖醇 2.5克');
  assert.equal(table.basis,'每250毫升');
  assert.deepEqual(table.rows.map(r=>r.name),['维生素C','维生素B12','脂肪','糖醇']);
  assert.equal(table.rows[1].value,0.4);
  assert.equal(table.rows[2].qualifier,'≤');
  assert.equal(table.rows[2].displayValue,'≤0.5克');
});

test('多基准表格保留所有列，不混合每份与每100克的数值和百分比',()=>{
  const table=engine.parseIndexedNutrition(cells([
    ['项目','每100克','NRV%','每份(25克)','NRV%'],
    ['能量','1600千焦','19%','400千焦','5%'],
    ['蛋白质','8.0克','13%','2.0克','3%'],
    ['糖','12.0克','-','3.0克','-'],
  ]));
  assert.equal(table.rows.length,3);
  assert.deepEqual(table.columnLabels,['每100克','NRV%','每份(25克)','NRV%']);
  assert.deepEqual(table.rows[1].displayCells,['8.0克','13%','2.0克','3%']);
  assert.equal(table.rows[1].value,8);
  assert.equal(table.rows[1].nrv,13);
  assert.equal(engine.nutritionNeedsReview(table),false);
});

test('未知项目不再被丢弃，两列无NRV表也保留原表结构',()=>{
  const table=engine.parseIndexedNutrition(cells([
    ['项目','每份(30克)'], ['低聚半乳糖','0.80克'], ['牛磺酸','12毫克'], ['叶黄素','150μg'],
  ]));
  assert.equal(table.rows.length,3);
  assert.equal(table.rows[0].name,'低聚半乳糖');
  assert.equal(table.rows[2].value,150);
  assert.equal(table.rows[2].unit,'微克');
  assert.equal(table.needsReview,false);
});

test('横排营养表交换行列后完整还原，不依赖纵向七行模板',()=>{
  const table=engine.parseIndexedNutrition(cells([
    ['项目','能量','蛋白质','脂肪','维生素D'],
    ['每100克','1400千焦','6.0克','3.5克','2.5mcg'],
    ['NRV%','17%','10%','6%','50%'],
  ]));
  assert.deepEqual(table.rows.map(r=>r.name),['能量','蛋白质','脂肪','维生素D']);
  assert.deepEqual(table.rows.map(r=>r.value),[1400,6,3.5,2.5]);
  assert.equal(table.rows[3].unit,'微克');
});

test('缺失单元格按原行保留为未识别，不吸附下一行或凭空补零',()=>{
  const table=engine.parseIndexedNutrition(cells([
    ['项目','每100克','NRV%'], ['蛋白质','','3%'], ['脂肪','2.5克','4%'],
  ]));
  assert.equal(table.rows.length,2);
  assert.equal(table.rows[0].value,null);
  assert.equal(table.rows[0].displayCells[0],'未识别');
  assert.equal(table.rows[1].value,2.5);
  assert.equal(engine.nutritionNeedsReview(table),true);
});

test('多层表头、列内显式单位与裸NRV数值按标签声明解析',()=>{
  const table=engine.parseIndexedNutrition(cells([
    ['营养成分表','',''], ['项目','每100毫升','NRV%'], ['', '含量(g)', ''],
    ['蛋白质','1.20','2'],['脂肪','0.03','0'],
  ]));
  assert.equal(table.basis,'每100毫升');
  assert.deepEqual(table.rows.map(r=>[r.value,r.unit,r.nrv]),[[1.2,'克',2],[0.03,'克',0]]);
  assert.deepEqual(table.rows[0].displayCells,['1.20','2']);
  assert.equal(table.needsReview,false);
});

test('单位写在项目名称时可读裸数值，计量基准本身不能充当含量单位',()=>{
  const table=engine.parseIndexedNutrition(cells([
    ['项目','每100克','NRV%'],['能量(kJ)','1450','17%'],['蛋白质(g)','8.00','13%'],['脂肪','21.5','36%'],
  ]));
  assert.deepEqual(table.rows.map(r=>r.value),[1450,8,null]);
  assert.equal(table.rows[1].unit,'克');
  assert.equal(table.rows[2].needsReview,true);
});

test('NRV置左、名称置右以及单元格乱序仍按真实行列还原',()=>{
  const input=cells([['NRV%','每100毫升','项目'],['6%','4克','蛋白质'],['2%','1克','脂肪']]).reverse();
  const table=engine.parseIndexedNutrition(input);
  assert.deepEqual(table.rows.map(r=>[r.name,r.value,r.nrv]),[['蛋白质',4,6],['脂肪',1,2]]);
});

test('英文表头与营养项目按原文展示，per serving 不当作每100克',()=>{
  const table=engine.parseIndexedNutrition(cells([
    ['Nutrient','Per serving (30g)','%DV'],['Protein','2.0g','4%'],['Sodium','80mg','3%'],
  ]));
  assert.equal(table.rows.length,2);
  assert.equal(table.basis,'每份(30g)');
  assert.deepEqual(table.rows[1].displayCells,['80mg','3%']);
});

for(const degrees of [-15,0,18])test(`无“项目”和NRV表头、旋转${degrees}度的坐标表仍还原两列`,()=>{
  const angle=degrees*Math.PI/180;
  const lines=[line('营养成分表',100,0,angle,160),line('每250毫升',260,40,angle,100),
    line('蛋白质',100,90,angle),line('8.0g',260,90,angle),
    line('脂肪',100,140,angle),line('3.5g',260,140,angle),
    line('维生素C',100,190,angle),line('20mg',260,190,angle)];
  const table=engine.parseGeometricNutrition(lines);
  assert.equal(table.rows.length,3);
  assert.equal(table.basis,'每250毫升');
  assert.deepEqual(table.rows.map(r=>r.value),[8,3.5,20]);
});

test('无表格标题但有项目列、计量基准和营养数据时仍可定位区域',()=>{
  const lines=[line('每份(30克)',260,40),line('蛋白质',100,90),line('8g',260,90),
    line('脂肪',100,140),line('3.5g',260,140),line('钠',100,190),line('20mg',260,190)];
  const region=engine.findNutritionRegion(lines,1000,600);
  assert.ok(region);
  assert.ok(region.y<=90);
  assert.ok(region.y+region.height>=260);
});

test('任意标题和购物金额表不能被当作营养表',()=>{
  assert.equal(engine.parseIndexedNutrition(cells([['商品','金额'],['苹果','20元'],['香蕉','30元']])).found,false);
});

test('单元格置信度传到结果，低置信度数字标为待核对且保留原文',()=>{
  const input=cells([['项目','每100克','NRV%'],['蛋白质','8.0g','13%'],['脂肪','2g','3%']])
    .map(cell=>({...cell,confidence:cell.text==='8.0g'?46:99}));
  const table=engine.parseIndexedNutrition(input);
  assert.equal(table.rows[0].confidence,46);
  assert.deepEqual(table.rows[0].cellConfidences,[46,99]);
  assert.equal(table.rows[0].needsReview,true);
  assert.equal(table.rows[1].needsReview,false);
  assert.equal(engine.nutritionNeedsReview(table),true);
  assert.match(table.rawText,/8.0g/);
});

test('置信度参与候选选择，更多低置信度行不自动压过可靠的完整行',()=>{
  const reliable=engine.parseIndexedNutrition(cells([['项目','每100克','NRV%'],['蛋白质','8g','13%'],['脂肪','2g','3%']])
    .map(cell=>({...cell,confidence:99})));
  const weak=engine.parseIndexedNutrition(cells([['项目','每100克','NRV%'],['蛋白质','0g','13%'],['脂肪','2g','3%'],['糖','10g','-']])
    .map(cell=>({...cell,confidence:15})));
  const picked=engine.pickBestNutrition([{name:'可靠表格',table:reliable},{name:'弱识别',table:weak}]);
  assert.equal(picked.name,'可靠表格');
  assert.equal(picked.table.rows[0].value,8);
  assert.match(picked.table.reviewReason,/差异/);
});

test('整列数值均缺失时仍保留该表头列，避免展示成另一种表结构',()=>{
  const table=engine.parseIndexedNutrition(cells([['项目','每100克','NRV%'],['蛋白质','8g'],['脂肪','2g']]));
  assert.equal(table.columnLabels.length,2);
  assert.deepEqual(table.rows[0].displayCells,['8g','未识别']);
  assert.equal(table.needsReview,true);
});

test('明显的单位维度错配保留原单元格待核对，不能把能量数值配给蛋白质',()=>{
  const table=engine.parseIndexedNutrition(cells([['项目','每100克','NRV%'],['蛋白质','1450kJ','17%'],['能量','8g','13%']]));
  assert.deepEqual(table.rows.map(r=>r.value),[null,null]);
  assert.equal(table.needsReview,true);
  assert.deepEqual(table.rows[0].displayCells,['1450kJ','17%']);
});

test('未知项目先于常见项目且单位仅写在表头时不能丢首行',()=>{
  const table=engine.parseIndexedNutrition(cells([['项目','每100克 含量(mg)'],['牛磺酸','12.0'],['蛋白质','8.0']]));
  assert.deepEqual(table.rows.map(r=>r.name),['牛磺酸','蛋白质']);
  assert.equal(table.rows[0].value,12);
  assert.equal(table.rows[0].unit,'毫克');
});

test('低置信度NRV不能跨候选填入可靠结果',()=>{
  const target=engine.parseIndexedNutrition(cells([['项目','每100克','NRV%'],['蛋白质','8g','']]));
  const donor=engine.parseIndexedNutrition(cells([['项目','每100克','NRV%'],['蛋白质','8g','13%']])
    .map(cell=>({...cell,confidence:cell.text==='13%'?35:99})));
  assert.equal(engine.fillMissingNrv(target,donor).rows[0].nrv,null);
});

test('不同识别路径数值有分歧时保留两份原文并提示核对，不以择优冒充确认',()=>{
  const first=engine.parseIndexedNutrition(cells([['项目','每100克','NRV%'],['蛋白质','8.0g','13%'],['脂肪','2g','3%']]));
  const second=engine.parseIndexedNutrition(cells([['项目','每100克','NRV%'],['蛋白质','0.0g','13%'],['脂肪','2g','3%']]));
  const picked=engine.pickBestNutrition([{name:'表格',table:first},{name:'文字',table:second}]).table;
  assert.equal(engine.nutritionNeedsReview(picked),true);
  assert.match(picked.reviewReason,/差异/);
  assert.match(picked.rawText,/8.0g/);
  assert.match(picked.rawText,/0.0g/);
  const differentBasis={...second,basis:'每份(30克)'};
  assert.equal(engine.pickBestNutrition([{name:'表格',table:first},{name:'另一基准',table:differentBasis}]).table.needsReview,false);
});

test('NRV表头缺失时根据独立百分比列重建，不将百分比拼进含量',()=>{
  const table=engine.parseGeometricNutrition([
    line('营养成分表',100,0,0,200),line('每100克',260,40),
    line('蛋白质',100,90),line('2.0g',260,90),line('3%',400,90),
    line('脂肪',100,140),line('5.0g',260,140),line('8%',400,140),
  ]);
  assert.equal(table.rows.length,2);
  assert.deepEqual(table.rows.map(r=>r.nrv),[3,8]);
});

test('相同阈值条件才补NRV，显式不适用的横杠保持原样',()=>{
  const target=engine.parseIndexedNutrition(cells([['项目','每100克','NRV%'],['蛋白质','≤0.5g',''],['脂肪','2g','-']]));
  const donor=engine.parseIndexedNutrition(cells([['项目','每100克','NRV%'],['蛋白质','0.5g','1%'],['脂肪','2g','3%']]));
  const filled=engine.fillMissingNrv(target,donor);
  assert.equal(filled.rows[0].nrv,null);
  assert.equal(filled.rows[1].displayCells[1],'-');
});

test('词表之外的新项目位于最后一行时，坐标重建也不截掉',()=>{
  const table=engine.parseGeometricNutrition([
    line('营养成分表',100,0,0,200),line('项目',100,40),line('每100克',260,40),
    line('蛋白质',100,90),line('2.0g',260,90),
    line('脂肪',100,140),line('5.0g',260,140),
    line('低聚半乳糖',100,190),line('0.80g',260,190),
  ]);
  assert.equal(table.rows.length,3);
  assert.equal(table.rows[2].name,'低聚半乳糖');
  assert.equal(table.rows[2].value,0.8);
});

test('只有名称而整行数字丢失时保留待识别行',()=>{
  const table=engine.parseIndexedNutrition(cells([
    ['项目','每100克','NRV%'],['蛋白质','',''],['脂肪','2克','3%'],
  ]));
  assert.equal(table.rows.length,2);
  assert.deepEqual(table.rows[0].displayCells,['未识别','未识别']);
  assert.equal(table.rows[0].value,null);
});

test('100种生成布局变体：行数、列位置、输入顺序变化不改变原始数值归属',()=>{
  const names=['能量','蛋白质','脂肪','钠','维生素C','维生素B12'];
  for(let seed=0;seed<100;seed++){
    const count=2+seed%5;
    const order=seed%2?[2,0,1]:[0,1,2];
    const rows=[['项目','每250毫升','NRV%'],...names.slice(0,count).map((name,i)=>[
      name,`${(seed+i+1)/100}${name==='能量'?'千焦':name==='钠'?'毫克':name==='维生素B12'?'微克':'克'}`,`${i+1}%`,
    ])].map(row=>order.map(i=>row[i]));
    const input=cells(rows);
    if(seed%3)input.reverse();
    const table=engine.parseIndexedNutrition(input);
    assert.equal(table.rows.length,count,`seed ${seed}`);
    assert.equal(table.basis,'每250毫升');
    table.rows.forEach((r,i)=>assert.equal(r.value,(seed+i+1)/100,`seed ${seed} row ${i}`));
  }
});
