import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import ts from 'typescript';

const root = path.resolve(import.meta.dirname, '../..');

test('两款对比按100毫升折算，保留零与缺失，展示配料和过敏原',()=>{
  const app=runtime();
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const compare=app.load('miniprogram/utils/compare.ts');
  const make=(text,basis,value)=>{
    const p=local.analyzeTextSafe(text).analysis;
    p.nutrition={found:true,basis,rawText:'',rows:[
      {name:'糖',unit:'克',value,displayValue:value+'克',nrv:null,displayNrv:'—'}
    ]};
    return local.buildResultView(p);
  };
  const a=make('配料：水、花生','每50毫升',5);
  const b=make('配料：水、白砂糖','每100毫升',0);
  const first=compare.snapshot(a,'甲');
  const result=compare.compareFoods(first,compare.snapshot(b,'乙'));
  assert.equal(result.same,true);
  assert.equal(result.rows[3].a,'10克');
  assert.equal(result.rows[3].b,'0克');
  assert.match(result.alertsA,/花生/);
  assert.equal(result.ingredients[0].chips[0].name,'水');
  const c=make('配料：盐','每100克',1);
  c.nutrition.rows[0].needsReview=true;
  const mixed=compare.compareFoods(first,compare.snapshot(c,'丙'));
  assert.equal(mixed.same,false);
  assert.equal(mixed.rows[3].b,'待核对');
  assert.equal(mixed.showScore,false);
  assert.equal(mixed.rows[3].valid,false);
  c.nutrition.rows=[];
  assert.equal(compare.compareFoods(first,compare.snapshot(c,'丙')).rows[3].b,'未标注');
  assert.equal(result.rows[3].widthA,100);
  assert.equal(result.rows[3].widthB,0);
  assert.equal(result.facts[0].difference,'A 比 B 多 10克');
  assert.equal(result.ingredients[1].chips[0].alert,true);
});

test('从结果发起，替换、取消、交换和查看两侧详情后还原原单品',async()=>{
  let url,backs=0;
  const wx={stack:[],navigateTo(o){url=o.url;},navigateBack(){backs++;},setNavigationBarTitle(){}};
  const app=runtime(wx);
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const make=name=>{
    const p=local.analyzeTextSafe('配料：水、'+name).analysis;
    p.product={productName:name,brand:'样例',netWeight:'100克'};
    local.setCurrentAnalysis(p);
    return p;
  };
  const origin=make('白砂糖');
  app.load('miniprogram/pages/result/result.ts');
  const result=instance(app.page());
  result.onShow();
  result.compareNext();
  assert.match(url,/compare\/compare\?from=result/);
  app.load('miniprogram/pages/compare/compare.ts');
  const page=instance(app.page());
  page.route='pages/compare/compare';
  wx.stack=[page,{}];
  page.onLoad({from:'result'});
  page.onShow();
  assert.equal(page.data.cards[0].name,'白砂糖');
  assert.equal(page.data.cards[1],null);
  const add=async(index,name)=>{
    await page.pick(index,false);
    assert.match(url,/camera\/camera\?pair=[BR]/);
    make(name);
    app.load('miniprogram/pages/analyzing/analyzing.ts');
    const analyzing=instance(app.page());
    analyzing.onLoad({pair:url.split('pair=')[1]});
    analyzing.openResult();
    page.onShow();
  };
  page.onReady();
  assert.match(url,/pair=B/);
  await add(1,'花生');
  assert.equal(backs,1);
  assert.equal(page.data.cards[1].name,'花生');
  await page.pick(0,false);
  page.onShow();
  assert.equal(page.data.cards[0].name,'白砂糖');
  await add(0,'牛奶');
  page.swap();
  assert.deepEqual(Array.from(page.data.cards,c=>c.name),['花生','牛奶']);
  for(const index of [0,1]){
    page.showProduct({currentTarget:{dataset:{index}}});
    assert.match(url,/result\/result\?compare=1/);
    const selected=local.getValidCurrentAnalysis();
    assert.equal(selected.product.productName,page.data.cards[index].name);
    local.setCurrentAnalysis({...selected,product:{...selected.product,netWeight:'125克'}});
    page.onShow();
    assert.match(page.data.cards[index].meta,/125克/);
  }
  page.ingredient({currentTarget:{dataset:{side:0,name:'花生'}}});
  assert.match(url,/detail\/detail\?nodeId=/);
  page.onShow();
  page.toggle();
  assert.equal(page.data.expanded,true);
  page.resetPair();
  assert.equal(page.data.report,null);
  page.onUnload();
  assert.equal(local.getValidCurrentAnalysis(),origin);
});

test('比例条以同行较大值为满条，交换反转方向，计分缺项不同不计算分差',()=>{
  const app=runtime();
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const {snapshot,compareFoods}=app.load('miniprogram/utils/compare.ts');
  const make=(sugar,score)=>{
    const p=local.analyzeTextSafe('配料：水、白砂糖').analysis;
    const label=normalLabel();
    label.nutrition.rows.find(r=>r.name==='糖').cells[0]=sugar+'克';
    p.nutrition=app.load('miniprogram/utils/ocr.ts').workflowTable(label,true);
    const food=snapshot(local.buildResultView(p),'饮料');
    return {...food,score,missing:''};
  };
  const a=make(5,'76'),b=make(10,'72');
  const report=compareFoods(a,b);
  assert.equal(report.scoreGap,4);
  assert.equal(report.rows[3].widthA,50);
  assert.equal(report.rows[3].widthB,100);
  assert.equal(report.facts[0].difference,'B 比 A 多 5克');
  assert.equal(compareFoods(b,a).facts[0].difference,'A 比 B 多 5克');
  assert.equal(compareFoods(a,{...b,missing:'膳食纤维'}).showScore,false);
});

test('连续拍摄从首页启动，两次确认后直接显示对比，返回失败可重试且不重复拍摄',async()=>{
  const urls=[],titles=[];
  let backs=0;
  const app=runtime({
    navigateTo:o=>urls.push(o.url),redirectTo:o=>urls.push(o.url),
    navigateBack:o=>{if(++backs===1)o.fail();},
    setNavigationBarTitle:o=>titles.push(o.title)
  });
  const local=app.load('miniprogram/utils/local-analysis.ts');
  app.load('miniprogram/pages/compare/compare.ts');
  const page=instance(app.page());
  page.onLoad({});
  page.onShow();
  page.onReady();
  app.load('miniprogram/pages/camera/camera.ts');
  const cameraDefinition=app.page();
  app.load('miniprogram/pages/analyzing/analyzing.ts');
  const analyzingDefinition=app.page();
  for(const name of ['牛奶','花生']){
    const pair=urls.at(-1).split('pair=')[1];
    const camera=instance(cameraDefinition);
    camera.onLoad({pair});
    camera.toggleSplit();
    assert.equal(camera.data.split,false);
    camera.setData({preview:{path:name+'.jpg'},quality:{level:'good'}});
    await camera.onConfirmPhoto();
    assert.equal(urls.at(-1),'/pages/analyzing/analyzing?pair='+pair);
    const analysis=local.analyzeTextSafe('配料：水、'+name).analysis;
    analysis.product={productName:name};
    local.setCurrentAnalysis(analysis);
    const analyzing=instance(analyzingDefinition);
    analyzing.onLoad({pair});
    analyzing.openResult();
    if(name==='花生'){
      assert.equal(analyzing.data.ready,true);
      analyzing.onRetry();
    }
  }
  page.onShow();
  assert.deepEqual(titles,['1/2 · 拍摄第一款食品','2/2 · 拍摄第二款食品']);
  assert.equal(urls.length,4);
  assert.equal(backs,2);
  assert.deepEqual(Array.from(page.data.cards,c=>c.name),['牛奶','花生']);
  assert.ok(page.data.report);
  page.onUnload();
});

test('取消第二款保留第一款，重新进入后重拍和手动输入仍绑定 B',()=>{
  let url;
  const app=runtime({navigateTo:o=>url=o.url,redirectTo:o=>url=o.url});
  const local=app.load('miniprogram/utils/local-analysis.ts');
  app.load('miniprogram/pages/compare/compare.ts');
  const page=instance(app.page());
  page.onLoad({});
  page.onShow();
  page.onReady();
  const pair=url.split('pair=')[1];
  local.setCurrentAnalysis(local.analyzeTextSafe('配料：花生').analysis);
  app.load('miniprogram/pages/analyzing/analyzing.ts');
  const a=instance(app.page());
  a.onLoad({pair});
  a.openResult();
  assert.match(url,/pair=B/);
  page.onShow();
  assert.ok(page.data.cards[0]);
  assert.equal(page.data.cards[1],null);
  page.startPair();
  const b=instance(app.page());
  const id=url.split('pair=')[1];
  b.onLoad({pair:id});
  b.onRetake();
  assert.equal(url,'/pages/camera/camera?pair='+id);
  b.onManual();
  assert.equal(url,'/pages/verify/verify?pair='+id);
  page.onUnload();
});

test('首页独立对比入口可从相册添加，取消后保持空位',async()=>{
  let url;
  const app=runtime({navigateTo(o){url=o.url;}},{
    '../../utils/image-source':{chooseImage:async()=>({path:'album.jpg'}),setPendingImage:i=>assert.equal(i.path,'album.jpg')}
  });
  app.load('miniprogram/pages/index/index.ts');
  instance(app.page()).onCompare();
  assert.equal(url,'/pages/compare/compare');
  app.load('miniprogram/pages/compare/compare.ts');
  const page=instance(app.page());
  page.onLoad({});
  page.onShow();
  await page.pick(1,true);
  assert.match(url,/camera\/camera\?album=1&pair=B/);
  page.onShow();
  assert.equal(page.pending,-1);
  assert.equal(page.data.cards[1],null);
});

// 执行真实页面和工具源码，微信 API 使用可控替身，不依赖开发者工具。
function runtime(wx = {}, overrides = {}) {
  // 云调用由 wx 替身接管，测试模式不依赖开发者本机的环境 ID。
  overrides = { '../config/env': { CLOUD_ENV_ID: 'mock-env', IS_LOCAL_MODE: false }, ...overrides };
  const cache = new Map();
  let page;
  function load(relative) {
    const file = path.resolve(root, relative);
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} };
    cache.set(file, module);
    const original = createRequire(file);
    const require = (specifier) => {
      if (Object.hasOwn(overrides, specifier)) return overrides[specifier];
      const resolved = path.resolve(path.dirname(file), specifier);
      if (fs.existsSync(resolved + '.ts')) return load(resolved + '.ts');
      return original(specifier);
    };
    const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText;
    vm.runInNewContext(code, { module, exports: module.exports, require, wx, getCurrentPages:()=>wx.stack||[],
      Page: (definition) => { page = definition; }, console, setTimeout, clearTimeout }, { filename: file });
    return module.exports;
  }
  return { load, page: () => page };
}

function instance(definition) {
  return { ...definition, data: { ...definition.data }, setData(values) { Object.assign(this.data, values); } };
}

test('确认后追加相册照片，取消保留第一张，双图可以预览并撤回',async()=>{
  let cancel=true,zoom;
  class ImagePickError extends Error {code='CANCELLED'}
  const app=runtime({previewImage:o=>zoom=o},{
    '../../utils/image-source':{ImagePickError,chooseImage:async()=>{if(cancel)throw new ImagePickError();return {path:'b'};}},
    '../../utils/photo-quality':{inspectQuality:async()=>({level:'good'})}
  });
  app.load('miniprogram/pages/camera/camera.ts');
  const p=instance(app.page());
  p.onLoad({album:'1'});
  await p.checkPhoto({path:'a'});
  await p.addSecond();
  assert.equal(p.data.preview.path,'a');
  assert.equal(p.data.first,null);
  cancel=false;
  await p.addSecond();
  p.onZoomPhoto({currentTarget:{dataset:{first:'1'}}});
  assert.deepEqual([...zoom.urls],['a','b']);
  assert.equal(zoom.current,'a');
  p.restoreFirst();
  assert.equal(p.data.preview.path,'a');
  assert.equal(p.data.split,false);
});

test('原图重试防重复，结果页跳转失败无需再次识别',async()=>{
  let count=0,nav=0;
  const app=runtime({redirectTo:o=>{if(++nav===1)o.fail();}},{
    '../../utils/photo-analysis':{analyzePhoto:async image=>{
      assert.equal(image.path,'a');
      if(++count===1)throw new Error('interrupted');
      return {ok:true};
    }}
  });
  app.load('miniprogram/pages/analyzing/analyzing.ts');
  const p=instance(app.page());
  await p.runAnalysis({path:'a'});
  assert.equal(p.data.retryable,true);
  await Promise.all([p.onRetry(),p.onRetry()]);
  assert.equal(p.data.ready,true);
  p.onRetry();
  assert.equal(count,2);
  assert.equal(nav,2);
  assert.equal(p.photo,null);
});

test('拍完照片仅本地预览，重拍不上传，确认只提交一次',async()=>{
  const calls=[];
  const app=runtime({
    createCameraContext:()=>({takePhoto:o=>o.success({tempImagePath:'photo.jpg'})}),
    previewImage:o=>calls.push(o.current),redirectTo:o=>calls.push(o.url)
  },{'../../utils/image-source':{inspectPickedImage:async path=>({path}),setPendingImage:i=>calls.push(i.path)}});
  app.load('miniprogram/pages/camera/camera.ts');
  const page=instance(app.page());
  page.setData({authorized:true});
  page.onTakePhoto();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(page.data.preview.path,'photo.jpg');
  assert.equal(calls.length,0);
  page.onDiscardPhoto();
  page.onConfirmPhoto();
  assert.equal(calls.length,0);
  page.onTakePhoto();
  await new Promise(resolve=>setImmediate(resolve));
  page.onZoomPhoto();
  page.onConfirmPhoto();
  page.onConfirmPhoto();
  assert.deepEqual(calls,['photo.jpg','photo.jpg','/pages/analyzing/analyzing']);
});

test('缺少品名时按表头自动识别，份量、评分和对比共用同一基准',()=>{
  const app=runtime();
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const compare=app.load('miniprogram/utils/compare.ts');
  const payload=local.analyzeTextSafe('配料：水、白砂糖').analysis;
  const make=basis=>{
    const label=normalLabel();
    label.nutrition.columns[0]=basis;
    payload.nutrition=app.load('miniprogram/utils/ocr.ts').workflowTable(label,true);
    return local.buildResultView(payload);
  };
  const a=make('每100克');
  assert.equal(a.foodContext.form,'solid');
  assert.equal(a.score.basis,'每100克');
  const first=compare.snapshot(a,'甲');
  const b=make('每份（100克）');
  assert.equal(b.score.value,a.score.value);
  assert.equal(compare.compareFoods(first,compare.snapshot(b,'乙')).showScore,true);
  const drink=make('每100毫升');
  assert.equal(drink.foodContext.form,'liquid');
  assert.equal(drink.score.basis,'每100毫升');
  assert.equal(compare.compareFoods(first,compare.snapshot(drink,'丙')).showScore,false);
});

test('品类冲突时仅保留相同分档，阻止同单位跨形态评分对比',()=>{
  const app=runtime();
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const compare=app.load('miniprogram/utils/compare.ts');
  const payload=local.analyzeTextSafe('配料：水、白砂糖').analysis;
  const label=normalLabel();
  label.nutrition.rows.find(r=>r.name==='糖').cells[0]='4克';
  payload.nutrition=app.load('miniprogram/utils/ocr.ts').workflowTable(label,true);
  const a=local.buildResultView(payload);
  assert.equal(a.score.ready,true);
  const first=compare.snapshot(a,'饮料');
  payload.product={category:'果冻'};
  const b=local.buildResultView(payload);
  assert.equal(b.foodContext.conflict,true);
  assert.equal(b.score.ready,false);
  const grade=name=>b.nutritionDisplayRows.find(r=>r.name===name).label;
  assert.equal(grade('糖'),'基准不明');
  assert.equal(grade('钠'),'低');
  const comparison=compare.compareFoods(first,compare.snapshot(b,'果冻'));
  assert.equal(comparison.same,false);
  assert.equal(comparison.showScore,false);
});

