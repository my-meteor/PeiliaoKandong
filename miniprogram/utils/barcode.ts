import { analyzeTextSafe } from './local-analysis';
import type { AnalysisPayload } from './local-analysis';
import { IS_LOCAL_MODE } from '../config/env';
import { nutrientTable } from './nutrient-filter';
import { checkReadings } from './nutrition-edit';
import type { NutritionTable } from '../shared/engine/index';

export function gtin(raw:string):string {
  const digits=String(raw||'').trim();
  if(!/^(?:\d{8}|\d{12,14})$/.test(digits) || /^0+$/.test(digits))return '';
  const sum=digits.split('').reverse().reduce((n,d,i)=>n+Number(d)*(i%2?3:1),0);
  return sum%10?'':digits.padStart(14,'0');
}
export function barcodeRoute(path:string,code:string){
  return gtin(code)?path+'?barcode='+code.trim():path;
}
export interface BarcodeInfo {code:string;source:'photo'|'device'|'catalog';date:string;version:number}
interface ProductRecord {
  code:string;version:number;date:string;product:NonNullable<AnalysisPayload['product']>;
  text:string;allergenStatement:string;nutrition:NutritionTable;
}
const storageKey=(code:string)=>'food.product.v1.'+gtin(code);

// 只保存核对后的标签，不保存图片、识别日志、云文件地址、模型草稿或历史评分。
export function productRecord(payload:AnalysisPayload,name:string):ProductRecord {
  const code=payload.barcode?.code||'';
  if(!gtin(code) || !name.trim() || name.length>80)throw new Error('缺少有效条码或商品名称');
  if(!payload.text.trim() || !payload.nutrition?.found || !payload.nutrition.basis || payload.retakeHint)
    throw new Error('配料或营养表不完整，暂不能保存');
  const t=checkReadings(nutrientTable(payload.nutrition));
  if(!t.rows.length || t.rows.some(r=>r.value==null || !r.unit || r.checkReason || r.qualifier ||
    (!r.userConfirmed && (r.needsReview || (r.confidence!=null && r.confidence<80)))) ||
    (t.needsReview && !t.rows.every(r=>r.userConfirmed)))throw new Error('营养表仍有待核对项');
  const rows=t.rows.map(({name,value,unit,nrv,displayValue,displayNrv,displayCells})=>
    ({name,value,unit,nrv,displayValue,displayNrv,displayCells}));
  const {brand,category,netWeight,claim}=payload.product||{};
  return {code,version:1,date:new Date().toISOString().slice(0,10),
    product:{productName:name.trim(),brand,category,netWeight,claim},text:payload.text,
    allergenStatement:payload.allergenStatement||'',
    nutrition:{found:true,basis:t.basis,rawText:'',columnLabels:t.columnLabels,rows}};
}

function restore(record:ProductRecord,code:string,source:'device'|'catalog'){
  if(!record || !gtin(code) || gtin(record.code)!==gtin(code) || !record.product?.productName ||
    !Number.isSafeInteger(record.version) || record.version<1 || !/^\d{4}-\d{2}-\d{2}$/.test(record.date) ||
    !record.text || !record.nutrition?.found || !record.nutrition.basis || !record.nutrition.rows?.length) return;
  const result=analyzeTextSafe(record.text);
  if(!result.ok)return;
  const nutrition=checkReadings(nutrientTable(record.nutrition));
  if(!nutrition.rows.length || nutrition.rows.some(r=>!Number.isFinite(r.value)||!r.unit||r.checkReason))return;
  const barcode:BarcodeInfo={code,source,date:record.date,version:record.version};
  return {...result.analysis,barcode,product:record.product,nutrition,allergenStatement:record.allergenStatement};
}
export function saveProduct(record:ProductRecord){
  if(!gtin(record.code))throw new Error('条码无效');
  const key=storageKey(record.code);
  const previous=wx.getStorageSync(key);
  const next={...record,version:(Number(previous?.version)||0)+1};
  wx.setStorageSync(key,JSON.parse(JSON.stringify(next)));
  return next;
}
export function removeProduct(code:string){
  if(gtin(code))wx.removeStorageSync(storageKey(code));
}
export async function submitProduct(code:string){
  const record=wx.getStorageSync(storageKey(code));
  if(!record || !gtin(code) || IS_LOCAL_MODE || !wx.cloud)return false;
  const reply=await wx.cloud.callFunction({name:'productCatalog',data:{action:'submit',code:gtin(code),record}});
  return (reply.result as {ok:boolean})?.ok===true;
}
export async function lookupProduct(code:string):Promise<{analysis?:AnalysisPayload;offline?:boolean}>{
  if(!gtin(code))return {};
  try{
    const local=restore(wx.getStorageSync(storageKey(code)),code,'device');
    if(local)return {analysis:local};
  }catch{ /* 损坏的本机条目不影响共享查询 */ }
  if(IS_LOCAL_MODE || !wx.cloud)return {offline:true};
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    const reply=await Promise.race([
      wx.cloud.callFunction({name:'productCatalog',data:{code:gtin(code)}}),
      new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('timeout')),4000);})
    ]);
    const data=reply.result as {ok:boolean;record?:ProductRecord};
    if(!data?.ok)return {offline:true};
    return data.record?{analysis:restore(data.record,code,'catalog')}:{};
  }catch{return {offline:true};}
  finally{if(timer!==undefined)clearTimeout(timer);}
}
