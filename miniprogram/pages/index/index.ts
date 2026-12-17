import {
  ImagePickError,
  chooseImage,
  setPendingImage,
  type ImageSource,
} from '../../utils/image-source';

import { clearComparison } from '../../utils/compare';
Page({
  onShow(){clearComparison();},
  onBarcode(){
    wx.navigateTo({url:'/pages/barcode/barcode'});
  },
  onCamera() {
    wx.navigateTo({ url: '/pages/camera/camera' });
  },

  onAlbum() {
    this.pickImage('album');
  },

  async pickImage(source: ImageSource) {
    try {
      const image = await chooseImage(source);
      setPendingImage(image);
      wx.navigateTo({ url: '/pages/camera/camera?album=1' });
    } catch (error) {
      if (error instanceof ImagePickError) {
        if (error.code === 'CANCELLED') return;

        if (error.code === 'AUTH_DENIED') {
          wx.showModal({
            title: '需要相机或相册权限',
            content: error.message,
            confirmText: '去设置',
            cancelText: '稍后',
            success: (res) => {
              if (res.confirm) {
                wx.openSetting({});
              }
            },
          });
          return;
        }

        wx.showModal({
          title: '无法使用这张图片',
          content: error.message,
          confirmText: '去粘贴文字',
          cancelText: '稍后',
          success: (res) => {
            if (res.confirm) this.goVerify();
          },
        });
        return;
      }

      wx.showModal({
        title: '无法选择图片',
        content: '请重试，或先手动粘贴配料文字。',
        confirmText: '去粘贴文字',
        cancelText: '稍后',
        success: (res) => {
          if (res.confirm) this.goVerify();
        },
      });
    }
  },

  onPaste() {
    this.goVerify();
  },

  onExample() {
    wx.navigateTo({ url: '/pages/verify/verify?sample=1' });
  },

  goVerify() {
    wx.navigateTo({ url: '/pages/verify/verify' });
  },
});
