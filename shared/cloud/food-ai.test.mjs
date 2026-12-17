import { test } from 'node:test';
import assert from 'node:assert/strict';
import ai from '../../cloudfunctions/recognizeFoodByAI/food.js';

function fixture() {
  const event = {uploadId:'one',fileID:'cloud://test/one.jpg'};
  const doc = {openid:'a',status:'pending',expiresAt:new Date(Date.now()+60000),
    fileID:event.fileID,cloudPath:'one.jpg'};
  const label = {productName:'',brand:'',netWeight:'',category:'',allergensRaw:'',
    ingredientsRaw:'植物油',ingredients:[{name:'植物油',parent:'',explanationDraft:''}],
    nutrition:{columns:['每100克','NRV%'],rows:[{name:'糖',cells:['17.8克','']},{name:'钠',cells:['0毫克','0%']}]},
    uncertainFields:[]};
  const calls=[];
  const options = {event,openid:'a',
    env:{DASHSCOPE_API_KEY:'test-only',QWEN_BASE_URL:'https://ws-test.cn-beijing.maas.aliyuncs.com/compatible-mode/v1'},
    db:{collection:()=>({doc:()=>({get:async()=>({data:doc})})})},
    cloud:{downloadFile:async()=>({fileContent:Buffer.from([255,216,255,0])})},
    request:async(url,init)=>{
      calls.push(JSON.parse(init.body));
      return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify(label)}}]})};
    }};
  return {options,calls,label,doc};
}

test('千问关闭思考并保留空白百分比和零值',async()=>{
  const {options,calls,label}=fixture();
  const result=await ai.recognizeFood(options);
  assert.deepEqual(result.label,label);
  assert.equal(result.needsReview,true);
  assert.equal(calls[0].enable_thinking,false);
  assert.equal(calls[0].response_format.json_schema.strict,true);
  assert.equal(calls[0].model,'qwen3.7-flash');
});

test('食品形态及其可见依据随原请求返回，不增加识别次数',async()=>{
  const {options,calls,label}=fixture();
  Object.assign(label,{category:'饼干',foodForm:'solid',formEvidence:'饼干'});
  const result=await ai.recognizeFood(options);
  assert.equal(calls.length,1);
  assert.ok(calls[0].response_format.json_schema.schema.required.includes('foodForm'));
  assert.equal(result.label.formEvidence,'饼干');
  assert.equal(result.label.foodForm,'solid');
});

test('拒绝他人图片、未登记图片和非百炼地址',async()=>{
  const {options,calls,doc}=fixture();
  assert.equal((await ai.recognizeFood({...options,openid:'b'})).code,'NOT_FOUND');
  options.env.QWEN_BASE_URL='https://example.org';
  assert.equal((await ai.recognizeFood(options)).code,'AI_NOT_CONFIGURED');
  doc.fileID='';
  assert.equal((await ai.recognizeFood(options)).code,'INVALID_INPUT');
  assert.equal(calls.length,0);
});

test('拦截错列、额外配料及截断响应',async()=>{
  const {options,label}=fixture();
  label.nutrition.rows[0].cells.pop();
  assert.equal((await ai.recognizeFood(options)).code,'AI_INVALID');
  label.nutrition.rows[0].cells.push('');
  label.ingredients[0].name='白砂糖';
  assert.equal((await ai.recognizeFood(options)).code,'AI_INVALID');
  options.request=async()=>({ok:true,json:async()=>({choices:[{finish_reason:'length'}]})});
  assert.equal((await ai.recognizeFood(options)).code,'AI_INCOMPLETE');
});

test('内置 HTTPS 发出 POST 并解析分块中文响应',async t=>{
  const {options,label}=fixture();
  delete options.request;
  const {EventEmitter}=await import('node:events');
  const https=(await import('node:https')).default;
  let sent;
  t.mock.method(https,'request',(url,config,callback)=>{
    const req=new EventEmitter();
    req.end=body=>{
      sent={url,config,body};
      const res=new EventEmitter();
      res.statusCode=200;
      res.setEncoding=()=>{};
      callback(res);
      const data=JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(label)}}]});
      res.emit('data',data.slice(0,60));
      res.emit('data',data.slice(60));
      res.emit('end');
    };
    return req;
  });
  const result=await ai.recognizeFood(options);
  assert.deepEqual(result.label,label);
  assert.equal(sent.config.method,'POST');
  assert.equal(sent.url,options.env.QWEN_BASE_URL+'/chat/completions');
  assert.equal(JSON.parse(sent.body).model,'qwen3.7-flash');
});

test('工作流按已登记图片提交，查询只使用云端任务号，完成后校验 JSON',async()=>{
  const {options,doc,label}=fixture();
  options.event.action='submit';
  assert.equal((await ai.recognizeFood(options)).code,'AI_APP_REQUIRED');
  options.env.QWEN_APP_ID='workflow123';
  options.cloud.getTempFileURL=async()=>({fileList:[{tempFileURL:'https://example.org/img'}]});
  options.db.command={exists:()=>false,in:values=>values};
  let claims=0;
  options.db.collection=()=>({
    where:filter=>({update:async({data})=>{
      doc.status='processing';
      if (!filter.status.includes(doc.status) || !!doc.aiStarted!==filter.aiStarted) {
        return {stats:{updated:0}};
      }
      Object.assign(doc,data);
      claims++;
      return {stats:{updated:1}};
    }}),
    doc:()=>({get:async()=>({data:doc}),update:async({data})=>Object.assign(doc,data)})
  });
  const replies=[{id:'resp_1'},{status:'in_progress'},{status:'completed',
    output:[{content:[{type:'output_text',text:JSON.stringify(label)}]}]}];
  const calls=[];
  options.request=async(url,config)=>{
    calls.push({url,config});
    return {ok:true,json:async()=>replies.shift()};
  };
  assert.equal((await ai.recognizeFood(options)).pending,true);
  assert.equal((await ai.recognizeFood(options)).pending,true);
  assert.equal(claims,1);
  assert.equal(calls.length,1);
  assert.equal(JSON.parse(calls[0].config.body).background,true);
  const body=JSON.parse(calls[0].config.body);
  assert.equal(body.input[0].role,'user');
  assert.deepEqual(body.input[0].content[1],{type:'input_image',image_url:'https://example.org/img'});
  assert.equal(body.input[0].content[0].type,'input_text');
  assert.match(body.input[0].content[0].text,/explanationDraft/);
  options.event.action='poll';
  options.event.task='other';
  assert.equal((await ai.recognizeFood(options)).pending,true);
  assert.match(calls[1].url,/responses\/resp_1$/);
  assert.deepEqual((await ai.recognizeFood(options)).label,label);
});
