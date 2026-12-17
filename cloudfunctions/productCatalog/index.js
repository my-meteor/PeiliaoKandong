'use strict';
const cloud=require('wx-server-sdk');
const {catalog}=require('./catalog');
cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
exports.main=async event=>{
  const {OPENID}=cloud.getWXContext();
  const db=cloud.database();
  try{
    try{return await catalog(db,OPENID,event);}
    catch(error){
      const reason=String(error.errMsg||error.message||'');
      if(Number(error.errCode)!==-502005 && !/DATABASE_COLLECTION_NOT_EXIST|collection (does not exist|not exists)|集合不存在/i.test(reason))throw error;
      // 集合名固定，客户端无法指定集合或修改已有集合权限。
      try{await db.createCollection('foodProducts');}
      catch(e){if(!/already exist|已存在/i.test(String(e.errMsg||e.message)))throw e;}
      return await catalog(db,OPENID,event);
    }
  }
  catch{return {ok:false,code:'CATALOG_UNAVAILABLE'};}
};
