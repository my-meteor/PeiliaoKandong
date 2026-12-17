'use strict';

const cloud = require('wx-server-sdk');
const { handleFinishImageUpload } = require('./shared/cloud/image-upload');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

exports.main = async (event) => {
  const context = cloud.getWXContext();
  const openid = context && context.OPENID ? context.OPENID : '';

  return handleFinishImageUpload({
    db: cloud.database(),
    cloud,
    openid,
    event,
    now: Date.now(),
  });
};
