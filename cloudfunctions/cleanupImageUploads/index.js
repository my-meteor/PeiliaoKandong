'use strict';

const cloud = require('wx-server-sdk');
const { handleCleanupImageUploads } = require('./shared/cloud/image-upload');

const { handleCleanupAnalysisTasks } = require('./shared/cloud/cleanup');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

exports.main = async () => {
  try {
    const outcomes = await Promise.allSettled([handleCleanupImageUploads({
      db: cloud.database(),
      cloud,
      now: Date.now(),
      limit: 50,
      maxDurationMs: 1000,
    }), handleCleanupAnalysisTasks({ db: cloud.database(), now: Date.now(), maxDurationMs: 1000 })]);
    // 一类集合的查询失败不能阻止另一类数据的清理。
    const failed = { ok: false, code: 'CLEANUP_FAILED', examined: 0, deleted: 0, failed: 0, hasMore: true };
    const result = outcomes[0].status === 'fulfilled' ? outcomes[0].value : { ...failed };
    const tasks = outcomes[1].status === 'fulfilled' ? outcomes[1].value : { ...failed };
    result.tasks = tasks;
    result.ok = result.ok && tasks.ok;
    console.log(
      JSON.stringify({
        code: result.ok && !result.failed && !tasks.failed ? 'OK' : 'CLEANUP_PARTIAL',
        failed: result.failed || 0,
        tasksDeleted: tasks.deleted || 0,
        tasksFailed: tasks.failed || 0,
        examined: result.examined || 0,
        deleted: result.deleted || 0,
      }),
    );
    return result;
  } catch (error) {
    console.error(JSON.stringify({ code: 'CLEANUP_FAILED' }));
    return {
      ok: false,
      code: 'CLEANUP_FAILED',
      message: '清理失败，请稍后重试。',
    };
  }
};