test('形态提示需要有包装依据，纯份数和双基准不猜测',()=>{
  const {inferForm}=runtime().load('miniprogram/utils/food-form.ts');
  const hint={productName:'芒果双拼',foodForm:'mixed',formEvidence:'双拼'};
  assert.equal(inferForm('每100克',hint).conflict,true);
  assert.equal(inferForm('每100克',{...hint,formEvidence:'不存在'}).form,'solid');
  assert.equal(inferForm('每份',hint).form,'unknown');
  assert.equal(inferForm('每100克/每100毫升').form,'unknown');
  assert.equal(inferForm('每100克',{category:'咖啡粉'}).form,'solid');
  assert.equal(inferForm('每100毫升',{category:'固体饮料'}).conflict,true);
});

function scoreTable(){
  const label=normalLabel();
  label.nutrition.rows.push({name:'饱和脂肪',cells:['0克','0%']},{name:'膳食纤维',cells:['0克','0%']});
  const engine=createRequire(import.meta.url)('../shared/engine/index.js');
  return engine.assessNutrition(runtime().load('miniprogram/utils/ocr.ts').workflowTable(label,true),{foodForm:'liquid',inputMode:'model'});
}

test('单品评分缺关键项时按可用读数展示参考分，不带入对比分差',()=>{
  const app=runtime();
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const p=local.analyzeTextSafe('配料：水、白砂糖').analysis;
  p.nutrition=scoreTable();
  p.nutrition.rows=p.nutrition.rows.filter(r=>r.name==='糖');
  const view=local.buildResultView(p);
  assert.equal(view.score.value,'76');
  assert.equal(view.score.ready,false);
  assert.match(view.score.reason,/参考分.*1 项/);
  assert.equal(app.load('miniprogram/utils/compare.ts').snapshot(view,'甲').score,'');
});

test('未核实但可读的数值进入参考分，冲突与缺失不会产生默认分',()=>{
  const {foodScore}=runtime().load('miniprogram/utils/food-score.ts');
  const table=scoreTable();
  table.rows=table.rows.filter(r=>r.name==='糖');
  table.rows[0].needsReview=true;
  const result=foodScore(table);
  assert.equal(result.value,'76');
  assert.match(result.reason,/待核对/);
  assert.match(result.parts[1].amount,/待核对/);
  table.rows[0].checkReason='糖超过碳水化合物';
  assert.equal(foodScore(table).value,'');
  assert.equal(foodScore({...table,found:false,rows:[]}).value,'');
});

test('单品页固定展示评分区，对比和补拍仅出现在底部操作区',()=>{
  const page=fs.readFileSync(path.join(root,'miniprogram/pages/result/result.wxml'),'utf8');
  assert.match(page,/<view class="card section-card product">/);
  assert.match(page,/<view class="score-badge"/);
  assert.match(page,/view.score.reason/);
  const footer=page.indexOf('class="result-tools"');
  assert.ok(footer>page.indexOf('配料说明'));
  for(const action of ['compareNext','onRetakeNutrition']){
    const marker='bindtap="'+action+'"';
    assert.equal(page.split(marker).length,2);
    assert.ok(page.indexOf(marker)>footer);
  }
});

test('完整营养表按六项算分并可追溯，缺失值不当作零',()=>{
  const {foodScore}=runtime().load('miniprogram/utils/food-score.ts');
  const table=scoreTable();
  const result=foodScore(table);
  assert.equal(result.value,'76');
  assert.equal(result.parts.length,6);
  assert.equal(result.parts.find(r=>r.name==='糖').points,'-4');
  table.rows=table.rows.filter(r=>r.name!=='糖');
  assert.equal(foodScore(table).value,'80');
  assert.equal(foodScore(table).missing,'糖');
  assert.equal(foodScore(table).parts.find(r=>r.name==='糖').points,'—');
  table.rows.find(r=>r.name==='钠').needsReview=true;
  assert.equal(foodScore(table).ready,false);
});

test('评分区分计量基准，限制特殊食品、待核对和不支持的标准',()=>{
  const {foodScore}=runtime().load('miniprogram/utils/food-score.ts');
  const table=scoreTable();
  assert.equal(foodScore(table,'婴幼儿食品').ready,false);
  assert.equal(foodScore(table,'','GB28050-2025').ready,false);
  table.basis='每份';
  assert.equal(foodScore(table).ready,false);
  table.basis='每份(200毫升)';
  assert.equal(foodScore(table).value,'78');
  table.rows.find(r=>r.name==='糖').value=9;
  assert.equal(foodScore(table).value,'80');
  table.rows.find(r=>r.name==='糖').value=9.1;
  assert.equal(foodScore(table).value,'78');
});

test('简版说明与用途保留，AI 未收录配料可点开阅读全文',async()=>{
  const app=runtime({});
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const payload=local.analyzeTextSafe('配料：白砂糖、未收录样品甲').analysis;
  const text='一种测试配料，用于增加甜味。第二句仅详情可见。';
  payload.aiIngredients=[{name:'未收录样品甲',explanationDraft:text}];
  local.setCurrentAnalysis(payload);
  const view=local.buildResultView(payload);
  assert.ok(view.items[0].uses && view.items[0].summary.length<=36);
  assert.equal(view.aiDrafts[0].uses,'用于增加甜味');
  assert.doesNotMatch(view.aiDrafts[0].brief,/第二句/);
  app.load('miniprogram/pages/detail/detail.ts');
  const page=instance(app.page());
  page.onLoad({nodeId:view.aiDrafts[0].nodeId});
  await page.refresh();
  assert.equal(page.data.aiNote,text);
});

test('本地质检区分清晰笔画、弱光、过曝、模糊和局部反光',()=>{
  const {measure}=runtime().load('miniprogram/utils/photo-quality.ts');
  const result=fn=>{
    const pixels=new Uint8ClampedArray(512*512*4);
    for(let i=0;i<512*512;i++)pixels.fill(fn(i%512,i>>9),i*4,i*4+3);
    return measure(pixels,512,512);
  };
  const stripes=x=>x%18<4?30:210;
  assert.equal(result(stripes).level,'good');
  assert.equal(result(()=>8).level,'bad');
  assert.equal(result(()=>255).level,'bad');
  assert.equal(result(x=>128+30*Math.sin(x/30)).level,'bad');
  assert.match(result((x,y)=>x<140&&y<140?255:stripes(x)).message,/反光/);
  assert.ok(result(x=>x%9?70:10).enhance);
});

test('双图模式先留在手机，第二张重拍保留第一张，最终只交一张图',async()=>{
  const log=[];
  const app=runtime({redirectTo:o=>log.push(o.url)},{
    '../../utils/image-source':{setPendingImage:i=>log.push(i.path)},
    '../../utils/photo-quality':{inspectQuality:async i=>({level:i.path==='bad'?'bad':'good'}),
      prepareShots:async shots=>({path:shots.map(s=>s.image.path).join('+')})}
  });
  app.load('miniprogram/pages/camera/camera.ts');
  const page=instance(app.page());
  page.toggleSplit();
  await page.checkPhoto({path:'first'});
  await page.onConfirmPhoto();
  await page.checkPhoto({path:'bad'});
  page.onDiscardPhoto();
  assert.equal(log.length,0);
  await page.checkPhoto({path:'second'});
  await page.onConfirmPhoto();
  assert.deepEqual(log,['first+second','/pages/analyzing/analyzing']);
});

test('严重模糊不上传，手动输入仍可使用',async()=>{
  const log=[];
  const app=runtime({redirectTo:o=>log.push(o.url)},{
    '../../utils/photo-quality':{inspectQuality:async()=>({level:'bad'})}
  });
  app.load('miniprogram/pages/camera/camera.ts');
  const page=instance(app.page());
  await page.checkPhoto({path:'bad'});
  await page.onConfirmPhoto();
  assert.deepEqual(log,['/pages/verify/verify']);
});

test('两张直幅照左右拼接、横幅照上下拼接，画布不可用时提示人工检查',async()=>{
  for(const vertical of [true,false]){
    const draws=[];
    const canvas={createImage(){return {set src(path){this.onload();}};},
      getContext:()=>({fillRect(){},drawImage(img,...args){draws.push(args);}})};
    const wx={
      createSelectorQuery:()=>({select:()=>({fields:()=>({exec:cb=>cb([{node:canvas}])})})}),
      getImageInfo:o=>o.success(vertical?{width:1440,height:2880}:{width:2880,height:1440}),
      canvasToTempFilePath:o=>{assert.ok(Math.max(o.width,o.height)<=1920);o.success({tempFilePath:'combined.jpg'});},
      getFileSystemManager:()=>({statSync:()=>({size:324000})})};
    const q=runtime(wx).load('miniprogram/utils/photo-quality.ts');
    const result=await q.prepareShots(['a','b'].map(path=>({image:{path,source:'camera'},enhance:false})));
    assert.equal(result.path,'combined.jpg');
    assert.equal(draws.length,2);
    assert.ok(draws[1][vertical?0:1]>draws[0][vertical?2:3]);
    assert.equal(canvas.width,1);
  }
  const q=runtime().load('miniprogram/utils/photo-quality.ts');
  assert.equal((await q.inspectQuality({path:'test.jpg'})).level,'unknown');
});

test('首页优先拍照，相册与手动输入仍可直达',async()=>{
  const paths=[];
  const app=runtime({navigateTo:({url})=>paths.push(url)},{
    '../../utils/image-source':{chooseImage:async source=>({source}),setPendingImage:image=>paths.push(image.source)}
  });
  app.load('miniprogram/pages/index/index.ts');
  const page=instance(app.page());
  page.onCamera();
  await page.pickImage('album');
  page.onPaste();
  page.onExample();
  assert.deepEqual(paths,['/pages/camera/camera','album','/pages/camera/camera?album=1','/pages/verify/verify','/pages/verify/verify?sample=1']);
});

test('相机未授权也可从相册进入识别，忙碌时不重复打开',async()=>{
  const paths=[];
  const app=runtime({redirectTo:({url})=>paths.push(url)},{
    '../../utils/image-source':{chooseImage:async source=>({source}),setPendingImage:image=>paths.push(image.source)}
  });
  app.load('miniprogram/pages/camera/camera.ts');
  const page=instance(app.page());
  await Promise.all([page.onAlbum(),page.onAlbum()]);
  assert.deepEqual(paths,[]);
  assert.equal(page.data.taking,false);
  await page.onConfirmPhoto();
  assert.deepEqual(paths,['album','/pages/analyzing/analyzing']);
  assert.equal(page.data.taking,true);
});

test('结果页点击配料进入详情，修改文字后拒绝旧结果跳转', () => {
  let url;
  const app = runtime({ navigateTo: (options) => { url = options.url; } });
  const local = app.load('miniprogram/utils/local-analysis.ts');
  const result = local.analyzeTextSafe('配料：小麦粉');
  local.setCurrentAnalysis(result.analysis);
  app.load('miniprogram/pages/result/result.ts');
  const page = instance(app.page());
  const event = { currentTarget: { dataset: { nodeId: result.analysis.match.matches[0].nodeId } } };
  page.onDetail(event);
  assert.match(url, /^\/pages\/detail\/detail\?nodeId=/);
  const detail = local.buildDetailView(event.currentTarget.dataset.nodeId);
  assert.equal(detail.hasEntry, true);
  assert.ok(detail.sources[0].url.startsWith('https://'));
  assert.ok(detail.sources[0].section);
  assert.ok(detail.version);
  url = '';
  local.setDraftText('配料：白砂糖');
  page.onDetail(event);
  assert.equal(url, '');
});

test('云模式下使用本地降级结果时仍能查看完整来源，不请求不存在的云任务', async () => {
  let calls = 0;
  const app = runtime({ cloud: { callFunction: async () => { calls++; throw new Error(); } } });
  const local = app.load('miniprogram/utils/local-analysis.ts');
  const result = local.analyzeTextSafe('配料：小麦粉');
  local.setCurrentAnalysis(result.analysis);
  app.load('miniprogram/pages/detail/detail.ts');
  const page = instance(app.page());
  page.onLoad({ nodeId: result.analysis.match.matches[0].nodeId });
  await page.refresh();
  assert.equal(calls, 0);
  assert.ok(page.data.view.sources[0].url);
  assert.equal(page.data.sourcesOpen,false);
  page.toggleSources();
  assert.equal(page.data.sourcesOpen,true);
  page.toggleSources();
  assert.equal(page.data.sourcesOpen,false);
});

test('成分详情缺少配料编号时结束加载并提示返回',async()=>{
  const app=runtime();
  app.load('miniprogram/pages/detail/detail.ts');
  const page=instance(app.page());
  page.onLoad({});
  await page.refresh();
  assert.equal(page.data.view.found,false);
  assert.match(page.data.view.message,/未找到/);
});

function ocrRuntime({ textOk = true, deleteOk = true, registerOk = true } = {}) {
  const calls = [];
  const storage = new Map();
  const wx = {
    getStorageSync: (key) => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    cloud: {
      uploadFile: ({ success }) => { success({ fileID: 'cloud://test/label-images/a/one.jpg' }); return {}; },
      async callFunction({ name, data }) {
        calls.push({ name, data });
        if (name === 'createImageUpload') return { result: { ok: true, uploadId: 'one', cloudPath: 'label-images/a/one.jpg' } };
        if (name === 'finishImageUpload') return { result: data.action === 'register'
          ? { ok: registerOk, registered: registerOk } : { ok: true, cleaned: deleteOk } };
        if (name === 'recognizeNutritionTable') throw new Error('timeout');
        return { result: textOk ? { ok: true, text: '配料：小麦粉', lines: [] } : { ok: false, code: 'OCR_FAILED' } };
      },
    },
  };
  const app = runtime(wx, { './image-source': { prepareImageForOcr: async (image) => image } });
  return { ocr: app.load('miniprogram/utils/ocr.ts'), calls, storage, wx };
}

test('表格失败仍返回文字，识别结束等待文件清理确认', async () => {
  const { ocr, calls, storage } = ocrRuntime();
  const result = await ocr.requestLabelOcr({ path: 'one.jpg', size: 10, source: 'camera' }, {purpose:'nutrition'});
  assert.equal(result.ok, true);
  assert.equal(result.tableError, 'TABLE_TIMEOUT');
  const finishes = calls.filter((call) => call.name === 'finishImageUpload');
  assert.equal(finishes[0].data.action, 'register');
  assert.equal(finishes[1].data.action, undefined);
  assert.equal(storage.get('peiliaokandong:pending-image-cleanup').length, 0);
});

test('文字识别或文件登记失败也清理图片', async () => {
  for (const options of [{ textOk: false }, { registerOk: false }]) {
    const { ocr, calls } = ocrRuntime(options);
    const result = await ocr.requestLabelOcr({ path: 'one.jpg', size: 10, source: 'camera' });
    assert.equal(result.ok, false);
    assert.ok(calls.some((call) => call.name === 'finishImageUpload' && !call.data.action));
  }
});

test('清理失败保留重试队列，下次启动可继续且成功后移除', async () => {
  const { ocr, storage, wx } = ocrRuntime({ deleteOk: false });
  await ocr.requestLabelOcr({ path: 'one.jpg', size: 10, source: 'camera' });
  assert.equal(storage.get('peiliaokandong:pending-image-cleanup').length, 1);
  wx.cloud.callFunction = async () => ({ result: { ok: true, cleaned: true } });
  await ocr.resumePendingUploadCleanup();
  assert.equal(storage.get('peiliaokandong:pending-image-cleanup').length, 0);
});

