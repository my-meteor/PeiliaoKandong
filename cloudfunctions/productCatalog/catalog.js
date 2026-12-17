'use strict';
const crypto=require('crypto');
const collection='foodProducts';
function validCode(code){
  return typeof code==='string' && /^\d{14}$/.test(code) && !/^0+$/.test(code) &&
    code.split('').reduce((sum,d,i)=>sum+Number(d)*(i%2?1:3),0)%10===0;
}
const text=(v,n)=>typeof v==='string' && v.length<=n && v.trim().length>0;
function clean(value,code){
  if(!value || !text(value.code,14) || !/^(?:\d{8}|\d{12,14})$/.test(value.code) ||
     value.code.padStart(14,'0')!==code || !text(value.text,3000) ||
     !text(value.product?.productName,80) || JSON.stringify(value).length>24000)return;
  const t=value.nutrition;
  if(!t || !text(t.basis,40) || !Array.isArray(t.rows) || !t.rows.length || t.rows.length>80)return;
  const labels=t.columnLabels||[];
  if(!Array.isArray(labels) || labels.length>10 || !labels.every(s=>text(s,80)))return;
  const rows=[];
  for(const r of t.rows){
    if(!r || !text(r.name,50) || !text(r.unit,24) || !Number.isFinite(r.value) || r.value<0 ||
        !(r.nrv===null || (Number.isFinite(r.nrv)&&r.nrv>=0)) || !text(r.displayValue,48) ||
        typeof r.displayNrv!=='string' || r.displayNrv.length>24)return;
    const {name,value,unit,nrv,displayValue,displayNrv}=r;
    const row={name,value,unit,nrv,displayValue,displayNrv};
    if(r.displayCells){
      if(!Array.isArray(r.displayCells)||r.displayCells.length!==labels.length ||
        !r.displayCells.every(s=>typeof s==='string'&&s.length<=60))return;
      row.displayCells=r.displayCells;
    }
    rows.push(row);
  }
  const product={};
  for(const k of ['productName','brand','category','netWeight','claim']){
    if(text(value.product[k],120))product[k]=value.product[k];
  }
  return {code:value.code,product,text:value.text,allergenStatement:text(value.allergenStatement,500)?value.allergenStatement:'',
    nutrition:{found:true,rawText:'',basis:t.basis,rows,columnLabels:labels}};
}
exports.catalog=async(db,openid,event)=>{
  const {code,action='lookup',record}=event||{};
  if(!openid || !validCode(code))return {ok:false,code:'INVALID'};
  const products=db.collection(collection);
  if(action==='lookup'){
    const result=await products.where({gtin:code,status:'approved'}).orderBy('updatedAt','desc').limit(5).get();
    for(const doc of result.data){
      // 仅接受云端管理员审核的数据，拒绝客户端直接写入的记录。
      if(doc._openid || doc.status!=='approved' || doc.gtin!==code || !Number.isSafeInteger(doc.version) ||
        doc.version<1 || !/^\d{4}-\d{2}-\d{2}/.test(doc.updatedAt))continue;
      const approved=clean(doc.record,code);
      if(approved)return {ok:true,record:{...approved,version:doc.version,date:doc.updatedAt.slice(0,10)}};
    }
    return {ok:true};
  }
  if(action!=='submit')return {ok:false,code:'INVALID'};
  const entry=clean(record,code);
  if(!entry)return {ok:false,code:'INVALID'};
  const author=crypto.createHash('sha256').update(openid).digest('hex');
  const now=new Date().toISOString();
  const count=await products.where({author,day:now.slice(0,10)}).count();
  if(count.total>=20)return {ok:false,code:'LIMIT'};
  const id=crypto.createHash('sha256').update(author+code+JSON.stringify(entry)).digest('hex').slice(0,32);
  // 只新增候选，重复提交也无法覆盖已审核版本。
  await products.add({data:{_id:id,gtin:code,status:'pending',version:1,author,
    day:now.slice(0,10),updatedAt:now,record:entry}});
  return {ok:true};
};
