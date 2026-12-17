import { CLOUD_ENV_ID, IS_LOCAL_MODE } from './config/env';
import { resumePendingUploadCleanup } from './utils/ocr';

App({
  globalData: {
    /** 云开发是否已初始化；false 时全部走本地核对模式 */
    cloudReady: false,
  },

  onLaunch() {
    if (IS_LOCAL_MODE) {
      return;
    }
    wx.cloud.init({
      env: CLOUD_ENV_ID,
      traceUser: false,
    });
    this.globalData.cloudReady = true;
    void resumePendingUploadCleanup();
  },
});