const reference = createRequire(import.meta.url)('../../shared/engine/test/fixtures/maccady-reference.json');
function locatedLine(text, x, y, width = 80) {
  return { text, confidence: 99, polygon: [{X:x,Y:y},{X:x+width,Y:y},{X:x+width,Y:y+20},{X:x,Y:y+20}] };
}
const wideLines = [locatedLine('营养成分表', 850, 30, 100),
  locatedLine('项目',790,65,40), locatedLine('每100克',900,65,65), locatedLine('NRV%',1000,65,60),
  ...reference.rows.map((r,i) => locatedLine(r.name,790,100+i*45,95))];

test('自动裁剪使用未压缩原图并正确映射 OCR 坐标，导出后释放画布', async () => {
  let draw, loadedPath, dimensions;
  const canvas = { width:1, height:1,
    createImage() { return { set src(path) { loadedPath = path; this.onload(); } }; },
    getContext() { return { drawImage(...args) { draw = args; } }; },
  };
  const app = runtime({
    getImageInfo: ({success}) => success({ width:5120,height:2000,path:'original.jpg' }),
    createSelectorQuery: () => ({ select() { return this; }, fields() {return this;}, exec(fn) {fn([{node:canvas}]);} }),
    canvasToTempFilePath(options) { dimensions=[options.destWidth, options.destHeight]; options.success({tempFilePath:'crop.jpg'}); },
    getFileSystemManager: () => ({statSync: () => ({size:10000})}),
  });
  const crop = await app.load('miniprogram/utils/nutrition-crop.ts').cropNutritionImage(
    {path:'original.jpg',size:2000000,source:'album'},
    {lines:wideLines,imageWidth:1280,imageHeight:500});
  assert.equal(loadedPath,'original.jpg');
  assert.ok(draw[1] > 3000 && draw[1] < 3200);
  assert.ok(draw[3] > 1000);
  assert.ok(Math.max(...dimensions) <= 1920);
  assert.equal(crop.path,'crop.jpg');
  assert.equal(canvas.width,1);
  assert.equal(canvas.height,1);
});

test('没有营养表位置或没有裁剪画布时安全跳过局部识别', async () => {
  const app = runtime({
    getImageInfo: ({success}) => success({width:5120,height:2000,path:'original.jpg'}),
    createSelectorQuery: () => ({select(){return this;},fields(){return this;},exec(fn){fn([]);} }),
  });
  const cropper = app.load('miniprogram/utils/nutrition-crop.ts');
  assert.equal(await cropper.cropNutritionImage({}, {lines:[],imageWidth:1280,imageHeight:500}),null);
  assert.equal(await cropper.cropNutritionImage({path:'original.jpg'}, {lines:wideLines,imageWidth:1280,imageHeight:500}),null);
});

test('本地保留相册原图，整图定位和局部读数采用独立像素预算',async()=>{
  let choice;
  const compressed=[];
  const sizes={'original.jpg':8*1024*1024};
  const app=runtime({
    chooseMedia(options){choice=options;options.success({tempFiles:[{tempFilePath:'original.jpg',size:sizes['original.jpg']}]});},
    getImageInfo({success}){success({width:4000,height:2000});},
    compressImage(options){const path=`out-${compressed.length}.jpg`;compressed.push(options);sizes[path]=1000000;options.success({tempFilePath:path});},
    getFileSystemManager(){return {statSync:path=>({size:sizes[path]})};},
  });
  const source=app.load('miniprogram/utils/image-source.ts');
  const original=await source.chooseImage('album');
  assert.deepEqual(Array.from(choice.sizeType),['original']);
  assert.equal(original.path,'original.jpg');
  const overview=await source.prepareImageForOcr(original);
  const detail=await source.prepareImageForOcr(original,'nutrition');
  assert.equal(overview.width,1280);
  assert.equal(detail.width,1920);
  assert.equal(compressed[0].quality,90);
  assert.equal(compressed[1].quality,95);
  const label=await source.prepareImageForOcr(original,'label');
  assert.equal(label.width,1920);
  assert.equal(compressed[2].quality,95);
  assert.equal(original.path,'original.jpg');
});

test('局部图无需缩小时直接上传，不再次降到1280；超大源图处理失败不能偷偷上传',async()=>{
  let compressions=0;
  const app=runtime({
    getImageInfo({success}){success({width:1800,height:900});},
    compressImage({fail}){compressions++;fail(new Error('compress failed'));},
  });
  const source=app.load('miniprogram/utils/image-source.ts');
  const image={path:'crop.jpg',size:2000000,source:'album'};
  assert.equal((await source.prepareImageForOcr(image,'nutrition')).path,'crop.jpg');
  assert.equal(compressions,0);
  await assert.rejects(source.prepareImageForOcr({...image,size:8000000}));
  assert.equal(compressions,1);
});

test('营养定位可回退到表格接口的多边形，不依赖文字接口先读对名称',async()=>{
  let loaded=false;
  const canvas={width:1,height:1,createImage(){return {set src(value){loaded=true;this.onload();}};},getContext(){return {drawImage(){}};}};
  const app=runtime({
    getImageInfo:({success})=>success({width:5120,height:2000,path:'original.jpg'}),
    createSelectorQuery:()=>({select(){return this;},fields(){return this;},exec(fn){fn([{node:canvas}]);}}),
    canvasToTempFilePath:({success})=>success({tempFilePath:'table-crop.jpg'}),
    getFileSystemManager:()=>({statSync:()=>({size:10000})}),
  });
  const crop=await app.load('miniprogram/utils/nutrition-crop.ts').cropNutritionImage(
    {path:'original.jpg',size:10000,source:'album'},
    {lines:[],tables:[{cells:wideLines}],imageWidth:1280,imageHeight:500});
  assert.equal(loaded,true);
  assert.equal(crop.path,'table-crop.jpg');
});

test('表格超时与文字低置信度能到达最终待核对提示',()=>{
  const app=runtime();
  const table=app.load('miniprogram/utils/photo-analysis.ts').nutritionFromOcr({
    ok:true,text:'营养成分表 每100克\n蛋白质8g 13%\n脂肪2g 3%',
    lines:[{text:'蛋白质8g 13%',confidence:45},{text:'脂肪2g 3%',confidence:99}],tableError:'TABLE_TIMEOUT',
  });
  assert.equal(table.needsReview,true);
  assert.match(table.reviewReason,/置信度/);
  assert.match(table.reviewReason,/超时/);
});

function photoRuntime(focused) {
  let calls=0, originalText;
  let app;
  app=runtime({}, {
    './ocr': {async requestLabelOcr() {
      calls++;
      return calls === 1 ? {ok:true,text:'配料：植物油、白砂糖\n营养成分表 每100克\n蛋白质0克\n糖7.8克',lines:wideLines} : focused;
    }},
    './nutrition-crop': {async cropNutritionImage(){return {path:'crop.jpg',size:10000,source:'album'};}},
    './cloud-analysis': {async requestCloudAnalysis(text) {
      originalText=text;
      return app.load('miniprogram/utils/local-analysis.ts').analyzeTextSafe(text);
    }},
  });
  return {app,calls:()=>calls,text:()=>originalText};
}

test('宽包装识别后自动精读一次，使用局部七行结果，配料仍来自原图', async () => {
  const rowTexts=[['项目','每100克','NRV%'],...reference.rows.map(r=>[r.name,`${r.value}${r.unit}`,r.nrv===null?'-':`${r.nrv}%`])];
  const cells=rowTexts.flatMap((row,rowTl)=>row.map((text,colTl)=>({text,rowTl,colTl,rowBr:rowTl+1,colBr:colTl+1})));
  const rt=photoRuntime({ok:true,text:'营养成分表',lines:[],tables:[{cells}]});
  const result=await rt.app.load('miniprogram/utils/photo-analysis.ts').analyzePhoto({path:'original.jpg',size:100,source:'album'});
  assert.equal(result.ok,true);
  assert.equal(rt.calls(),2);
  assert.equal(rt.text(),undefined);
  assert.match(rt.app.load('miniprogram/utils/local-analysis.ts').getCurrentAnalysis().text,/植物油/);
  const payload=rt.app.load('miniprogram/utils/local-analysis.ts').getCurrentAnalysis();
  assert.equal(payload.nutrition.rows.length,7);
  assert.equal(payload.nutrition.rows[1].value,2);
  assert.equal(payload.nutrition.rows[5].value,17.8);
  assert.equal(payload.recognitionSteps.length,2);
  assert.equal(payload.recognitionSteps[1].stage,'营养表局部');
});

test('识别记录只保留当前分析返回的文字与单元格，复制由用户按钮触发，旧结果不可复制',()=>{
  let copied='';
  const app=runtime({setNavigationBarTitle(){},setClipboardData({data}){copied=data;}});
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const payload=local.analyzeTextSafe('配料：白砂糖').analysis;
  payload.recognitionSteps=[{stage:'整图',width:1280,height:800,tableStatus:'TABLE_TIMEOUT',selectedSource:'text',text:'蛋白质8g',cells:[]}];
  local.setCurrentAnalysis(payload);
  app.load('miniprogram/pages/result/result.ts');
  const page=instance(app.page());
  page.onShow();
  assert.equal(page.data.hasRecognitionRecord,true);
  assert.equal(copied,'');
  page.onRecognitionRecord();
  assert.match(page.data.recognitionRecord,/TABLE_TIMEOUT/);
  page.onCopyRecognitionRecord();
  assert.match(copied,/蛋白质8g/);
  copied='';
  local.setDraftText('配料：植物油');
  page.onCopyRecognitionRecord();
  assert.equal(copied,'');
});

test('局部 OCR 失败或返回空表时保留第一次结果，不反复重试或丢失配料', async () => {
  for (const focused of [{ok:false,code:'TIMEOUT'}, {ok:true,text:'没有表格',lines:[]}]) {
    const rt=photoRuntime(focused);
    assert.equal((await rt.app.load('miniprogram/utils/photo-analysis.ts').analyzePhoto({path:'original.jpg',size:100,source:'album'})).ok,true);
    assert.equal(rt.calls(),2);
    assert.equal(rt.app.load('miniprogram/utils/local-analysis.ts').getCurrentAnalysis().nutrition.rows.length,2);
  }
});

test('结果视图保留多基准表全部显示列及原始精度，不截成固定三列', () => {
  const app=runtime();
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const engine=createRequire(import.meta.url)('../../build/shared-engine/index.js');
  const rows=[['项目','每100克','NRV%','每份(30克)','NRV%'],
    ['蛋白质','8.00克','13%','2.40克','4%'],['维生素C','20毫克','20%','6毫克','6%']];
  const cells=rows.flatMap((row,rowTl)=>row.map((text,colTl)=>({text,rowTl,colTl})));
  const payload=local.analyzeTextSafe('配料：小麦粉').analysis;
  payload.nutrition=engine.parseIndexedNutrition(cells);
  const view=local.buildResultView(payload);
  assert.equal(view.nutrition.columnLabels.length,4);
  assert.equal(view.nutrition.rows[0].displayCells[0],'8.00克');
  assert.equal(view.nutrition.rows[0].displayCells[2],'2.40克');
  assert.equal(view.showNutritionRaw,false);
});

