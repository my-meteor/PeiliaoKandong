import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
const engine=createRequire(import.meta.url)('../../../build/shared-engine/index.js');

const row=(name,value,unit='克',extra={})=>({name,value,unit,nrv:null,displayValue:`${value}${unit}`,displayNrv:'-',confidence:99,...extra});
const table=(rows,basis='每100克',extra={})=>({found:true,basis,rows,rawText:rows.map(r=>`${r.name} ${r.displayValue}`).join('\n'),...extra});
function assessment(name,value,unit='克',basis='每100克',options={foodForm:'solid'},extraRows=[]) {
  return engine.assessNutrition(table([row(name,value,unit),...extraRows],basis),options).rows[0].assessment;
}

for(const [name,unit,limit] of [['糖','克',5],['钠','毫克',120],['脂肪','克',3],['能量','千焦',170]]) {
  test(`${name}官方低含量门槛：等于可判低，超出不判高或中`,()=>{
    assert.equal(assessment(name,limit,unit).level,'low');
    assert.equal(assessment(name,limit+0.0001,unit).level,'ungraded');
    assert.equal(assessment(name,limit+0.0001,unit).label,'未分级');
  });
}
test('液体脂肪与能量采用液体门槛，不能沿用固体门槛',()=>{
  assert.equal(assessment('脂肪',1.5,'克','每100毫升',{foodForm:'liquid'}).level,'low');
  assert.equal(assessment('脂肪',2,'克','每100毫升',{foodForm:'liquid'}).level,'ungraded');
  assert.equal(assessment('能量',80,'千焦','每100毫升',{foodForm:'liquid'}).level,'low');
  assert.equal(assessment('能量',100,'千焦','每100毫升',{foodForm:'liquid'}).level,'ungraded');
});
test('未确认食品形态或质量容量不对应时不判断形态相关项目',()=>{
  assert.equal(assessment('脂肪',1,'克','每100克',{}).level,'pending');
  assert.equal(assessment('脂肪',1,'克','每100克',{foodForm:'liquid'}).level,'pending');
  assert.equal(assessment('糖',3,'克','每100克',{}).level,'low');
  assert.equal(assessment('钠',100,'毫克','每100毫升',{}).level,'low');
});
test('明确每份和不同份量先归一化，不改原始显示值',()=>{
  const source=table([row('糖',1.5)],'每份(30克)');
  const out=engine.assessNutrition(source);
  assert.equal(out.rows[0].assessment.level,'low');
  assert.equal(out.rows[0].assessment.basis,'每100克');
  assert.equal(out.rows[0].displayValue,'1.5克');
  assert.equal(assessment('糖',12.5,'克','每250毫升').level,'low');
  assert.equal(assessment('糖',50,'克','每1千克').level,'low');
  assert.equal(assessment('糖',5000,'毫克').level,'low');
});
for(const basis of ['', '每份','每100克/100毫升','每100克 每份(30克)','每0克'])test(`基准不明确不判断：${basis||'缺失'}`,()=>{
  assert.equal(assessment('糖',1,'克',basis).level,'pending');
});
test('高蛋白可按质量、容量或每420千焦三条路径，不能只看NRV%',()=>{
  assert.equal(assessment('蛋白质',12).level,'high');
  assert.equal(assessment('蛋白质',6,'克','每100毫升',{}).level,'high');
  const dense=assessment('蛋白质',3,'克','每100克',{},[row('能量',210,'千焦')]);
  assert.equal(dense.level,'high');
  assert.match(dense.detail,/420/);
  const a=engine.assessNutrition(table([row('蛋白质',3,'克',{nrv:90}),row('能量',1500,'千焦')])).rows[0].assessment;
  assert.notEqual(a.level,'high');
});
test('低蛋白按供能≤5%，不能把蛋白质绝对克数少直接判低',()=>{
  assert.equal(assessment('蛋白质',1,'克','每100克',{},[row('能量',340,'千焦')]).level,'low');
  assert.equal(assessment('蛋白质',1.0001,'克','每100克',{},[row('能量',340,'千焦')]).level,'ungraded');
  assert.equal(assessment('蛋白质',1).level,'pending');
  assert.notEqual(assessment('蛋白质',0,'克','每100克',{},[row('能量',10,'千焦')]).level,'low');
});
test('高膳食纤维覆盖固体、液体与能量三条路径',()=>{
  assert.equal(assessment('膳食纤维',6).level,'high');
  assert.equal(assessment('膳食纤维',3,'克','每100毫升',{foodForm:'liquid'}).level,'high');
  assert.equal(assessment('膳食纤维',1.5,'克','每100克',{},[row('能量',210,'千焦')]).level,'high');
  assert.equal(assessment('膳食纤维',6,'克','每100克',{}).level,'pending');
});
test('维生素矿物质按2011版NRV门槛，用含量而非四舍五入后的NRV%判断',()=>{
  assert.equal(assessment('钙',240,'毫克').level,'high');
  assert.equal(assessment('钙',120,'毫克','每100毫升').level,'high');
  assert.equal(assessment('维生素C',30,'毫克').level,'high');
  assert.equal(assessment('维生素D',1.5,'微克').level,'high');
  assert.equal(assessment('维生素B12',0.72,'微克').level,'high');
  const out=engine.assessNutrition(table([row('钙',239.9,'毫克',{nrv:30}),row('能量',4000,'千焦')]));
  assert.notEqual(out.rows[0].assessment.level,'high');
});
test('维生素当量不明、IU和不同当量不能擅自换算',()=>{
  assert.equal(assessment('维生素A',240,'微克RE').level,'high');
  for(const unit of ['微克','IU','微克RAE'])assert.equal(assessment('维生素A',240,unit).level,'pending');
  assert.equal(assessment('叶酸',120,'微克DFE').level,'high');
  assert.equal(assessment('叶酸',120,'微克').level,'pending');
});
test('低饱和脂肪必须同时满足反式总和及供能限制，缺条件不能判低',()=>{
  const options={foodForm:'solid'};
  const extra=[row('反式脂肪',0.1),row('能量',1000,'千焦')];
  assert.equal(assessment('饱和脂肪',1.4,'克','每100克',options,extra).level,'low');
  assert.equal(assessment('饱和脂肪',1.4001,'克','每100克',options,extra).level,'ungraded');
  assert.equal(assessment('饱和脂肪',0.9,'克','每100克',options,[row('反式脂肪',0.1),row('能量',370,'千焦')]).level,'ungraded');
  assert.equal(assessment('饱和脂肪',0.5).level,'pending');
});
test('反式脂肪标0不当作绝对0，保守上界影响边界判断',()=>{
  const extra=[row('反式脂肪',0),row('能量',1000,'千焦')];
  assert.equal(assessment('饱和脂肪',1.2,'克','每100克',{foodForm:'solid'},extra).level,'low');
  assert.notEqual(assessment('饱和脂肪',1.3,'克','每100克',{foodForm:'solid'},extra).level,'low');
});
test('低胆固醇需要同时满足低饱和脂肪附加条件',()=>{
  const extra=[row('饱和脂肪',0.4),row('反式脂肪',0.1),row('能量',1000,'千焦')];
  assert.equal(assessment('胆固醇',20,'毫克','每100克',{foodForm:'solid'},extra).level,'low');
  assert.equal(assessment('胆固醇',21,'毫克','每100克',{foodForm:'solid'},extra).level,'ungraded');
  assert.equal(assessment('胆固醇',10,'毫克').level,'pending');
});
test('待核对、低置信度、缺失值、限定符和表格分歧都先不判断',()=>{
  for(const change of [{needsReview:true},{confidence:79},{confidence:NaN},{value:null},{value:-1},{qualifier:'≤'},{displayValue:'≤3g'},{unit:''}]){
    const out=engine.assessNutrition(table([row('糖',3,'克',change)]));
    assert.equal(out.rows[0].assessment.level,'pending',JSON.stringify(change));
  }
  for(const reviewReason of ['同一项目的识别结果存在差异','表格识别超时，当前结果由文字识别还原']){
    assert.equal(engine.assessNutrition(table([row('糖',3)],'每100克',{needsReview:true,reviewReason})).rows[0].assessment.level,'pending');
  }
});
test('照片缺少置信信息不判断，人工输入仍可按明确数值判定',()=>{
  const t=table([row('糖',3,'克',{confidence:undefined})]);
  assert.equal(engine.assessNutrition(t,{inputMode:'ocr'}).rows[0].assessment.level,'pending');
  assert.equal(engine.assessNutrition(t,{inputMode:'manual'}).rows[0].assessment.level,'low');
});
test('同表其他行待核对不污染已确认行，但能量附加路径不能使用待核对行',()=>{
  const out=engine.assessNutrition(table([row('糖',3),row('蛋白质',3),row('能量',210,'千焦',{needsReview:true})],
    '每100克',{needsReview:true}));
  assert.equal(out.rows[0].assessment.level,'low');
  assert.equal(out.rows[1].assessment.level,'pending');
});
test('碳水、添加糖、乳糖、糖醇、盐和未知项目不误当总糖或钠',()=>{
  for(const name of ['碳水化合物','添加糖','乳糖','糖醇','盐','牛磺酸','反式脂肪']){
    assert.equal(assessment(name,1).level,'ungraded',name);
  }
});
test('中英文精确别名可判断，不能按包含关系误认成分',()=>{
  assert.equal(assessment('Total Sugars',3).level,'low');
  assert.equal(assessment('Sodium',0.12).level,'low');
  assert.equal(assessment('Protein',12).level,'high');
  assert.equal(assessment('钠盐混合物',0.1).level,'ungraded');
});
test('多基准原表不变，换算归属不一致时不判断；不采用更有利的另一列',()=>{
  const t=engine.parseIndexedNutrition([
    ['项目','每100克','NRV%','每份(30克)','NRV%'],['糖','5.0g','-','1.5g','-'],
  ].flatMap((r,rowTl)=>r.map((text,colTl)=>({text,rowTl,colTl,confidence:99}))));
  const before=JSON.stringify(t);
  assert.equal(engine.assessNutrition(t).rows[0].assessment.level,'low');
  assert.equal(JSON.stringify(t),before);
  const wrong={...t,rows:t.rows.map(r=>({...r,displayCells:['5.0g','-','3.0g','-']}))};
  assert.equal(engine.assessNutrition(wrong).rows[0].assessment.level,'pending');
});
test('重复项目不选择其中一个，2025版不默用2011规则，来源是官方原文',()=>{
  assert.equal(engine.assessNutrition(table([row('糖',3),row('总糖',8)])).rows[0].assessment.level,'pending');
  assert.equal(assessment('糖',3,'克','每100克',{standard:'GB28050-2025'}).level,'pending');
  assert.match(engine.NUTRITION_ASSESSMENT_SOURCE.url,/^https:\/\/www\.nhc\.gov\.cn\//);
  assert.match(engine.NUTRITION_ASSESSMENT_SOURCE.sections,/附录C/);
  assert.match(engine.NUTRITION_ASSESSMENT_SOURCE.note,/未分级不表示中等/);
});
