import { captureRoute } from '../../utils/compare';
import {
  ImagePickError,
  chooseImage,
  takePendingImage,
  inspectPickedImage,
  setPendingImage,
} from '../../utils/image-source';
import type { PickedImage } from '../../utils/image-source';
import { barcodeRoute } from '../../utils/barcode';
import { inspectQuality,prepareShots,type Quality } from '../../utils/photo-quality';

Page({
  data: {
    authorized: false,
    barcode:'',
    pair:'',
    firstProduct:false,
    denied: false,
    taking: false,
    preview:null as PickedImage|null,
    quality:null as Quality|null,
    split:false,
    albumOnly:false,
    first:null as {image:PickedImage;enhance:boolean}|null,
    devicePosition: 'back' as 'back' | 'front',
    errorMessage: '',
  },

  onLoad(query:Record<string,string|undefined>) {
    const pair=query.pair||'';
    const firstProduct=pair.startsWith('A');
    if(pair)wx.setNavigationBarTitle({title:pair.startsWith('R')?'更换第一款食品':firstProduct?'1/2 · 拍摄第一款食品':'2/2 · 拍摄第二款食品'});
    this.setData({pair,firstProduct,albumOnly:query.album==='1',barcode:query.barcode||''});
  },

  onReady(){
    if(this.data.albumOnly){
      const image=takePendingImage();
      if(image)void this.checkPhoto(image);
      else this.onClose();
    }
  },

  onShow() {
    if(!this.data.albumOnly && !this.data.preview && !this.data.taking)this.ensureCamera();
  },

  ensureCamera() {
    wx.getSetting({
      success: (res) => {
        if (res.authSetting['scope.camera'] === false) {
          this.setData({ authorized: false, denied: true });
          return;
        }

        wx.authorize({
          scope: 'scope.camera',
          success: () => this.setData({ authorized: true, denied: false }),
          fail: () => this.setData({ authorized: false, denied: true }),
        });
      },
      fail: () => this.setData({ authorized: false, denied: true }),
    });
  },

  onCameraError() {
    this.setData({
      errorMessage: '相机启动失败，请检查权限或改用相册。',
    });
  },

  toggleSplit(){
    if(this.data.pair||this.data.taking||this.data.preview)return;
    this.setData({split:!this.data.split,first:null,errorMessage:''});
  },

  async checkPhoto(image:PickedImage){
    this.setData({preview:image,quality:null,taking:true,errorMessage:''});
    const quality=await inspectQuality(image);
    this.setData({quality,taking:false});
  },

  async addSecond(){
    const {preview,quality,taking,first,albumOnly}=this.data;
    if(this.data.pair||taking||first||!preview||!quality||quality.level==='bad')return;
    const saved={image:preview,enhance:!!quality.enhance};
    if(albumOnly){
      // 在相册选取成功前保留当前预览，取消时仍可提交单张。
      this.setData({taking:true});
      try{
        const next=await chooseImage('album');
        this.setData({first:saved,split:true});
        await this.checkPhoto(next);
      }catch(error){
        if(!(error instanceof ImagePickError && error.code==='CANCELLED'))
          wx.showToast({title:'未能读取第二张照片',icon:'none'});
      }finally{this.setData({taking:false});}
      return;
    }
    this.setData({split:true,first:saved,preview:null,quality:null,errorMessage:''});
  },

  restoreFirst(){
    if(!this.data.first||this.data.taking)return;
    const image=this.data.first.image;
    this.setData({first:null,split:false});
    void this.checkPhoto(image);
  },

  async onAlbum() {
    if (this.data.taking) return;
    this.setData({taking:true,errorMessage:''});
    try {
      const image=await chooseImage('album');
      await this.checkPhoto(image);
    } catch (error) {
      if (!(error instanceof ImagePickError && error.code==='CANCELLED')) {
        wx.showToast({title:error instanceof ImagePickError ? error.message : '请选择其他照片',icon:'none'});
      }
    } finally {
      this.setData({taking:false});
    }
  },

  onSwitchCamera() {
    this.setData({
      devicePosition: this.data.devicePosition === 'back' ? 'front' : 'back',
    });
  },

  onTakePhoto() {
    if (!this.data.authorized || this.data.taking || this.data.preview) return;

    this.setData({ taking: true, errorMessage: '' });
    const context = wx.createCameraContext();
    context.takePhoto({
      quality: 'high',
      success: (res) => {
        inspectPickedImage(res.tempImagePath, 'camera')
          .then((image) => this.checkPhoto(image))
          .catch((error) => {
            const message =
              error instanceof ImagePickError
                ? error.message
                : '无法读取照片，请重试。';
            this.setData({ taking: false, errorMessage: message });
          });
      },
      fail: () => {
        this.setData({ taking: false, errorMessage: '拍照失败，请重试。' });
      },
    });
  },

  async onConfirmPhoto() {
    const image=this.data.preview;
    const {quality,first,split}=this.data;
    if(!image || !quality || this.data.taking) return;
    if(quality.level==='bad'){
      wx.redirectTo({url:captureRoute('/pages/verify/verify',this.data.pair)});
      return;
    }
    const shot={image,enhance:!!quality.enhance};
    if(split&&!first){
      this.setData({first:shot,preview:null,quality:null});
      return;
    }
    this.setData({taking:true});
    let selected=image;
    if(first||shot.enhance){
      try{selected=await prepareShots(first?[first,shot]:[shot]);}
      catch{
        if(first){
          this.setData({taking:false,errorMessage:'合并照片失败，请重试或改用单张拍摄'});
          return;
        }
      }
    }
    setPendingImage(selected);
    wx.redirectTo({url:captureRoute(barcodeRoute('/pages/analyzing/analyzing',this.data.barcode),this.data.pair),fail:()=>this.setData({taking:false,errorMessage:'打开失败，请重试'})});
  },

  onDiscardPhoto() {
    if(this.data.albumOnly){void this.onAlbum();return;}
    if(!this.data.taking) this.setData({preview:null,quality:null,errorMessage:''});
  },

  onZoomPhoto(event?:WechatMiniprogram.TouchEvent) {
    const path=this.data.preview?.path;
    const first=this.data.first?.image.path;
    if(path) wx.previewImage({current:first && event?.currentTarget.dataset.first ? first : path,urls:first?[first,path]:[path]});
  },

  onOpenSetting() {
    wx.openSetting({
      success: () => this.ensureCamera(),
    });
  },

  onClose() {
    wx.navigateBack({
      fail: () => {
        wx.redirectTo({ url: '/pages/index/index' });
      },
    });
  },
});
