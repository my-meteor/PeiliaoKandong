import { captureRoute,returnToComparison } from '../../utils/compare';
import { analyzePhoto } from '../../utils/photo-analysis';
import { barcodeRoute,gtin } from '../../utils/barcode';
import { getValidCurrentAnalysis,setCurrentAnalysis } from '../../utils/local-analysis';
import {
  clearPendingImage,
  takePendingImage,
} from '../../utils/image-source';

Page({
  photo:null as ReturnType<typeof takePendingImage>,
  running:false,
  closed:false,
  onUnload(){ this.closed=true;this.photo=null; },
  data: {
    retryable:false,
    ready:false,
    statusText: '正在准备…',
    failed: false,
    barcode:'',
    pair:'',
    errorMessage: '',
  },

  onLoad(query:Record<string,string|undefined>){
    this.setData({pair:query.pair||'',barcode:query.barcode||''});
  },
  onReady() {
    const image = takePendingImage();
    if (!image) {
      this.setData({
        failed: true,
        statusText: '',
        errorMessage: '没有拿到照片，请重新拍照。',
      });
      return;
    }

    this.runAnalysis(image);
  },

  async runAnalysis(image: ReturnType<typeof takePendingImage>) {
    if (!image || this.running || this.closed) return;
    this.running=true;
    this.photo=image;
    this.setData({ failed:false,retryable:false,errorMessage:'',statusText:'正在准备…' });
    let result;
    try{
      result = await analyzePhoto(image, {
        isActive:()=>!this.closed,
        onStatus: (statusText) => {if(!this.closed)this.setData({ statusText });},
      });
    }catch{
      result={ok:false as const,code:'INTERRUPTED',message:'本次识别中断，照片仍保留在当前页面。'};
    }
    this.running=false;
    if(this.closed)return;

    if (result.ok) {
      const current=getValidCurrentAnalysis();
      if(current && gtin(this.data.barcode))setCurrentAnalysis({...current,
        barcode:{code:this.data.barcode,source:'photo',date:'',version:0}});
      this.photo=null;
      this.openResult();
      return;
    }

    this.setData({
      failed: true,
      retryable:result.code!=='OCR_NOT_CONFIGURED',
      statusText: '',
      errorMessage: result.message,
    });
  },

  openResult(){
    if(this.closed||this.running)return;
    this.running=true;
    if(returnToComparison(this.data.pair,getValidCurrentAnalysis(),()=>{
      this.running=false;
      if(!this.closed)this.setData({failed:true,ready:true,errorMessage:'识别已完成，点击查看对比，无需重拍。'});
    }))return;
    wx.redirectTo({url:'/pages/result/result',fail:()=>{
      this.running=false;
      if(!this.closed)this.setData({failed:true,ready:true,errorMessage:'识别已完成，结果页未能打开。'});
    }});
  },

  onRetry(){
    if(!this.data.failed)return;
    if(this.data.ready)return this.openResult();
    if(this.data.retryable)return this.runAnalysis(this.photo);
  },

  onRetake() {
    wx.redirectTo({ url: captureRoute(barcodeRoute('/pages/camera/camera',this.data.barcode),this.data.pair) });
  },

  onManual() {
    clearPendingImage();
    wx.redirectTo({ url: captureRoute('/pages/verify/verify',this.data.pair) });
  },

  onHome() {
    clearPendingImage();
    wx.reLaunch({ url: '/pages/index/index' });
  },
});