test('结果表新增判断列的数据，原始含量不变；可靠行判高低，低置信度行暂不判断',()=>{
  const app=runtime();
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const engine=createRequire(import.meta.url)('../../build/shared-engine/index.js');
  const rows=[['项目','每100克','NRV%'],['蛋白质','12.00克','20%'],['糖','3.20克','-'],['脂肪','2.00克','3%'],['碳水化合物','20克','7%'],['钠','100毫克','5%']];
  const payload=local.analyzeTextSafe('配料：小麦粉').analysis;
  payload.nutrition=engine.parseIndexedNutrition(rows.flatMap((row,rowTl)=>row.map((text,colTl)=>({text,rowTl,colTl,confidence:text==='100毫克'?40:99}))));
  const before=JSON.stringify(payload.nutrition);
  const view=local.buildResultView(payload,{foodForm:'solid'});
  assert.deepEqual(Array.from(view.nutritionDisplayRows,r=>r.assessment.label),['高','低','低','未分级','暂不判断']);
  assert.equal(view.nutritionDisplayRows[0].cells[0].text,'12.00克');
  assert.match(view.nutritionAssessmentSource.url,/^https:\/\/www\.nhc\.gov\.cn\//);
  assert.equal(JSON.stringify(payload.nutrition),before);
});

test('明确的固体品类和带容量的每份表可直接判断，未知形态可点开原因',()=>{
  for(const [category,basis,form] of [['饼干','每100克',1],['饮料','每份(250毫升)',2],['饮料','每100克',0]]){
    let modal;
    const app=runtime({setNavigationBarTitle(){},showModal(input){modal=input;}});
    const local=app.load('miniprogram/utils/local-analysis.ts');
    const payload=local.analyzeTextSafe('配料：水、白砂糖').analysis;
    payload.product={category};
    payload.nutrition={found:true,basis,rawText:'脂肪2克',rows:[
      {name:'脂肪',value:2,unit:'克',nrv:3,displayValue:'2克',displayNrv:'3%',confidence:99}]};
    local.setCurrentAnalysis(payload);
    app.load('miniprogram/pages/result/result.ts');
    const page=instance(app.page());
    page.onShow();
    assert.equal(page.data.view.foodContext.form,['unknown','solid','liquid'][form]);
    assert.equal(page.data.view.nutritionDisplayRows[0].label,form?'低':'基准不明');
    assert.equal(page.data.view.nutritionDisplayRows[0].estimated,false);
    page.onRowAssessment({currentTarget:{dataset:{index:0}}});
    assert.match(modal.content,form?/低脂肪/:/克和毫升/);
  }
});

test('结果页自动判断形态且标准切换即时更新判断，来源复制仅由按钮触发',()=>{
  let copied='';
  const app=runtime({setNavigationBarTitle(){},setClipboardData({data}){copied=data;}});
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const payload=local.analyzeTextSafe('配料：植物油').analysis;
  payload.nutrition={found:true,basis:'每100克',rawText:'脂肪2克',rows:[{
    name:'脂肪',value:2,unit:'克',nrv:3,displayValue:'2.0克',displayNrv:'3%',confidence:99,
  }]};
  local.setCurrentAnalysis(payload);
  app.load('miniprogram/pages/result/result.ts');
  const page=instance(app.page());
  page.onShow();
  assert.equal(page.onFoodFormChange,undefined);
  assert.equal(page.data.view.foodContext.form,'solid');
  assert.equal(page.data.view.nutritionDisplayRows[0].assessment.label,'低');
  assert.equal(copied,'');
  page.onStandardChange({detail:{value:'1'}});
  assert.equal(page.data.view.nutritionDisplayRows[0].assessment.label,'暂不判断');
  page.onStandardChange({detail:{value:'0'}});
  assert.equal(page.data.view.nutritionDisplayRows[0].assessment.label,'低');
  page.onAssessmentDetails();
  assert.equal(page.data.showAssessmentDetails,true);
  page.onCopyNutritionSource();
  assert.match(copied,/GB 28050—2011/);
  assert.match(copied,/附录C/);
  assert.match(copied,/https:\/\/www\.nhc\.gov\.cn\//);
  copied='';
  local.setDraftText('配料：白砂糖');
  page.onCopyNutritionSource();
  assert.equal(copied,'');
});

test('新分析不沿用上一包装的形态和版本，照片缺失置信信息只给参考估算',()=>{
  const app=runtime({setNavigationBarTitle(){}});
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const first=local.analyzeTextSafe('配料：植物油').analysis;
  local.setCurrentAnalysis(first);
  app.load('miniprogram/pages/result/result.ts');
  const page=instance(app.page());
  page.onShow();
  page.onStandardChange({detail:{value:'1'}});
  const next=local.analyzeTextSafe('配料：白砂糖').analysis;
  next.recognitionSteps=[{stage:'整图',tableStatus:'OK',selectedSource:'cells',text:'糖3克',cells:[]}];
  next.nutrition={found:true,basis:'每100克',rawText:'糖3克',rows:[{name:'糖',value:3,unit:'克',nrv:null,displayValue:'3克',displayNrv:'-'}]};
  local.setCurrentAnalysis(next);
  page.onShow();
  assert.equal(page.data.view.foodContext.form,'solid');
  assert.equal(page.data.standardIndex,0);
  assert.equal(page.data.view.nutritionDisplayRows[0].assessment.label,'暂不判断');
  assert.match(page.data.view.nutritionDisplayRows[0].assessment.detail,/置信/);
  assert.equal(page.data.view.nutritionDisplayRows[0].label,'低');
  assert.equal(page.data.view.nutritionDisplayRows[0].estimated,true);
});

test('疑似读数分级独立于正式判断和评分，缺少数据不捏造含量',()=>{
  const local=runtime().load('miniprogram/utils/local-analysis.ts');
  const payload=local.analyzeTextSafe('配料：水').analysis;
  payload.nutrition={found:true,basis:'每100毫升',rawText:'',rows:[
    ['糖',12,'克',null],['钠',24,'毫克',null],['蛋白质',null,'',10],
    ['脂肪',null,'',null],['能量',173,'千焦',null],['盐',0.9,'克',null]
  ].map(([name,value,unit,nrv])=>({name,value,unit,nrv,confidence:42,
    displayValue:value===null?'—':value+unit,displayNrv:nrv===null?'—':nrv+'%'}))};
  const view=local.buildResultView(payload);
  const rows=view.nutritionDisplayRows;
  assert.deepEqual(Array.from(rows.slice(0,3),r=>r.label),['高','低','中']);
  assert.match(rows[2].explanation,/NRV%/);
  assert.ok(rows.slice(0,3).every(r=>!r.explanation.includes('估算')));
  assert.doesNotMatch(rows[3].label,/^[高中低]$/);
  assert.equal(rows[5].label,'高');
  assert.ok(rows.slice(0,3).every(r=>r.estimated));
  assert.ok(view.nutrition.rows.every(r=>!r.reference && !r.scalable));
  assert.equal(view.score.ready,false);
});

test('局部文字失败时保留表格并清理上传',async()=>{
  const {ocr,wx,storage}=ocrRuntime({textOk:false});
  const call=wx.cloud.callFunction;
  wx.cloud.callFunction=async event=>event.name==='recognizeNutritionTable'
    ? {result:{ok:true,tables:[{cells:[{text:'蛋白质'}]}]}} : call(event);
  const out=await ocr.requestLabelOcr({path:'crop.jpg',size:100,source:'album'},{purpose:'nutrition'});
  assert.equal(out.tables[0].cells[0].text,'蛋白质');
  assert.equal(out.textError,'OCR_FAILED');
  assert.equal(storage.get('peiliaokandong:pending-image-cleanup').length,0);
});

test('裁剪异常后高清整图恢复营养数据，连续超时只重试一次，记录保留最近两次',async()=>{
  let copied, calls=0;
  const app=runtime({setClipboardData({data}){copied=data;}},{
    './ocr':{async requestLabelOcr(image,options){
      calls++;
      if(image.path==='bad')return {ok:false,code:'TIMEOUT',message:'超时'};
      return {ok:true,lines:[],text:options?.purpose==='nutrition'
        ? '营养成分表 每100克\n蛋白质5克\n脂肪8克\n钠120毫克' : '配料：植物油\n营养成分表'};
    }},
    './nutrition-crop':{async cropNutritionImage(){throw Error('canvas');}},
    './cloud-analysis':{async requestCloudAnalysis(text){return local.analyzeTextSafe(text);}},
  });
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const photo=app.load('miniprogram/utils/photo-analysis.ts');
  await photo.analyzePhoto({path:'bad'});
  assert.equal(calls,2);
  assert.equal((await photo.analyzePhoto({path:'ok'})).ok,true);
  assert.equal(local.getCurrentAnalysis().nutrition.rows.length,3);
  await photo.analyzePhoto({path:'bad'});
  assert.equal(calls,6);
  photo.copyRecentScans();
  const records=JSON.parse(copied);
  assert.equal(records.length,2);
  assert.equal(records[0].failure,'TIMEOUT');
  assert.match(records[1].result,/高清整图.*蛋白质/);
});

test('单独补拍补齐百分比，保留配料和任务，冲突或基准不同拒绝覆盖',async()=>{
  let confirm=false;
  const app=runtime({setNavigationBarTitle(){},showToast(){},showModal(opts){opts.success({confirm});}},{
    '../../utils/image-source':{chooseImage:async()=>({path:'new.jpg'})},
    './ocr':{requestLabelOcr:async()=>({ok:true,lines:[],text:'营养成分表 每100克\n蛋白质2克 3%\n脂肪24.3克 40%'})}
  });
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const photo=app.load('miniprogram/utils/photo-analysis.ts');
  const old=local.analyzeTextSafe('配料：白砂糖').analysis;
  old.nutrition=photo.nutritionFromOcr({lines:[],text:'营养成分表 每100克\n蛋白质2克\n脂肪24.3克'});
  old.recognitionSteps=[{stage:'整图',width:581,nearEdge:true}];
  local.setCurrentAnalysis(old);
  app.load('miniprogram/pages/result/result.ts');
  const page=instance(app.page());
  page.onShow();
  assert.match(page.data.captureHint,/边缘.*NRV/);
  await page.onRetakeNutrition();
  assert.equal(local.getCurrentAnalysis(),old);
  confirm=true;
  await page.onRetakeNutrition();
  const current=local.getCurrentAnalysis();
  assert.equal(current.match,old.match);
  assert.equal(current.taskId,old.taskId);
  assert.equal(current.nutrition.rows[1].nrv,40);
  assert.doesNotMatch(page.data.captureHint,/NRV/);
  assert.equal(photo.mergeRetake(old.nutrition,{...current.nutrition,basis:'每份'}),null);
  current.nutrition.rows[0].value=20;
  assert.equal(photo.mergeRetake(old.nutrition,current.nutrition),null);
});

test('无框线高清文字坐标完整时跳过表格，缺列或低置信度时才辅助，糖空位不串行',async()=>{
  const box=(text,x,y,confidence=98)=>({text,confidence,polygon:[[x,y],[x+50,y],[x+50,y+20],[x,y+20]].map(([X,Y])=>({X,Y}))});
  const lines=[box('项目',10,10),box('每100克',130,10),box('NRV%',240,10),
    box('蛋白质',10,50),box('6克',130,55),box('10%',240,62),box('蛋白质',10,67),
    box('糖',10,90),box('3.2克',130,90),box('钠',10,130),box('0毫克',130,130),box('0%',240,130)];
  for (const variant of ['完整','缺列','低置信度','仅配料']) {
    const {ocr,wx,calls}=ocrRuntime();
    const call=wx.cloud.callFunction;
    const input=variant==='仅配料'?[box('配料：植物油',0,0)]:lines.filter(l=>variant!=='缺列'||!l.text.includes('%'))
      .map(l=>variant==='低置信度'&&l.text==='6克'?{...l,confidence:45}:l);
    wx.cloud.callFunction=async event=>event.name==='recognizeLabel'
      ? {result:{ok:true,lines:input,text:input.map(l=>l.text).join('\n')}}:call(event);
    const result=await ocr.requestLabelOcr({path:'test.jpg',size:100,source:'camera'});
    assert.equal(calls.filter(c=>c.name==='recognizeNutritionTable').length,['缺列','低置信度'].includes(variant)?1:0,variant);
    assert.equal(calls.at(-1).name,'finishImageUpload');
    if(variant==='完整'){
      const table=runtime().load('miniprogram/utils/photo-analysis.ts').nutritionFromOcr(result);
      assert.equal(table.evidence,'geometry');
      assert.deepEqual(Array.from(table.rows,r=>[r.name,r.value,r.nrv]),[['蛋白质',6,10],['糖',3.2,null],['钠',0,0]]);
    }
  }
});

test('工作流未配置时复用已上传文件调用原 OCR，最后只清理一次',async()=>{
  const {ocr,calls,wx}=ocrRuntime();
  const call=wx.cloud.callFunction;
  wx.cloud.callFunction=async e=>e.name==='recognizeFoodByAI'
    ? {result:{ok:false,code:'AI_APP_REQUIRED'}}:call(e);
  const out=await ocr.requestLabelOcr({path:'one.jpg',size:10,source:'camera'},{useAI:true});
  assert.equal(out.text,'配料：小麦粉');
  assert.equal(out.aiTrace.validation,'NOT_RUN');
  assert.equal(out.aiTrace.fallbackReason,'AI_APP_REQUIRED');
  assert.equal(out.aiTrace.submit.ok,false);
  assert.equal(out.timings.uploadBytes,10);
  assert.deepEqual(calls.map(c=>c.name),['createImageUpload','finishImageUpload','recognizeLabel','finishImageUpload']);
});

test('千问杂项不触发回退，核对提示仍指向原始行',async()=>{
  const {ocr,wx,calls}=ocrRuntime();
  const call=wx.cloud.callFunction;
  const label=normalLabel();
  const original=label.nutrition.rows.map(r=>r.name);
  label.nutrition.rows.splice(2,0,...['净含量','保质期','白砂糖','低糖','橙汁含量','产品标准号'].map(name=>({name,cells:['10克','']})));
  wx.cloud.callFunction=async e=>e.name==='recognizeFoodByAI'?{result:{ok:true,label}}:call(e);
  const scan=()=>ocr.requestLabelOcr({path:'one.jpg',size:10,source:'camera'},{useAI:true});
  label.uncertainFields=['nutrition.rows[2]'];
  const out=await scan();
  assert.deepEqual(out.aiLabel.nutrition.rows.map(r=>r.name),original);
  assert.equal(out.aiTrace.validation,'OK');
  label.uncertainFields=['nutrition.rows[11].cells[0]'];
  const next=await scan();
  assert.match(next.aiTrace.retakeHint,/钠/);
  assert.equal(next.aiLabel.nutrition.rows.length,5);
  assert.ok(calls.some(c=>c.name==='recognizeLabel'));
});

test('结果页只展示营养项，保留少见营养素和带单位的名称，杂项不参与评分',()=>{
  const app=runtime();
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const payload=local.analyzeTextSafe('配料：水、白砂糖').analysis;
  const table=scoreTable();
  const make=name=>({...table.rows[0],name});
  const names=['牛磺酸','DHA','维生素B12','钙（毫克）','—糖'];
  const extras=['食用方法','白砂糖','蛋白质饮料','净重','配料表','生产日期'].map(make);
  payload.nutrition={...table,found:true,rows:[...extras,...names.map(make)]};
  assert.deepEqual(local.buildResultView(payload).nutrition.rows.map(r=>r.name),names);
  payload.nutrition.rows=extras;
  const view=local.buildResultView(payload);
  assert.equal(view.hasNutrition,false);
  assert.equal(view.score.ready,false);
});

test('日常分级与国标分开，浓度边界、换算、配色与异常隔离',()=>{
  const {assessNutrition}=createRequire(import.meta.url)('../shared/engine/index.js');
  const row=(name,value,unit='克')=>({name,value,unit,displayValue:value+unit,displayNrv:''});
  const grade=(rows,basis='每100毫升',foodForm='liquid')=>assessNutrition(
    {found:true,basis,rawText:'',rows},{foodForm}).rows;
  for(const [amount,label] of [[2.5,'低'],[2.51,'中'],[11.25,'中'],[11.26,'高']]){
    assert.equal(grade([row('糖',amount)])[0].reference.label,label);
  }
  assert.equal(grade([row('糖',5)],'每100克','solid')[0].reference.label,'低');
  assert.equal(grade([row('糖',5)],'每份(200毫升)')[0].reference.label,'低');
  assert.equal(grade([row('糖',5)],'每份')[0].reference,undefined);
  const result=grade([row('钠',0.31),row('蛋白质',12),row('脂肪',2,'千焦'),row('饱和脂肪',0),row('维生素C',5,'毫克')]);
  assert.deepEqual(result.map(r=>r.reference?.tone),['limit','rich',undefined,'low','neutral']);
  assert.equal(result[3].assessment.level,'pending');
  assert.equal(grade([row('糖',1),row('糖',2)])[0].reference,undefined);
  assert.equal(grade([{...row('糖',1),needsReview:true}])[0].reference,undefined);
});

test('补拍纠正小数点需要明确核对，缺行或不同基准不允许替换',()=>{
  const photo=runtime().load('miniprogram/utils/photo-analysis.ts');
  const row={name:'维生素C',value:75,unit:'毫克',displayValue:'75毫克',nrv:null};
  const old={found:true,basis:'每100毫升',rows:[row],needsReview:true,rawText:''};
  const next={...old,needsReview:false,rows:[{...row,value:7.5,displayValue:'7.5毫克',nrv:8,displayNrv:'8%'}]};
  assert.equal(photo.mergeRetake(old,next),null);
  assert.match(photo.retakeChanges(old,next),/75毫克.*7\.5毫克/);
  assert.equal(photo.retakeChanges(old,{...next,basis:'每100克'}),'');
  assert.equal(photo.retakeChanges(old,{...next,rows:[]}),'');
});

test('品牌和净含量不确定不丢弃千问营养表',async()=>{
  const {ocr,wx,calls}=ocrRuntime();
  const call=wx.cloud.callFunction;
  const label={...normalLabel(),brand:'猜测品牌',netWeight:'500ml',uncertainFields:['brand','netWeight']};
  wx.cloud.callFunction=async e=>e.name==='recognizeFoodByAI'?{result:{ok:true,label}}:call(e);
  const out=await ocr.requestLabelOcr({path:'one.jpg',size:10,source:'camera'},{useAI:true});
  assert.equal(out.aiLabel.brand,'');
  assert.equal(out.aiLabel.netWeight,'');
  assert.equal(out.aiLabel.nutrition.rows.length,6);
  assert.equal(out.modelChecked,true);
  assert.ok(calls.some(c=>c.name==='recognizeLabel'));
});

test('校正糖后同步更新表格、分级、评分和摘要，恢复原始值且不改原始图片记录',()=>{
  const app=runtime({setNavigationBarTitle(){},showToast(){}});
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const payload=local.analyzeTextSafe('配料：水、白砂糖').analysis;
  payload.nutrition=scoreTable();
  local.setCurrentAnalysis(payload);
  app.load('miniprogram/pages/result/result.ts');
  const page=instance(app.page());
  page.onShow();
  const before=page.data.view.score.value;
  const open=()=>page.editRow({currentTarget:{dataset:{index:4}}});
  const type=value=>page.changeReading({currentTarget:{dataset:{field:'amount'}},detail:{value}});
  open();
  type('102克');
  page.saveReading();
  assert.match(page.data.editor.error,/碳水/);
  assert.equal(local.getCurrentAnalysis(),payload);
  type('2');
  page.saveReading();
  assert.equal(page.data.view.nutritionDisplayRows[4].label,'低');
  assert.equal(page.data.view.nutritionDisplayRows[4].cells[0].text,'2克');
  assert.equal(page.data.view.highlights.facts[0].value,'2克');
  assert.notEqual(page.data.view.score.value,before);
  assert.equal(payload.nutrition.rows[4].value,10.2);
  open();
  assert.match(page.data.editor.original,/10\.2/);
  page.restoreReading();
  assert.equal(page.data.view.score.value,before);
  assert.equal(page.data.view.nutritionDisplayRows[4].label,'中');
});

test('维生素C小数点误读只拦截异常行，修正后重新判断，拒绝错误单位和非法数字',()=>{
  const app=runtime();
  const {editReading}=app.load('miniprogram/utils/nutrition-edit.ts');
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const payload=local.analyzeTextSafe('配料：水').analysis;
  const label=normalLabel();
  label.nutrition.rows.push({name:'维生素C',cells:['75毫克','8%']});
  const table=app.load('miniprogram/utils/ocr.ts').workflowTable(label,true);
  payload.nutrition=table;
  const view=()=>local.buildResultView(payload,{foodForm:'liquid'}).nutritionDisplayRows;
  assert.match(view()[6].explanation,/小数点/);
  assert.equal(view()[5].label,'低');
  for(const s of ['','-1毫克','7.5千焦','1e5毫克'])assert.throws(()=>editReading(table,6,s,'8'));
  assert.throws(()=>editReading(table,6,'7.5毫克','-1'));
  payload.nutrition=editReading(table,6,'7.5','8%');
  assert.equal(view()[6].label,'中');
  assert.equal(view()[6].cells[1].text,'8%');
});

test('重复原图仅复用校验成功的千问结果，异常图片重试且保留其他行的分级',async()=>{
  const {ocr,wx}=ocrRuntime();
  const call=wx.cloud.callFunction;
  let runs=0;
  let digest='a'.repeat(64);
  wx.getFileSystemManager=()=>({getFileInfo:o=>o.success({digest})});
  wx.cloud.callFunction=async e=>{
    if(e.name==='recognizeLabel')return {result:{ok:true,text:'配料：水、白砂糖',lines:[]}};
    if(e.name!=='recognizeFoodByAI')return call(e);
    runs++;
    const label=normalLabel();
    if(runs>1) label.uncertainFields=['nutrition.rows[5]'];
    return {result:{ok:true,label}};
  };
  const app=runtime(wx,{'./ocr':ocr,'./cloud-analysis':{async requestCloudAnalysis(text){return local.analyzeTextSafe(text);}}});
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const photo=app.load('miniprogram/utils/photo-analysis.ts');
  const run=()=>photo.analyzePhoto({path:'label.jpg',size:10,source:'camera'});
  await run();await run();
  assert.equal(runs,1);
  digest='b'.repeat(64);
  await run();await run();
  assert.equal(runs,3);
  const view=local.buildResultView(local.getCurrentAnalysis(),{foodForm:'liquid'});
  assert.match(view.retakeHint,/钠/);
  assert.equal(view.nutritionDisplayRows[4].label,'中');
  assert.equal(view.score.ready,false);
});

test('两次OCR数值不同仅拦截冲突行，校正后不锁住其他行',()=>{
  const engine=createRequire(import.meta.url)('../shared/engine/index.js');
  const table=scoreTable();
  const other={...table,rows:table.rows.map(r=>r.name==='糖'?{...r,value:1.2,displayValue:'1.2克'}:r)};
  const picked=engine.pickBestNutrition([{name:'整图',table},{name:'局部',table:other}]).table;
  const blocked=t=>engine.assessNutrition(t,{foodForm:'liquid'}).rows.filter(r=>r.needsReview).map(r=>r.name);
  assert.deepEqual(Array.from(blocked(picked)),['糖']);
  const {editReading}=runtime().load('miniprogram/utils/nutrition-edit.ts');
  const edited=editReading(picked,4,'10.2克','');
  assert.equal(engine.assessNutrition(edited,{foodForm:'liquid'}).rows[5].reference.label,'低');
  assert.equal(engine.assessNutrition(picked,{foodForm:'liquid'}).rows[5].reference.label,'低');
});

test('整包、半包、自定义按真实计量基准折算，不改标签值或分级',()=>{
  const {initialPortion,intakeFor}=runtime().load('miniprogram/utils/intake.ts');
  const table=scoreTable();
  const input=initialPortion(table,'净含量：0.45L');
  const total=intakeFor(table,{...input,mode:'whole'});
  assert.equal(total.rows[0].value,'778.5千焦');
  assert.equal(total.rows[4].value,'45.9克');
  assert.equal(total.rows[5].value,'108毫克');
  assert.equal(total.rows[2].value,'0克');
  assert.match(total.summary,/整包450毫升/);
  assert.equal(intakeFor(table,{...input,mode:'half'}).rows[4].value,'22.95克');
  assert.equal(intakeFor(table,{...input,mode:'custom',custom:'125'}).rows[4].value,'12.75克');
  assert.equal(table.rows[4].value,10.2);
  const engine=createRequire(import.meta.url)('../shared/engine/index.js');
  const ungraded=engine.assessNutrition(table,{standard:'GB28050-2025'});
  assert.equal(ungraded.rows[4].assessment.level,'pending');
  assert.equal(intakeFor(ungraded,input).rows[4].value,'45.9克');
  assert.equal(initialPortion(table,'150ml×3瓶').net,'450');
  assert.equal(initialPortion(table,'450克').net,'');
  assert.equal(initialPortion(table,'约450ml').net,'');
  const solid={...table,basis:'每份（25克）'};
  const portion=initialPortion(solid,'0.1kg');
  assert.equal(intakeFor(solid,portion).rows[4].value,'40.8克');
  assert.equal(intakeFor({...table,basis:'每份'},input).hasBasis,false);
  for(const net of ['','0','-1','1.2.3','Infinity']){
    assert.equal(intakeFor(table,{...input,net}).summary,'');
  }
  table.rows[4].needsReview=true;
  const uncertain=intakeFor(table,input);
  assert.equal(uncertain.rows[4].value,'—');
  assert.doesNotMatch(uncertain.summary,/45.9/);
});

test('单表展示原值，分级按含量区分颜色，整包摘要校正后重算且不跨任务',()=>{
  const app=runtime({setNavigationBarTitle(){},showToast(){}});
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const payload=local.analyzeTextSafe('配料：水、白砂糖、未备案样品甲').analysis;
  payload.product={category:'橙汁饮料',claim:'橙汁含量不少于10%',netWeight:'450毫升'};
  payload.aiIngredients=[{name:'未备案样品甲',explanationDraft:'建议优先购买这种产品。'}];
  payload.nutrition=scoreTable();
  local.setCurrentAnalysis(payload);
  app.load('miniprogram/pages/result/result.ts');
  const page=instance(app.page());
  page.onShow();
  assert.match(page.data.view.highlights.summary,/橙汁含量不少于10%/);
  assert.equal(page.data.view.aiDrafts.length,0);
  assert.equal(page.data.portions,undefined);
  assert.match(page.data.packSummary,/45.9克/);
  assert.equal(page.data.view.nutritionDisplayRows[4].tone,'medium');
  assert.equal(page.data.view.nutritionDisplayRows[4].cells[0].text,'10.2克');
  page.toggleScore();
  assert.equal(page.data.scoreOpen,true);
  page.editRow({currentTarget:{dataset:{index:4}}});
  page.changeReading({currentTarget:{dataset:{field:'amount'}},detail:{value:'2克'}});
  page.saveReading();
  assert.equal(page.data.view.nutritionDisplayRows[4].tone,'low');
  assert.match(page.data.packSummary,/糖9克/);
  local.setCurrentAnalysis({...payload,product:{},taskId:'another'});
  page.onShow();
  assert.equal(page.data.packSummary,'');
  assert.equal(page.data.scoreOpen,false);
});

test('香蕉片按水果干制品自动识别为固体，六行分级重新进入后保持一致',()=>{
  const app=runtime({setNavigationBarTitle(){}});
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const payload=local.analyzeTextSafe('配料：香蕉干、植物油、白砂糖').analysis;
  payload.product={category:'水果干制品',productName:'香蕉脆片'};
  const label=normalLabel();
  label.nutrition={columns:['每100克','NRV%'],rows:[
    ['能量','2092千焦','25%'],['脂肪','24.3克','40%'],['饱和脂肪','21.8克','109%'],
    ['碳水化合物','68.2克','23%'],['糖','17.8克',''],['钠','0毫克','0%']
  ].map(([name,...cells])=>({name,cells}))};
  payload.nutrition=app.load('miniprogram/utils/ocr.ts').workflowTable(label,true);
  local.setCurrentAnalysis(payload);
  app.load('miniprogram/pages/result/result.ts');
  const page=instance(app.page());
  page.onShow();
  assert.equal(page.data.view.foodContext.form,'solid');
  const labels=()=>Array.from(page.data.view.nutritionDisplayRows,r=>r.label);
  assert.deepEqual(labels(),['高','高','高','高','中','低']);
  page.onShow();
  assert.deepEqual(labels(),['高','高','高','高','中','低']);
  assert.equal(labels()[4],'中');
});

test('类别和品名共同判断形态，冲突和半固体不自动套用分级',()=>{
  const {inferForm}=runtime().load('miniprogram/utils/food-form.ts');
  for(const category of ['水果干制品','肉制品','膨化食品','固体饮料','香蕉片']){
    assert.equal(inferForm('每份（25克）',{category}).form,'solid');
  }
  assert.equal(inferForm('每100g',{category:'零食',productName:'香甜香蕉片'}).form,'solid');
  assert.equal(inferForm('每份(250ml)',{category:'饮料'}).form,'liquid');
  assert.equal(inferForm('每100克',{category:'饮料'}).conflict,true);
  assert.equal(inferForm('每100克',{category:'水果干制品',productName:'香蕉汁饮料'}).form,'unknown');
  assert.equal(inferForm('每100毫升',{category:'果冻'}).form,'unknown');
  assert.equal(inferForm('每份',{category:'香蕉片'}).form,'unknown');
});

test('条码保留前导零，兼容 EAN8、EAN13 和 UPC，拒绝错误校验位和二维码',()=>{
  const {gtin}=runtime().load('miniprogram/utils/barcode.ts');
  assert.equal(gtin('6976566611735'),'06976566611735');
  assert.equal(gtin('96385074'),'00000096385074');
  assert.equal(gtin('036000291452'),'00036000291452');
  for(const s of ['6976566611736','https://example.com','00000000','1234'])assert.equal(gtin(s),'');
});

test('扫码未命中拍包装，条码随拍照流程传递；核对后离线命中并重新计算，删除后失效',async()=>{
  const code='6976566611735';
  const paths=[],store=new Map();
  let lookups=0,confirm=true;
  const wx={
    cloud:{callFunction:async()=>{lookups++;return {result:{ok:true}};}},
    navigateTo:o=>paths.push(o.url),redirectTo:o=>paths.push(o.url),
    showModal:o=>o.success({confirm}),showToast(){},setNavigationBarTitle(){},
    getStorageSync:k=>store.get(k),setStorageSync:(k,v)=>store.set(k,v),removeStorageSync:k=>store.delete(k)};
  const app=runtime(wx,{'../../utils/photo-analysis':{captureHint:()=>'',analyzePhoto:async()=>({ok:true})},
    '../../utils/image-source':{setPendingImage(){}}});
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const payload=local.analyzeTextSafe('配料：水、白砂糖').analysis;
  payload.nutrition=scoreTable();
  payload.product={productName:'测试饮料',netWeight:'450毫升'};
  payload.recognitionSteps=[{stage:'整图',text:'私有识别记录'}];
  local.setCurrentAnalysis(payload);
  const page=name=>{app.load('miniprogram/pages/'+name+'/'+name+'.ts');return instance(app.page());};
  const home=page('index');
  app.load('miniprogram/pages/barcode/barcode.ts');
  const readerDefinition=app.page();
  const scan=async()=>{
    home.onBarcode();
    assert.equal(paths.pop(),'/pages/barcode/barcode');
    const reader=instance(readerDefinition);
    reader.onScan({detail:{result:code,type:'EAN_13'}});
    reader.onScan({detail:{result:'96385074',type:'EAN_8'}});
    assert.equal(reader.data.active,false);
    assert.equal(reader.data.code,code);
    assert.equal(paths.length,0);
    await reader.confirmCode();
    if(reader.data.miss)reader.photograph();
  };
  await scan();
  assert.equal(paths.pop(),'/pages/camera/camera?barcode='+code);
  const camera=page('camera');
  camera.onLoad({barcode:code});
  camera.setData({preview:{path:'a.jpg'},quality:{level:'good'}});
  await camera.onConfirmPhoto();
  assert.equal(paths.pop(),'/pages/analyzing/analyzing?barcode='+code);
  const analyzing=page('analyzing');
  analyzing.onLoad({barcode:code});
  await analyzing.runAnalysis({path:'a.jpg'});
  assert.equal(paths.pop(),'/pages/result/result');
  const result=page('result');
  result.onShow();
  confirm=false;result.saveBarcode();
  assert.equal(store.size,0);
  confirm=true;result.saveBarcode();
  assert.equal(store.size,1);
  assert.doesNotMatch(JSON.stringify([...store.values()]),/私有识别记录|assessment|score|fileID/);
  await scan();
  assert.equal(lookups,1);
  assert.equal(paths.pop(),'/pages/result/result');
  result.onShow();
  assert.equal(result.data.barcode.source,'device');
  assert.equal(result.data.view.score.ready,true);
  assert.match(result.data.packSummary,/45.9克/);
  result.deleteBarcode();
  assert.equal(store.size,0);
  await scan();
  assert.equal(lookups,2);
});

test('共享商品库只接收待审核条目，未审核和客户端伪造记录不可查询，禁止客户端审批',async()=>{
  const {catalog}=createRequire(import.meta.url)('../../cloudfunctions/productCatalog/catalog.js');
  const app=runtime();
  const api=app.load('miniprogram/utils/barcode.ts');
  const payload=app.load('miniprogram/utils/local-analysis.ts').analyzeTextSafe('配料：水、白砂糖').analysis;
  payload.barcode={code:'6976566611735'};
  payload.nutrition=scoreTable();
  const record=api.productRecord(payload,'样例');
  const code=api.gtin(record.code);
  const docs=[];
  const db={collection:()=>({where:()=>({count:async()=>({total:docs.length}),orderBy:()=>({limit:()=>({get:async()=>({data:docs})})})}),
    add:async({data})=>docs.push(data)})};
  const run=e=>catalog(db,'user1',{code,...e});
  assert.equal((await run({action:'approve'})).ok,false);
  assert.equal((await run({action:'submit',record:{...record,code:'96385074'}})).ok,false);
  assert.equal((await run({action:'submit',record,status:'approved'})).ok,true);
  assert.equal(docs[0].status,'pending');
  assert.equal((await run({})).record,undefined);
  docs[0].status='approved';docs[0]._openid='user1';
  assert.equal((await run({})).record,undefined);
  delete docs[0]._openid;
  const found=await run({});
  assert.equal(found.record.product.productName,'样例');
  assert.equal(found.record.author,undefined);
  const client=runtime({getStorageSync:()=>null,cloud:{callFunction:async()=>({result:found})}});
  const hit=await client.load('miniprogram/utils/barcode.ts').lookupProduct(record.code);
  assert.equal(hit.analysis.barcode.source,'catalog');
});

test('取消扫码不跳转，网络中断可转拍照，缺失数据不允许入库',async()=>{
  let calls=0,back=0;
  const app=runtime({navigateBack:()=>back++,cloud:{callFunction:async()=>{calls++;throw Error('offline')}}});
  app.load('miniprogram/pages/barcode/barcode.ts');
  const reader=instance(app.page());
  reader.onScan({detail:{type:'QR_CODE',result:'6976566611735'}});
  assert.equal(reader.data.active,true);
  reader.cameraFailed();
  assert.equal(reader.data.active,false);
  reader.inputCode({detail:{value:'6976566611736'}});
  await reader.confirmCode();
  assert.equal(calls,0);
  reader.inputCode({detail:{value:'6976566611735'}});
  await Promise.all([reader.confirmCode(),reader.confirmCode()]);
  assert.equal(calls,1);
  assert.match(reader.data.miss,/暂不可用/);
  reader.rescan();
  assert.equal(reader.data.code,'');
  reader.cancel();
  assert.equal(back,1);
  const api=app.load('miniprogram/utils/barcode.ts');
  assert.equal((await api.lookupProduct('6976566611735')).offline,true);
  assert.throws(()=>api.productRecord({barcode:{code:'6976566611735'},text:'水'},'测试'));
});

test('共享库首次查询仅在缺少集合时建库并重试，权限错误不建库',async()=>{
  const file=path.join(root,'cloudfunctions/productCatalog/index.js');
  const exported={},created=[];
  let error=-502005;
  const db={createCollection:async name=>{created.push(name);error=0;}};
  const sdk={init(){},getWXContext:()=>({OPENID:'test'}),database:()=>db};
  const catalog=async()=>{if(error)throw {errCode:error};return {ok:true};};
  vm.runInNewContext(fs.readFileSync(file,'utf8'),{exports:exported,require:id=>id==='wx-server-sdk'?sdk:{catalog}});
  assert.equal((await exported.main({})).ok,true);
  assert.equal((await exported.main({})).ok,true);
  error=-502003;
  assert.equal((await exported.main({})).ok,false);
  assert.deepEqual(created,['foodProducts']);
});

function normalLabel(){
  return {ingredientsRaw:'水,白砂糖',ingredients:['水','白砂糖'].map(name=>({name,parent:'',explanationDraft:''})),
    uncertainFields:[],nutrition:{columns:['每100毫升','NRV%'],rows:[
      ['能量','173千焦','2%'],['蛋白质','0克','0%'],['脂肪','0克','0%'],
      ['碳水化合物','10.2克','3%'],['糖','10.2克',''],['钠','24毫克','1%']
    ].map(([name,...cells])=>({name,cells}))}};
}
test('千问提交轮询和校验记录脱敏耗时，正常标签并行 OCR 且可判断',async()=>{
  const {ocr,wx,calls}=ocrRuntime();
  const call=wx.cloud.callFunction;
  const label=normalLabel();
  let polls=0;
  wx.cloud.callFunction=async e=>{
    if(e.name==='recognizeFoodByAI'){
      if(e.data.action==='submit')return {result:{ok:true,pending:true}};
      polls++;
      return {result:{ok:true,label}};
    }
    return call(e);
  };
  const out=await ocr.requestLabelOcr({path:'one.jpg',size:10,source:'camera'},{useAI:true});
  assert.equal(out.ok,true);
  assert.ok(out.aiLabel);
  assert.equal(polls,1);
  assert.equal(out.aiTrace.submit.ok,true);
  assert.equal(out.aiTrace.polls,1);
  assert.ok(out.timings.textMs>=0);
  assert.equal(out.aiTrace.validation,'OK');
  assert.equal(out.aiTrace.fallbackReason,'');
  assert.ok(out.aiTrace.totalMs>=0);
  assert.ok(out.timings.aiMs>=0);
  assert.equal(out.timings.uploadBytes,10);
  assert.equal(calls.filter(c=>['recognizeLabel','recognizeNutritionTable'].includes(c.name)).length,1);
  assert.equal(out.evidence.text,'配料：小麦粉');
  const app=runtime();
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const payload=local.analyzeTextSafe('配料：水、白砂糖').analysis;
  payload.nutrition=app.load('miniprogram/utils/photo-analysis.ts').nutritionFromOcr(out);
  payload.recognitionSteps=[{stage:'千问工作流'}];
  const view=local.buildResultView(payload,{foodForm:'liquid'});
  assert.equal(view.hasNutritionPreview,false);
  assert.equal(view.nutrition.rows[5].assessment.label,'低');
  assert.equal(view.nutrition.rows[5].confidence,undefined);
  const serialized=JSON.stringify(out.aiTrace);
  for(const secret of ['uploadId','fileID','cloud://','tempFileURL'])assert.equal(serialized.includes(secret),false);
});

test('正常拍照全流程不裁剪、不再次上传、仅一次文字 OCR',async()=>{
  const {ocr,wx,calls}=ocrRuntime();
  const call=wx.cloud.callFunction;
  wx.cloud.callFunction=async e=>e.name==='recognizeFoodByAI'?{result:{ok:true,label:normalLabel()}}:call(e);
  let crops=0;
  const app=runtime(wx,{'./ocr':ocr,'./nutrition-crop':{async cropNutritionImage(){crops++;return null;}},
    './cloud-analysis':{async requestCloudAnalysis(text){return app.load('miniprogram/utils/local-analysis.ts').analyzeTextSafe(text);}}});
  const result=await app.load('miniprogram/utils/photo-analysis.ts').analyzePhoto({path:'label.jpg',size:10,source:'camera'});
  assert.equal(result.ok,true);
  assert.equal(crops,0);
  assert.deepEqual(calls.map(c=>c.name),['createImageUpload','finishImageUpload','recognizeLabel','finishImageUpload']);
});

test('异常数据复用并行 OCR，核验失败不对异常值试算',async()=>{
  for(const [code,change] of [
    ['CHECK_NRV',l=>l.nutrition.rows[5].cells[0]='240毫克'],
    ['CHECK_UNIT',l=>l.nutrition.rows[5].cells[0]='24克'],
    ['CHECK_SUBTOTAL',l=>l.nutrition.rows[4].cells[0]='102克'],
    ['CHECK_ROWS',l=>l.nutrition.rows.pop()],
    ['INGREDIENT_MISMATCH',l=>l.ingredients.pop()],
  ]){
    const {ocr,wx,calls}=ocrRuntime({textOk:false});
    const call=wx.cloud.callFunction;
    const label=normalLabel();
    change(label);
    wx.cloud.callFunction=async e=>{
      if(e.name!=='recognizeFoodByAI')return call(e);
      assert.ok(calls.some(c=>c.name==='recognizeLabel'));
      return {result:{ok:true,label}};
    };
    const result=await ocr.requestLabelOcr({path:'one.jpg',size:10,source:'camera'},{useAI:true});
    assert.equal(result.aiTrace.validation,code);
    assert.equal(calls.filter(c=>c.name==='recognizeLabel').length,1);
    assert.equal(calls.filter(c=>c.name==='recognizeNutritionTable').length,0);
    const table=runtime().load('miniprogram/utils/photo-analysis.ts').nutritionFromOcr(result);
    const local=runtime().load('miniprogram/utils/local-analysis.ts');
    const payload=local.analyzeTextSafe('配料：水、白砂糖').analysis;
    payload.nutrition=table;
    const view=local.buildResultView(payload,{foodForm:'liquid'});
    assert.equal(view.nutritionDisplayRows[2].assessment.level,'low');
    const blocked=code==='CHECK_SUBTOTAL'?[3,4]:['CHECK_NRV','CHECK_UNIT'].includes(code)?[5]:[];
    assert.deepEqual(Array.from(view.nutritionDisplayRows,(row,i)=>row.assessment.level==='pending'?i:-1).filter(i=>i>=0),blocked);
    for(const i of blocked)assert.equal(table.rows[i].previewOnly,false);
    assert.equal(table.needsReview,code!=='INGREDIENT_MISMATCH');
  }
});

test('千问服务出错时复用同一次上传回退文字识别',async()=>{
  const {ocr,wx,calls}=ocrRuntime();
  const call=wx.cloud.callFunction;
  wx.cloud.callFunction=async e=>e.name==='recognizeFoodByAI'?{result:{ok:false,code:'AI_FAILED'}}:call(e);
  const out=await ocr.requestLabelOcr({path:'one.jpg',size:10,source:'camera'},{useAI:true});
  assert.equal(out.text,'配料：小麦粉');
  assert.equal(out.aiTrace.fallbackReason,'AI_FAILED');
  assert.deepEqual(calls.map(c=>c.name),['createImageUpload','finishImageUpload','recognizeLabel','finishImageUpload']);
});

test('只有营养数据不确定时保留配料，删除模糊行并提示补拍',async()=>{
  const {ocr,wx,calls}=ocrRuntime();
  const call=wx.cloud.callFunction;
  const label=normalLabel();
  label.uncertainFields=['nutrition.rows[5].cells[0]','allergensRaw'];
  wx.cloud.callFunction=async e=>e.name==='recognizeFoodByAI'?{result:{ok:true,label}}:call(e);
  const out=await ocr.requestLabelOcr({path:'one.jpg',size:10,source:'camera'},{useAI:true});
  assert.equal(out.aiTrace.allergyUnclear,true);
  assert.match(out.aiTrace.retakeHint,/钠/);
  assert.ok(!out.aiLabel.nutrition.rows.some(r=>r.name==='钠'));
  assert.match(out.text,/白砂糖/);
  assert.ok(calls.some(c=>c.name==='recognizeLabel'));
});

test('千问配料不确定时回退OCR并记录原因',async()=>{
  const {ocr,wx,calls}=ocrRuntime();
  const call=wx.cloud.callFunction;
  const label={ingredientsRaw:'水',ingredients:[],uncertainFields:['ingredientsRaw'],
    nutrition:{columns:['每100克'],rows:[{name:'能量',cells:['100千焦']}]}};
  wx.cloud.callFunction=async e=>e.name==='recognizeFoodByAI'?{result:{ok:true,label}}:call(e);
  const out=await ocr.requestLabelOcr({path:'one.jpg',size:10,source:'camera'},{useAI:true});
  assert.equal(out.ok,true);
  assert.equal(out.aiLabel,undefined);
  assert.equal(out.aiTrace.validation,'UNCERTAIN_FIELDS');
  assert.equal(out.aiTrace.fallbackReason,'UNCERTAIN_FIELDS');
  assert.equal(out.aiTrace.submit.ok,true);
  assert.ok(calls.some(c=>c.name==='recognizeLabel'));
});

test('千问配料名未在OCR原文中出现时记录缺失数量',async()=>{
  const {ocr,wx}=ocrRuntime();
  const call=wx.cloud.callFunction;
  const label={ingredientsRaw:'浓缩汁',ingredients:[{name:'浓缩汁',parent:'',explanationDraft:''}],
    uncertainFields:[],nutrition:{columns:['每100毫升','NRV%'],rows:[{name:'能量',cells:['173千焦','2%']}]}};
  wx.cloud.callFunction=async e=>{
    if(e.name==='recognizeFoodByAI')return {result:{ok:true,label}};
    if(e.name==='recognizeLabel')return {result:{ok:true,text:'配料：浓缩橙汁',lines:[]}};
    return call(e);
  };
  const out=await ocr.requestLabelOcr({path:'one.jpg',size:10,source:'camera'},{useAI:true});
  assert.equal(out.aiTrace.ingredients.total,1);
  assert.equal(out.aiTrace.ingredients.missing,1);
});

const evidenceLines=[
  locatedLine('营养成分表',0,0,100),
  locatedLine('项目',0,30,40),locatedLine('每100克',100,30,60),locatedLine('NRV%',180,30,50),
  locatedLine('能量',0,60,40),locatedLine('100千焦',100,60,60),locatedLine('1%',180,60,30),
  locatedLine('钠',0,100,30),locatedLine('0毫克',100,100,50),locatedLine('0%',180,100,30),
];

function verificationFixture() {
  const app = runtime();
  const engine = createRequire(import.meta.url)('../shared/engine/index.js');
  const target = app.load('miniprogram/utils/ocr.ts').workflowTable({nutrition:{
    columns:['每100克','NRV%'],rows:[
      {name:'能量',cells:['100千焦','1%']},
      {name:'钠',cells:['0毫克','0%']},
    ]}});
  return {target,verify:engine.verifyAiNutrition};
}

test('克、毫升、份量与缺失表头不能互相核验，等价英文单位可核验',()=>{
  const {target,verify}=verificationFixture();
  const replaceHeader=text=>evidenceLines.map(line=>line.text==='每100克'?{...line,text}:line);
  for(const header of ['每100毫升','每份(30克)','每50克','含量']){
    const result=verify(target,replaceHeader(header));
    assert.ok(result.rows.every(row=>row.needsReview),header);
  }
  const uncertain=evidenceLines.map(line=>line.text==='每100克'?{...line,confidence:50}:line);
  assert.ok(verify(target,uncertain).rows.every(row=>row.needsReview));
  assert.equal(verify(target,replaceHeader('100g')).needsReview,false);
});

test('多列次基准不同、NRV缺失和重复名称不能误通过',()=>{
  const {target,verify}=verificationFixture();
  const lines=evidenceLines.concat(locatedLine('每份(20克)',240,30,80),
    locatedLine('20千焦',245,60,60),locatedLine('0毫克',245,100,50));
  const multi={...target,columnLabels:[...target.columnLabels,'每份(30克)'],
    rows:target.rows.map((row,i)=>({...row,displayCells:[...row.displayCells,i?'0毫克':'20千焦']}))};
  assert.ok(verify(multi,lines).rows.every(row=>row.needsReview));
  multi.columnLabels[2]='每份(20克)';
  assert.equal(verify(multi,lines).needsReview,false);
  target.rows[1].nrv=null;
  target.rows[1].displayCells[1]='未识别';
  target.rows.push({...target.rows[0]});
  assert.ok(verify(target,evidenceLines).rows.every(row=>row.needsReview));
});

test('整图和局部逐行互补，强证据冲突只拦截对应行且不改原值',()=>{
  const {target,verify}=verificationFixture();
  const low=text=>evidenceLines.map(line=>line.text===text?{...line,confidence:40}:line);
  const first=low('0毫克'), second=low('100千焦');
  assert.equal(verify(target,first,second).needsReview,false);
  const conflict=evidenceLines.map(line=>line.text==='100千焦'?{...line,text:'101千焦'}:line);
  const local=runtime().load('miniprogram/utils/local-analysis.ts');
  const payload=local.analyzeTextSafe('配料：水、白砂糖').analysis;
  payload.nutrition=verify(target,conflict.map(line=>line.text==='0毫克'?{...line,confidence:40}:line));
  const mixed=local.buildResultView(payload,{foodForm:'solid'});
  assert.deepEqual(Array.from(mixed.nutritionDisplayRows,r=>r.assessment.level),['pending','low']);
  for(const passes of [[first,conflict],[conflict,first]]){
    const result=verify(target,...passes);
    assert.equal(result.rows[0].value,100);
    assert.equal(result.rows[0].needsReview,true);
    assert.equal(result.rows[1].needsReview,false);
  }
});

test('配料单字分歧须用户选择，修正后仍保留原营养表和识别记录',()=>{
  const app=runtime({setNavigationBarTitle(){}});
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const payload=local.analyzeTextSafe('配料：水、浓缩汁、白砂糖').analysis;
  payload.nutrition=verificationFixture().target;
  payload.aiIngredients=[{name:'浓缩汁',explanationDraft:'待确认的说明'}];
  payload.recognitionSteps=[{stage:'千问工作流',evidenceText:'配料：水、浓缩橙汁、白砂糖'}];
  local.setCurrentAnalysis(payload);
  app.load('miniprogram/pages/result/result.ts');
  const page=instance(app.page());
  page.onShow();
  assert.equal(page.data.view.ingredientChecks[0].alternative,'浓缩橙汁');
  assert.equal(page.data.view.aiDrafts.length,0);
  page.onConfirmIngredient({currentTarget:{dataset:{index:0,choice:'ocr'}}});
  const updated=local.getCurrentAnalysis();
  assert.equal(updated.text,'配料：水、浓缩橙汁、白砂糖');
  assert.equal(updated.nutrition,payload.nutrition);
  assert.equal(updated.recognitionSteps,payload.recognitionSteps);
  assert.equal(page.data.view.ingredientChecks.length,0);
});

test('高清核验只用文字坐标，缺列时也不额外调用表格接口',async()=>{
  const {ocr,calls}=ocrRuntime();
  await ocr.requestLabelOcr({path:'crop.jpg',size:10,source:'camera'},{purpose:'nutrition',evidenceOnly:true});
  assert.equal(calls.filter(c=>c.name==='recognizeLabel').length,1);
  assert.ok(!calls.some(c=>c.name==='recognizeNutritionTable'));
  assert.equal(calls.at(-1).name,'finishImageUpload');
});

test('千问营养表只有与独立OCR逐行一致的行解除待核对',()=>{
  const label={ingredientsRaw:'水',ingredients:[],uncertainFields:[],nutrition:{
    columns:['每100克','NRV%'],rows:[
      {name:'能量',cells:['100千焦','1%']},
      {name:'钠',cells:['0毫克','0%']},
    ]}};
  const table=runtime().load('miniprogram/utils/photo-analysis.ts').nutritionFromOcr({
    ok:true,aiLabel:label,evidence:{text:'',lines:evidenceLines},text:'',lines:[],
  });
  assert.equal(table.rows.length,2);
  assert.equal(table.rows[0].needsReview,false);
  assert.ok(table.rows[0].confidence>=80);
  assert.equal(table.rows[1].needsReview,false);
  assert.equal(table.needsReview,false);
  assert.equal(table.reviewReason,undefined);
});

test('千问与OCR数值冲突时只保留冲突行待核对，不统一提置信度',()=>{
  const label={ingredientsRaw:'水',ingredients:[],uncertainFields:[],nutrition:{
    columns:['每100克','NRV%'],rows:[
      {name:'能量',cells:['100千焦','1%']},
      {name:'钠',cells:['1毫克','0%']},
    ]}};
  const table=runtime().load('miniprogram/utils/photo-analysis.ts').nutritionFromOcr({
    ok:true,aiLabel:label,evidence:{text:'',lines:evidenceLines},text:'',lines:[],
  });
  assert.equal(table.rows[0].needsReview,false);
  assert.equal(table.rows[1].needsReview,true);
  assert.equal(table.rows[1].confidence,0);
  assert.equal(table.needsReview,true);
  assert.match(table.reviewReason,/1\/2/);
});

test('没有独立OCR证据时千问整表保持待核对',()=>{
  const label={ingredientsRaw:'水',ingredients:[],uncertainFields:[],nutrition:{
    columns:['每100克'],rows:[{name:'能量',cells:['100千焦']}]}};
  const table=runtime().load('miniprogram/utils/photo-analysis.ts').nutritionFromOcr({
    ok:true,aiLabel:label,text:'',lines:[],
  });
  assert.equal(table.rows[0].needsReview,true);
  assert.equal(table.needsReview,true);
  assert.match(table.reviewReason,/未取得独立 OCR 证据/);
});

test('千问整图证据不足时自动用局部OCR补证并解除可靠行',async()=>{
  const label={productName:'测试饮料',brand:'测试品牌',category:'饮料',netWeight:'250毫升',ingredientsRaw:'水',ingredients:[{name:'水',parent:'',explanationDraft:''}],
    uncertainFields:[],nutrition:{columns:['每100克','NRV%'],rows:[
      {name:'能量',cells:['100千焦','1%']},
      {name:'钠',cells:['0毫克','0%']},
    ]}};
  const layout=runtime().load('shared/engine/nutrition-layout.ts');
  let calls=0;
  let app;
  app=runtime({},{
    './ocr':{
      workflowTable(value){
        const {columns,rows}=value.nutrition;
        const grid=[['项目',...columns],...rows.map(row=>[row.name,...row.cells])];
        return layout.parseIndexedNutrition(grid.flatMap((row,rowTl)=>row.map((text,colTl)=>({
          text,rowTl,colTl,rowBr:rowTl+1,colBr:colTl+1,confidence:0,
        }))));
      },
      async requestLabelOcr(){
        calls++;
        return calls===1
          ? {ok:true,aiLabel:label,text:'配料：水',lines:[],evidence:{text:'',lines:[]},imageWidth:720,imageHeight:1280}
          : {ok:true,text:'',lines:evidenceLines,imageWidth:241,imageHeight:401};
      },
    },
    './nutrition-crop':{async cropNutritionImage(){return {path:'crop.jpg',size:10000,source:'album'};}},
    './cloud-analysis':{async requestCloudAnalysis(text){
      return app.load('miniprogram/utils/local-analysis.ts').analyzeTextSafe(text);
    }},
  });
  const result=await app.load('miniprogram/utils/photo-analysis.ts').analyzePhoto({path:'original.jpg',size:100,source:'album'});
  assert.equal(result.ok,true);
  assert.equal(calls,2);
  const analysis=app.load('miniprogram/utils/local-analysis.ts').getCurrentAnalysis();
  assert.equal(analysis.nutrition.rows.length,2);
  assert.equal(analysis.product.productName,'测试饮料');
  assert.equal(analysis.product.netWeight,'250毫升');
  assert.equal(analysis.nutrition.rows[0].needsReview,false);
  assert.equal(analysis.nutrition.rows[1].needsReview,false);
  assert.equal(analysis.nutrition.needsReview,false);
});

test('百炼橙汁样本保留糖的空百分比及钠和维生素C，未确认不分级',async()=>{
  const {ocr,wx,calls}=ocrRuntime();
  const call=wx.cloud.callFunction;
  const rows=[['能量','173千焦','2%'],['蛋白质','0克','0%'],['脂肪','0克','0%'],['—饱和脂肪','0克','0%'],
    ['碳水化合物','10.2克','3%'],['—糖','10.2克',''],['钠','24毫克','1%'],['维生素C','7.5毫克','8%']];
  const label={ingredientsRaw:'水,果葡糖浆,白砂糖,浓缩橙汁,食品添加剂(柠檬酸,柠檬酸钠,β-胡萝卜素),食用香精,维生素C\n橙汁含量不少于10%',
    ingredients:['水','果葡糖浆','白砂糖','浓缩橙汁','柠檬酸','柠檬酸钠','β-胡萝卜素','食用香精','维生素C']
      .map((name,i)=>({name,parent:i>=4&&i<=6?'食品添加剂':'',explanationDraft:''})),uncertainFields:[],nutrition:{
    columns:['每100毫升','营养素参考值%'],rows:rows.map(([name,...cells])=>({name,cells}))}};
  wx.cloud.callFunction=async e=>e.name==='recognizeFoodByAI'?{result:{ok:true,label}}:call(e);
  const out=await ocr.requestLabelOcr({path:'one.jpg',size:10,source:'camera'},{useAI:true});
  assert.ok(out.aiLabel);
  assert.equal(out.aiTrace.validation,'OK');
  assert.equal(calls.filter(c=>c.name==='recognizeLabel').length,1);
  const table=ocr.workflowTable(out.aiLabel);
  assert.equal(table.rows.length,8);
  assert.deepEqual(Array.from(table.rows.slice(5),r=>[r.value,r.nrv]),[[10.2,null],[24,1],[7.5,8]]);
  assert.equal(calls.at(-1).name,'finishImageUpload');
  const local=runtime().load('miniprogram/utils/local-analysis.ts');
  const payload=local.analyzeTextSafe('配料：白砂糖、未收录样品甲').analysis;
  payload.nutrition=table;
  payload.aiIngredients=['白砂糖','未收录样品甲','虚构配料'].map(name=>({name,explanationDraft:'常见用途说明'}));
  const view=local.buildResultView(payload);
  assert.deepEqual(Array.from(view.aiDrafts,d=>d.name),['未收录样品甲']);
  assert.ok(view.nutrition.rows.every(r=>!['low','high'].includes(r.assessment?.level)));
  const app=runtime({setNavigationBarTitle(){}});
  const store=app.load('miniprogram/utils/local-analysis.ts');
  const engine=createRequire(import.meta.url)('../shared/engine/index.js');
  payload.nutrition=engine.verifyAiNutrition(table,[]);
  store.setCurrentAnalysis(payload);
  app.load('miniprogram/pages/result/result.ts');
  const page=instance(app.page());
  page.onShow();
  assert.equal(page.data.view.foodContext.form,'liquid');
  const shown=page.data.view;
  assert.equal(shown.hasNutritionPreview,true);
  assert.deepEqual(Array.from(shown.highlights.facts,f=>f.name+f.value),['糖10.2克','钠24毫克','脂肪0克']);
  assert.deepEqual(Array.from(shown.nutritionDisplayRows,r=>r.label),['低','低','低','低','低','中','低','中']);
  assert.match(shown.nutritionDisplayRows[5].explanation,/11.25克/);
  assert.equal(shown.nutritionDisplayRows[2].assessment.label,'低');
  assert.equal(shown.nutritionDisplayRows[6].assessment.label,'低');
  assert.ok(shown.nutritionDisplayRows.every(r=>r.assessment.label));
  assert.ok(shown.nutrition.rows.every(r=>r.needsReview && r.assessment.level==='pending'));
  page.onStandardChange({detail:{value:1}});
  assert.ok(page.data.view.nutritionDisplayRows.every(r=>r.assessment.level==='pending'));
});

test('商品速览按真实配料组合解读，知识库与 AI 说明分开展示',()=>{
  const local=runtime().load('miniprogram/utils/local-analysis.ts');
  const payload=local.analyzeTextSafe('配料：水、果葡糖浆、白砂糖、食品添加剂(柠檬酸、柠檬酸钠)').analysis;
  payload.product={productName:'橙汁饮料',brand:'测试',category:'饮料',netWeight:'未知'};
  payload.aiIngredients=[{name:'水',explanationDraft:'用于溶解饮料中的糖。'},
    {name:'白砂糖',explanationDraft:'用于增加面包甜味。'},
    {name:'柠檬酸',explanationDraft:'本品用于治疗疾病。'}];
  const {highlights,items}=local.buildResultView(payload);
  assert.equal(highlights.title,'橙汁饮料');
  assert.equal(highlights.summary,'水排在配料表首位，果葡糖浆和白砂糖都可提供甜味。');
  assert.equal(highlights.meta,'测试');
  assert.equal(highlights.notes[0].names,'果葡糖浆、白砂糖');
  assert.match(highlights.notes[1].use,/稳定酸度/);
  assert.equal(items.filter(i=>i.productUse).length,1);
  assert.ok(items.find(i=>i.name==='水').summary);
  assert.equal(highlights.facts.length,0);
});

test('过敏提醒覆盖八类和复合配料，标注已收录与 AI 说明，包装提示分开展示',()=>{
  const local=runtime().load('miniprogram/utils/local-analysis.ts');
  const payload=local.analyzeTextSafe('配料：小麦粉、鸡蛋、花生、巧克力（全脂乳粉、大豆磷脂）、虾粉、鳕鱼、核桃仁、花生。可能含有腰果').analysis;
  payload.aiIngredients=[{name:'鳕鱼',explanationDraft:'常见鱼类。'}];
  const view=local.buildResultView(payload);
  assert.equal(new Set(view.allergens.hits.map(h=>h.groups)).size,8);
  assert.equal(view.allergens.hits.filter(h=>h.name==='花生').length,1);
  assert.equal(view.items.find(i=>i.name==='小麦粉').allergen,'含麸质谷物');
  assert.equal(view.allergens.hits.some(h=>h.name==='腰果'),false);
  assert.match(view.allergens.statement,/可能含有腰果/);
  assert.equal([...view.aiDrafts,...view.items].find(i=>i.name==='鳕鱼').allergen,'鱼类');
});

test('乳酸和蛋白质不会误标，包装交叉接触声明单独保留',()=>{
  const app=runtime();
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const {groupsFor}=app.load('miniprogram/utils/allergens.ts');
  for(const name of ['乳酸钠','乳化剂','蛋白质','椰奶','可可脂','鱼腥草','豌豆蛋白粉','麦芽糊精','花生四烯酸'])assert.equal(groupsFor(name),'',name);
  assert.equal(groupsFor('大豆蛋白粉'),'大豆');
  assert.equal(groupsFor('乳清蛋白粉'),'乳类');
  const payload=local.analyzeTextSafe('配料：水、白砂糖').analysis;
  payload.allergenStatement='本生产线也加工含花生的食品';
  const view=local.buildResultView(payload);
  assert.equal(view.allergens.hits.length,0);
  assert.equal(view.allergens.statement,payload.allergenStatement);
});

test('手动输入无商品名时不猜品牌，不把碳水当作糖',()=>{
  const local=runtime().load('miniprogram/utils/local-analysis.ts');
  const payload=local.analyzeTextSafe('配料：水、食用盐').analysis;
  payload.nutrition={found:true,basis:'每100克',rawText:'',rows:[
    {name:'碳水化合物',value:20,unit:'克',displayValue:'20克',displayNrv:'-',nrv:null}]};
  const {highlights}=local.buildResultView(payload);
  assert.equal(highlights.title,'');
  assert.equal(highlights.meta,'');
  assert.equal(highlights.facts.length,0);
  assert.match(highlights.notes[0].use,/钠/);
});

test('饮料粘连首行通过工作流校验，结果页分别显示能量和蛋白质分级',async()=>{
  const {ocr,wx}=ocrRuntime();
  const label=normalLabel();
  label.nutrition.columns[0]='后须冷藏并尽快饮用。 每100毫升';
  label.nutrition.rows.splice(0,2,{name:'蛋白质',cells:['173千焦 0克','2% 0%']});
  const original=wx.cloud.callFunction;
  wx.cloud.callFunction=async e=>e.name==='recognizeFoodByAI'?{result:e.data.action==='submit'?{ok:true,pending:true}:{ok:true,label}}:original(e);
  const out=await ocr.requestLabelOcr({path:'one.jpg',size:10,source:'camera'},{useAI:true});
  assert.equal(out.aiTrace.validation,'OK');
  const app=runtime();
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const payload=local.analyzeTextSafe('配料：水、白砂糖').analysis;
  payload.nutrition=ocr.workflowTable(out.aiLabel,true);
  const view=local.buildResultView(payload);
  assert.equal(view.nutritionColumns[0].label,'每100毫升');
  assert.deepEqual(Array.from(view.nutritionDisplayRows.slice(0,2),r=>r.name),['能量','蛋白质']);
  for(const row of view.nutritionDisplayRows.slice(0,2)) assert.match(row.label,/^(高|中|低)$/);
  const routing=app.load('miniprogram/utils/nutrition-routing.ts');
  assert.equal(routing.hasCoreGaps(payload.nutrition),false);
  assert.equal(routing.hasCoreGaps({...payload.nutrition,rows:payload.nutrition.rows.filter(r=>r.name!=='脂肪')}),true);
});

test('手动修改只填含量，百分比可留空，包装标零也能保存',()=>{
  const app=runtime();
  const {editReading,checkReadings}=app.load('miniprogram/utils/nutrition-edit.ts');
  const table=app.load('miniprogram/utils/ocr.ts').workflowTable(normalLabel(),true);
  for(const percent of ['','0','3']){
    const row=checkReadings(editReading(table,3,'10.2',percent)).rows[3];
    assert.equal(row.displayValue,'10.2克');
    assert.equal(row.nrv,percent===''?null:Number(percent));
    assert.equal(row.needsReview,false);
  }
});

test('具体果汁、果干与油种离线匹配，宽泛配料不强行指定来源',()=>{
  const local=runtime().load('miniprogram/utils/local-analysis.ts');
  const payload=local.analyzeTextSafe('配料：浓缩橙汁、苹果汁浓缩液、香蕉干、黄豆油、花生油、浓缩汁、卵磷脂').analysis;
  const names=Array.from(payload.match.matches,m=>m.entry?.standardName);
  assert.deepEqual(names,['浓缩橙汁','浓缩苹果汁','香蕉干','大豆油','花生油',undefined,undefined]);
});
test('别名继承过敏提示，酶、糖醇与香精不按相似字误报',()=>{
  const {groupsFor}=runtime().load('miniprogram/utils/allergens.ts');
  for(const [n,g] of Object.entries({'澄粉':'含麸质谷物','面包粉':'含麸质谷物','黄豆油':'大豆','花生油':'花生','WPI':'乳类','起司':'乳类','酪朊酸钠':'乳类','鱿鱼':'软体动物','鲍鱼果':'坚果','白芝麻仁':'芝麻','Pecans':'坚果','Egg':'蛋类','Soy lecithin':'大豆'}))assert.equal(groupsFor(n),g,n);
  for(const n of ['乳糖酶','乳糖醇','卵磷脂','花生四烯酸','蛋白酶','无麸质','虾青素','芝麻味香精'])assert.equal(groupsFor(n),'',n);
});
test('本地纠错保留原文，候选过敏提示标为不确定，确认后不再弹出',()=>{
  const local=runtime().load('miniprogram/utils/local-analysis.ts');
  const payload=local.analyzeTextSafe('配料：白砂塘、柠檬酸纳、花生汕、浓缩橙计').analysis;
  const view=local.buildResultView(payload);
  assert.deepEqual(Array.from(view.ingredientChecks,c=>c.alternative),['白砂糖','柠檬酸钠','花生油','浓缩橙汁']);
  assert.equal(view.allergens.hits.length,1);
  assert.equal(view.allergens.hits[0].uncertain,true);
  assert.match(payload.text,/花生汕/);
  payload.confirmedIngredients=['花生汕'];
  assert.equal(local.buildResultView(payload).ingredientChecks.length,3);
});
test('独立识别单字差异只提示唯一候选，已知别名不重复纠错',()=>{
  const local=runtime().load('miniprogram/utils/local-analysis.ts');
  const payload=local.analyzeTextSafe('配料：浓缩苹杲汁、花生仁').analysis;
  payload.recognitionSteps=[{stage:'千问工作流',evidenceText:'配料：浓缩苹果汁、花生'}];
  assert.deepEqual(Array.from(local.buildResultView(payload).ingredientChecks,c=>c.alternative),['浓缩苹果汁']);
});

test('别名与标准名的过敏提示一致，生产线提示不混入实际配料',()=>{
  const app=runtime();
  const {groupsFor}=app.load('miniprogram/utils/allergens.ts');
  for(const item of app.load('miniprogram/data/library.js').ingredients){
    for(const alias of item.aliases) assert.equal(groupsFor(alias),groupsFor(item.standardName),alias);
  }
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const view=local.buildResultView(local.analyzeTextSafe('配料：澄 粉、白芝麻。可能含花生、核桃').analysis);
  assert.deepEqual(Array.from(view.allergens.hits,h=>h.groups),['含麸质谷物','芝麻']);
  assert.match(view.allergens.statement,/可能含花生、核桃/);
});

test('普通乳粉不推断为全脂，葡萄与西柚英文名不串项',()=>{
  const local=runtime().load('miniprogram/utils/local-analysis.ts');
  const p=local.analyzeTextSafe('配料：奶粉、全脂牛奶粉、grape powder、grapefruit powder、抹茶粉、濃縮橙汁').analysis;
  assert.deepEqual(Array.from(p.match.matches,m=>m.entry?.standardName),['乳粉','全脂乳粉','葡萄粉','西柚粉','抹茶','浓缩橙汁']);
});
test('水产来源与调味名称分别识别，植物粉与乳粉不串项',()=>{
  const {groupsFor}=runtime().load('miniprogram/utils/allergens.ts');
  for(const [name,group] of Object.entries({'蒸鱼豉油':'','蟹味菇':'','salmon':'鱼类','lobster':'甲壳类','蚝油':'软体动物','干贝':'软体动物','豆奶粉':'大豆','奶粉':'乳类','sodium caseinate':'乳类','荞麦粉':'','燕麥片':'含麸质谷物'}))assert.equal(groupsFor(name),group,name);
});

test('模型解释优先，本地补用途，评分与分级不受解释文字影响',async()=>{
  const app=runtime();
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const p=local.analyzeTextSafe('配料：水、白砂糖、未收录样品甲').analysis;
  p.nutrition=scoreTable();
  const before=local.buildResultView(p);
  p.aiIngredients=[{name:'水',explanationDraft:'这款饮料的液体基底。'},
    {name:'白砂糖',explanationDraft:'具有治疗作用。'},
    {name:'未收录样品甲',explanationDraft:'一种测试配料。'}];
  assert.equal(local.missingExplanations(p).length,0);
  const view=local.buildResultView(p);
  assert.equal(view.items[0].summary,'这款饮料的液体基底');
  assert.equal(view.items[0].uses,before.items[0].uses);
  assert.equal(view.items[1].summary,before.items[1].summary);
  assert.deepEqual(view.score,before.score);
  assert.deepEqual(view.nutritionDisplayRows,before.nutritionDisplayRows);
  local.setCurrentAnalysis(p);
  app.load('miniprogram/pages/detail/detail.ts');
  const page=instance(app.page());
  page.onLoad({nodeId:view.items[0].nodeId});
  await page.refresh();
  assert.equal(page.data.aiNote,p.aiIngredients[0].explanationDraft);
  assert.ok(page.data.view.sources.length);
});
test('只查缺失名称，保留原任务、模型解读和本地命中，云库错误不阻断',async()=>{
  const calls=[];
  let fail=false;
  const app=runtime({}, {'../config/env':{IS_LOCAL_MODE:false},'./cloud-analysis':{
    async requestCloudAnalysis(text,id,timeout){
      calls.push([text,timeout]);
      if(fail)throw Error('offline');
      const copy=local.analyzeTextSafe(text).analysis;
      const m=copy.match.matches[0];
      m.status='matched';m.method='standard-name';
      m.entry={...p.match.matches[0].entry,standardName:m.name,plainExplanation:'云端补充说明。'};
      return {ok:true,analysis:copy};
    }
  }});
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const {supplementIngredients}=app.load('miniprogram/utils/hybrid-analysis.ts');
  const p=local.analyzeTextSafe('配料：水、未收录样品甲、未收录样品乙').analysis;
  p.aiIngredients=[{name:'未收录样品甲',explanationDraft:'已有模型说明。'}];
  const out=await supplementIngredients(p);
  assert.deepEqual(calls,[['未收录样品乙',2500]]);
  assert.equal(out.taskId,p.taskId);
  assert.equal(out.match.matches[0],p.match.matches[0]);
  assert.equal(out.match.matches[2].entry.plainExplanation,'云端补充说明。');
  assert.equal(out.match.summary.matchedCount,2);
  assert.equal(local.buildResultView(out).aiDrafts[0].name,'未收录样品甲');
  assert.equal(await supplementIngredients(out),out);
  assert.equal(calls.length,1);
  fail=true;
  assert.equal(await supplementIngredients(p),p);
  assert.equal(calls.length,2);
});

test('拍照主流程遇到数据库故障仍保留模型解释、营养表和本地解析',async()=>{
  const calls=[];
  const label=normalLabel();
  label.ingredients[0].explanationDraft='饮料的液体基底。';
  const app=runtime({},{
    '../config/env':{IS_LOCAL_MODE:false},
    './ocr':{async requestLabelOcr(image,options){
      assert.equal(options.useAI,true);
      return {ok:true,aiLabel:label,modelChecked:true,text:'配料：水、白砂糖、未收录样品乙',lines:[]};
    },workflowTable:()=>scoreTable()},
    './cloud-analysis':{async requestCloudAnalysis(text){calls.push(text);throw Error('offline');}}
  });
  const photo=app.load('miniprogram/utils/photo-analysis.ts');
  const result=await photo.analyzePhoto({path:'test.jpg',size:100,source:'camera'});
  assert.equal(result.ok,true);
  assert.deepEqual(calls,['未收录样品乙']);
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const payload=local.getCurrentAnalysis();
  assert.match(payload.taskId,/^local-/);
  const view=local.buildResultView(payload);
  assert.equal(view.items[0].summary,'饮料的液体基底');
  assert.equal(view.items[1].name,'白砂糖');
  assert.ok(view.nutrition.rows.length);
});

function cakeLabel(){
  const label=normalLabel();
  label.nutrition={columns:['每10','克(g) 2196千焦(kJ)','NRV%'],rows:[
    ['蛋白质','','6.7克 (g)',''],['脂肪','','26.4克(g)',''],['—饱和脂肪','','8.4克','42%'],
    ['碳水化合物','','65.0克 (g)','22%'],['—糖','','33.9克(g',''],['钠','257毫克（mg）','','13%']
  ].map(([name,...cells])=>({name,cells}))};
  return label;
}
test('蛋糕侧拍碎列表头恢复七行，缺失的百分比留空，分级和评分可用',()=>{
  const app=runtime();
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const p=local.analyzeTextSafe('配料：小麦粉、白砂糖、鲜鸡蛋、奶粉').analysis;
  p.nutrition=app.load('miniprogram/utils/ocr.ts').workflowTable(cakeLabel(),true);
  const view=local.buildResultView(p);
  assert.equal(view.nutrition.basis,'每100克');
  assert.equal(view.nutritionColumns.length,2);
  assert.deepEqual(Array.from(view.nutrition.rows,r=>[r.name,r.value,r.nrv]),[
    ['能量',2196,null],['蛋白质',6.7,null],['脂肪',26.4,null],['饱和脂肪',8.4,42],
    ['碳水化合物',65,22],['糖',33.9,null],['钠',257,13]
  ]);
  for(const row of view.nutritionDisplayRows)assert.match(row.label,/^(高|中|低)$/,row.name);
  assert.equal(view.score.value,'42');
});
test('真实每10克、双含量列和冲突单位不强制修正',()=>{
  const app=runtime();
  const {workflowTable}=app.load('miniprogram/utils/ocr.ts');
  const label=normalLabel();
  label.nutrition.columns[0]='每10克(g)';
  label.nutrition.rows[1].cells[0]='1毫克(g)';
  assert.equal(workflowTable(label,true).basis,'每10克');
  assert.equal(workflowTable(label,true).rows[1].value,null);
  const other=cakeLabel();
  other.nutrition.rows[1].cells[0]='2.64克';
  assert.notEqual(workflowTable(other,true).basis,'每100克');
});

test('蛋糕模拟工作流从上传到结果页保留侧拍修复后的读数',async()=>{
  const {wx}=ocrRuntime();
  const call=wx.cloud.callFunction;
  wx.cloud.callFunction=async e=>e.name==='recognizeFoodByAI'
    ?{result:e.data.action==='submit'?{ok:true,pending:true}:{ok:true,label:cakeLabel()}}:call(e);
  const app=runtime(wx,{'./image-source':{prepareImageForOcr:async image=>image}});
  const result=await app.load('miniprogram/utils/photo-analysis.ts').analyzePhoto({path:'cake.jpg',size:100,source:'camera'});
  assert.equal(result.ok,true);
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const view=local.buildResultView(local.getCurrentAnalysis());
  assert.equal(view.nutrition.basis,'每100克');
  assert.equal(view.score.value,'42');
  assert.equal(view.nutritionDisplayRows.length,7);
  for(const row of view.nutritionDisplayRows)assert.match(row.label,/^(高|中|低)$/,row.name);
});

test('蛋糕包装声明与配料在顿号处换行，补回乳类和分行的碳酸氢钠',async()=>{
  const {wx}=ocrRuntime();
  const call=wx.cloud.callFunction;
  const label=normalLabel();
  label.ingredientsRaw='小麦粉、白砂糖、鲜鸡蛋、食用植物油、';
  label.ingredients=['小麦粉','白砂糖','鲜鸡蛋','食用植物油'].map(name=>({name,parent:'',explanationDraft:''}));
  label.allergensRaw='致敏物质提示:本品含有麸质的谷物及其制品、';
  const text='配料：'+label.ingredientsRaw+'\n海藻糖、奶粉、食用盐、食品添加剂（碳酸氢\n钠）、食用香精。\n'+label.allergensRaw+'\n蛋类及其制品、乳及乳制品。\n产品标准号：GB';
  wx.cloud.callFunction=async e=>{
    if(e.name==='recognizeFoodByAI')return {result:e.data.action==='submit'?{ok:true,pending:true}:{ok:true,label}};
    if(e.name==='recognizeLabel')return {result:{ok:true,text,lines:[]}};
    return call(e);
  };
  const app=runtime(wx,{'./image-source':{prepareImageForOcr:async image=>image},'./cloud-analysis':{async requestCloudAnalysis(){return {ok:false};}}});
  const local=app.load('miniprogram/utils/local-analysis.ts');
  const result=await app.load('miniprogram/utils/photo-analysis.ts').analyzePhoto({path:'cake.jpg',size:100,source:'camera'});
  assert.equal(result.ok,true);
  const p=local.getCurrentAnalysis();
  assert.match(p.text,/碳酸氢钠/);
  const v=local.buildResultView(p);
  assert.ok(v.allergens.hits.some(h=>h.name==='奶粉' && h.groups==='乳类'));
  assert.match(v.allergens.statement,/蛋类及其制品、乳及乳制品/);
  assert.doesNotMatch(v.allergens.statement,/产品标准/);
});

test('蛋糕首行无截断标点，补回中间和末尾配料并保留两路过敏声明',async()=>{
  const app=runtime();
  const {readIngredients}=app.load('miniprogram/utils/ingredient-recognition.ts');
  const raw='配料：小麦粉、白砂糖、鲜鸡蛋、食用植物油、海藻糖、奶\n粉、食用盐、食品添加剂（碳酸氢\n钠）、食用香精。\n致敏物质提示：含乳及乳制品。';
  const result=await readIngredients({}, {text:'配料：小麦粉、鲜鸡蛋、食用植物油',lines:[],
    aiLabel:{ingredients:[],allergensRaw:'可能含花生'},evidence:{text:raw,lines:[]}});
  assert.match(result.text,/白砂糖.*奶粉.*碳酸氢钠.*食用香精/);
  assert.match(result.statement,/可能含花生.*乳制品/);
  assert.doesNotMatch(result.text,/乳制品|花生/);
  assert.equal(result.stable,false);
});

test('不将矛盾配方、营销文字或生产线声明拼入模型配料',async()=>{
  const {readIngredients}=runtime().load('miniprogram/utils/ingredient-recognition.ts');
  for(const raw of ['配料：水、奶粉、食盐。\n营养成分表','水、白砂糖、奶粉。\n净含量','配料：水、白砂糖\n同一生产线可能含花生。']){
    const r=await readIngredients({}, {text:'配料：水、白砂糖',aiLabel:{ingredients:[]},evidence:{text:raw,lines:[]}});
    assert.equal(r.text,'配料：水、白砂糖');
    if(raw.includes('生产线')) assert.match(r.statement,/可能含花生/);
  }
});

test('配料裁剪只复识一次，局部与整图吻合才采纳无结束标记的扩展',async()=>{
  let retries=0;
  const raw='配料：水、白砂糖、奶粉';
  const app=runtime({},{
    './nutrition-crop':{async renderCrop(image,ocr,r){assert.equal(r.x,0);assert.ok(r.height<400);return {path:'crop.jpg'};}},
    './ocr':{async requestLabelOcr(image,options){retries++;assert.equal(image.path,'crop.jpg');assert.equal(options.evidenceOnly,true);return {ok:true,text:raw};}}
  });
  const {readIngredients}=app.load('miniprogram/utils/ingredient-recognition.ts');
  const lines=[{text:raw,polygon:[{X:5,Y:50},{X:350,Y:50},{X:350,Y:80},{X:5,Y:80}]}];
  const r=await readIngredients({}, {text:'配料：水、白砂糖',aiLabel:{ingredients:[]},imageWidth:500,imageHeight:700,evidence:{text:raw,lines}});
  assert.equal(retries,1);
  assert.equal(r.text,raw);
});

test('没有解释的名称只保留在配料原文，不展示空卡片或摘要',()=>{
  const local=runtime().load('miniprogram/utils/local-analysis.ts');
  const v=local.buildResultView(local.analyzeTextSafe('配料：陌生样本甲、奶粉、白砂糖').analysis);
  assert.match(v.ingredientOriginal,/陌生样本甲/);
  assert.doesNotMatch(v.highlights.summary,/陌生样本甲/);
  assert.ok(v.items.length>=2 && v.items.every(i=>i.summary.trim() && i.name!=='陌生样本甲'));
  assert.ok(v.aiDrafts.every(i=>i.brief.trim()));
});
