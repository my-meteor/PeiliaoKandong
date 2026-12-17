'use strict';

const cloud = require('wx-server-sdk');
const engine = require('./shared/engine/index');
const { handleExplain } = require('./shared/cloud/explain');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

exports.main = async (event) => {
  try {
    const openid = cloud.getWXContext().OPENID || '';
    return await handleExplain({
      db: cloud.database(),
      engine,
      openid,
      event,
    });
  } catch {
    console.error('EXPLAIN_INTERNAL_ERROR');
    return {
      ok: false,
      code: 'INTERNAL_ERROR',
      message: '服务暂时不可用，请稍后重试',
    };
  }
};
