'use strict';

const cloud = require('wx-server-sdk');
const { handleDetail } = require('./shared/cloud/detail');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

exports.main = async (event) => {
  try {
    const openid = cloud.getWXContext().OPENID || '';
    return await handleDetail({
      db: cloud.database(),
      openid,
      event,
    });
  } catch {
    console.error('DETAIL_INTERNAL_ERROR');
    return {
      ok: false,
      code: 'INTERNAL_ERROR',
      message: '服务暂时不可用，请稍后重试',
    };
  }
};
