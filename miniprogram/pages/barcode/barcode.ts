import { barcodeRoute,gtin,lookupProduct } from '../../utils/barcode';
import { setCurrentAnalysis } from '../../utils/local-analysis';

const initial={active:true,code:'',hint:'扫描包装上的一维条码',busy:false,miss:'',manual:false};
Page({
  data:{...initial},
  timer:undefined as ReturnType<typeof setTimeout>|undefined,
  generation:0,
  onShow(){
    if(this.data.active)this.startTimer();
  },
  onHide(){
    this.stopTimer();
    this.generation++;
    this.setData({busy:false});
  },
  onUnload(){this.generation++;this.stopTimer();},
  stopTimer(){
    if(this.timer!==undefined)clearTimeout(this.timer);
    this.timer=undefined;
  },
  startTimer(){
    this.stopTimer();
    this.timer=setTimeout(()=>{
      if(this.data.active)this.pause('暂未读到条码，可手动输入或重新扫描');
    },12000);
  },
  pause(hint:string){
    this.stopTimer();
    this.setData({active:false,hint});
  },
  cameraFailed(){
    if(this.data.active)this.pause('相机不可用，可手动输入条码');
  },
  onScan(event:WechatMiniprogram.CameraScanCode){
    if(!this.data.active || this.data.busy)return;
    const {result,type,scanType}=event.detail;
    const code=String(result||'').trim();
    const format=String(type||scanType||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
    const sizes:Record<string,number>={EAN13:13,EAN8:8,UPCA:12,ITF:14,ITF14:14};
    if(!gtin(code) || (format && format!=='BARCODE' && sizes[format]!==code.length)){
      this.setData({hint:'未读到有效商品条码，仍在扫描'});
      return;
    }
    this.stopTimer();
    this.setData({active:false,code,hint:'已识别条码，等待确认',miss:''});
  },
  manualEntry(){
    if(this.data.busy)return;
    this.stopTimer();
    this.setData({active:false,manual:true,hint:'条码数字可编辑',miss:''});
  },
  inputCode(e:WechatMiniprogram.Input){
    if(this.data.busy)return;
    this.manualEntry();
    this.setData({code:e.detail.value.replace(/\s/g,'')});
  },
  rescan(){
    if(this.data.busy)return;
    this.setData({...initial});
    this.startTimer();
  },
  async confirmCode(){
    if(this.data.busy)return;
    const code=this.data.code;
    if(!gtin(code)){
      this.pause(code?'条码长度或校验位不正确':'尚未识别到号码，可手动输入');
      this.setData({manual:true});
      return;
    }
    const token=++this.generation;
    this.stopTimer();
    this.setData({busy:true,active:false,manual:false,hint:'正在查询商品…',miss:''});
    const result=await lookupProduct(code);
    if(token!==this.generation)return;
    if(result.analysis){
      setCurrentAnalysis(result.analysis);
      wx.redirectTo({url:'/pages/result/result',fail:()=>this.setData({busy:false,hint:'结果页未打开，可重新查询'})});
    }else{
      this.setData({busy:false,hint:'查询完成',miss:result.offline?'共享库暂不可用，本机无记录':'该条码暂未收录'});
    }
  },
  photograph(){
    if(!this.data.busy && gtin(this.data.code))wx.redirectTo({url:barcodeRoute('/pages/camera/camera',this.data.code)});
  },
  cancel(){this.generation++;this.stopTimer();wx.navigateBack({delta:1});},
});
