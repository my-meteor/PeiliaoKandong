import { compareFoods,snapshot,startCapture,cancelCapture,captureRoute } from '../../utils/compare';
import { buildResultView,getValidCurrentAnalysis,preserveAnalysis,setCurrentAnalysis } from '../../utils/local-analysis';
import type { AnalysisPayload } from '../../utils/local-analysis';
import { chooseImage,setPendingImage,clearPendingImage,ImagePickError } from '../../utils/image-source';

type Entry={analysis:AnalysisPayload;name:string;standard:number};
function describe(entry:Entry){
  const {analysis,name,standard}=entry;
  const view=buildResultView(analysis,{standard:standard?'GB28050-2025':'GB28050-2011'});
  const food=snapshot(view,name);
  const meta=[analysis.product?.brand,analysis.product?.netWeight].filter(Boolean).join(' · ');
  return {food,card:{name:food.name,meta,score:food.score,basis:food.basis}};
}

Page({
  data:{
    positions:['A','B'],
    cards:[null,null] as (ReturnType<typeof describe>['card']|null)[],
    report:null as ReturnType<typeof compareFoods>|null,
    expanded:false,
  },
  entries:[] as (Entry|null)[],
  restore:null as null|(()=>void),
  original:null as Entry|null,
  captureId:'',
  pending:-1,
  onReady(){this.startPair();},
  startPair(){
    const index=this.entries.findIndex(item=>!item);
    if(index>=0)void this.pick(index,false);
  },
  editing:-1,
  closed:false,
  onLoad(query:Record<string,string|undefined>){
    this.restore=preserveAnalysis();
    const current=query.from==='result'?getValidCurrentAnalysis():null;
    this.entries=[current?{analysis:current,name:decodeURIComponent(query.name||''),standard:Number(query.standard==='1')}:null,null];
    this.original=this.entries[0];
  },
  onShow(){
    const current=getValidCurrentAnalysis();
    const target=this.entries[this.editing];
    if(target && current)target.analysis=current;
    cancelCapture(this.captureId);
    this.editing=-1;
    this.pending=-1;
    this.restore?.();
    this.renderPair();
  },
  onUnload(){
    cancelCapture(this.captureId);
    this.closed=true;
    this.restore?.();
    if(this.original)setCurrentAnalysis(this.original.analysis);
    this.entries=[];
  },
  renderPair(){
    const items=this.entries.map(e=>e?describe(e):null);
    const [a,b]=items;
    this.setData({cards:items.map(i=>i?.card||null),report:a && b?compareFoods(a.food,b.food):null});
  },
  prepareCapture(index:number,album:boolean){
    this.pending=index;
    const step=this.entries[1-index] && index===0?2:index;
    this.captureId=startCapture(step,analysis=>{
      if(this.closed)return '';
      this.entries[index]={analysis,name:analysis.product?.productName||'',standard:0};
      this.pending=-1;
      this.setData({expanded:false});
      // 仅缺第二款时续拍。更换 A 或 B 后直接返回，不再打开第三次相机。
      if(index===0 && !this.entries[1])return this.prepareCapture(1,false);
      return '';
    });
    return captureRoute('/pages/camera/camera'+(album?'?album=1':''),this.captureId);
  },
  select(e:WechatMiniprogram.TouchEvent){
    const index=Number(e.currentTarget.dataset.index);
    wx.showActionSheet({itemList:['拍照识别','从相册选择'],success:res=>this.pick(index,res.tapIndex===1)});
  },
  async pick(index:number,album:boolean){
    if(this.closed || this.pending>=0)return;
    try{
      if(album){
        const image=await chooseImage('album');
        if(this.closed)return;
        setPendingImage(image);
      }
      wx.navigateTo({url:this.prepareCapture(index,album),fail:()=>{
        cancelCapture(this.captureId);
        this.pending=-1;
        if(album)clearPendingImage();
        wx.showToast({title:'无法打开识别页',icon:'none'});
      }});
    }catch(error){
      if(error instanceof ImagePickError && error.code==='CANCELLED')return;
      wx.showToast({title:'无法读取照片，请检查相册权限',icon:'none'});
    }
  },
  swap(){
    this.entries.reverse();
    this.renderPair();
  },
  resetPair(){
    this.entries=[null,null];
    this.setData({expanded:false});
    this.renderPair();
    this.startPair();
  },
  toggle(){this.setData({expanded:!this.data.expanded});},
  showProduct(e:WechatMiniprogram.TouchEvent){
    const index=Number(e.currentTarget.dataset.index);
    const item=this.entries[index];
    if(!item)return;
    this.editing=index;
    setCurrentAnalysis(item.analysis);
    wx.navigateTo({url:'/pages/result/result?compare=1&standard='+item.standard,fail:()=>{
      cancelCapture(this.captureId);
    this.editing=-1;
      this.restore?.();
      wx.showToast({title:'无法打开详情',icon:'none'});
    }});
  },
  ingredient(e:WechatMiniprogram.TouchEvent){
    const {side,name}=e.currentTarget.dataset;
    const item=this.entries[Number(side)];
    if(!item)return;
    const match=item.analysis.match.matches.find(m=>m.name===name);
    if(!match){
      wx.showModal({title:name,content:item.analysis.aiIngredients?.find(i=>i.name===name)?.explanationDraft||'暂未收录该配料的详细说明。',showCancel:false});
      return;
    }
    setCurrentAnalysis(item.analysis);
    wx.navigateTo({url:'/pages/detail/detail?nodeId='+encodeURIComponent(match.nodeId),fail:()=>this.restore?.()});
  },
});
