'use strict';

const cloud = require('wx-server-sdk');
const { recognizeFood } = require('./food');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

exports.main = async event => {
  if (!['submit','poll'].includes(event?.action)) {
    return {ok:false,code:'INVALID_ACTION',message:'请选择提交或查询任务。'};
  }
  const start = Date.now();
  const result = await recognizeFood({
    cloud, event, db: cloud.database(), openid: cloud.getWXContext().OPENID,
  });
  console.log(JSON.stringify({
    action: event.action,
    code: result.code || 'OK',
    pending: result.pending === true,
    elapsedMs: Date.now() - start,
    usage: result.usage,
  }));
  return result;
};
