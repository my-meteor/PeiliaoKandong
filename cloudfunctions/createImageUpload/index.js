'use strict';

const cloud = require('wx-server-sdk');
const { handleCreateImageUpload } = require('./shared/cloud/image-upload');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

exports.main = async (event) => {
  const context = cloud.getWXContext();
  const openid = context && context.OPENID ? context.OPENID : '';

  return handleCreateImageUpload({
    db: cloud.database(),
    openid,
    event,
    now: Date.now(),
  });
};
