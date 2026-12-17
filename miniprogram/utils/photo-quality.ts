import type { PickedImage } from './image-source';

export type Quality={level:'good'|'warn'|'bad'|'unknown';message:string;enhance?:boolean};
const unknown:Quality={level:'unknown',message:'请放大检查小字是否清晰、完整'};

// 缩略图中央区域的亮度、相邻像素梯度及二阶差分。白底本身不算反光。
export function measure(data:Uint8ClampedArray,w:number,h:number):Quality {
  if(w<16||h<16||data.length<w*h*4)return unknown;
  const y=new Uint8Array(w*h);
  for(let i=0;i<y.length;i++) y[i]=(data[4*i]*77+data[4*i+1]*150+data[4*i+2]*29)>>8;
  let count=0,sum=0,edges=0,lap=0,glare=false;
  const dx=Math.floor(w/8),dy=Math.floor(h/8);
  for(let a=1;a<7;a++)for(let b=1;b<7;b++){
    let white=0,local=0;
    for(let j=b*dy;j<(b+1)*dy;j++)for(let i=a*dx;i<(a+1)*dx;i++){
      const k=j*w+i,v=y[k];
      count++;sum+=v;
      if(v>=251)white++;
      if(Math.abs(v-y[k-1])+Math.abs(v-y[k-w])>40){edges++;local++;}
      lap+=(4*v-y[k-1]-y[k+1]-y[k-w]-y[k+w])**2;
    }
    if(white>dx*dy*.93 && local<dx*dy*.003)glare=true;
  }
  const avg=sum/count,sharp=lap/count,density=edges/count;
  if(avg<24)return {level:'bad',message:'画面太暗，请在光线充足处重拍'};
  if(avg>250 && density<.005)return {level:'bad',message:'画面过亮，请避开反光重拍'};
  if(sharp<12 && density<.002)return {level:'bad',message:'没有清晰的文字轮廓，请靠近并对焦后重拍'};
  const issues=[];
  if(avg<72)issues.push('光线偏暗');
  if(glare && avg<218)issues.push('局部可能反光');
  if(sharp<105||density<.016||Math.max(w,h)<400)issues.push('文字可能模糊或偏小');
  if(issues.length)return {level:'warn',message:issues.join('，')+'，建议重拍',enhance:avg<72};
  return {level:'good',message:'清晰度初检通过，请确认文字拍全'};
}

function timeout<T>(job:Promise<T>,ms:number):Promise<T>{
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('照片处理超时')),ms);
    job.then(v=>{clearTimeout(timer);resolve(v);},e=>{clearTimeout(timer);reject(e);});
  });
}
async function canvasNode(){
  return timeout(new Promise<WechatMiniprogram.Canvas>((resolve,reject)=>{
    wx.createSelectorQuery().select('#quality-canvas').fields({node:true}).exec(r=>{
      if(r[0]?.node)resolve(r[0].node);else reject(new Error('canvas'));
    });
  }),1200);
}
function loadImage(canvas:WechatMiniprogram.Canvas,path:string){
  const img=canvas.createImage();
  return timeout(new Promise<typeof img>((resolve,reject)=>{
    img.onload=()=>resolve(img);
    img.onerror=()=>reject(new Error('image'));
    img.src=path;
  }),4500);
}
export async function inspectQuality(photo:PickedImage):Promise<Quality>{
  if(!wx.createSelectorQuery)return unknown;
  try{
    const canvas=await canvasNode(),img=await loadImage(canvas,photo.path);
    const scale=Math.min(1,720/Math.max(img.width,img.height));
    canvas.width=Math.round(img.width*scale);canvas.height=Math.round(img.height*scale);
    const ctx=canvas.getContext('2d');
    ctx.drawImage(img,0,0,canvas.width,canvas.height);
    const result=measure(ctx.getImageData(0,0,canvas.width,canvas.height).data,canvas.width,canvas.height);
    canvas.width=canvas.height=1;
    return result;
  }catch{return unknown;}
}

// 两张同一包装的近照按比例拼接，选取文字缩小较少的方向。只处理临时副本。
export async function prepareShots(shots:{image:PickedImage;enhance:boolean}[]):Promise<PickedImage>{
  if(shots.length===1&&!shots[0].enhance)return shots[0].image;
  const canvas=await canvasNode();
  try{
    const sizes=await Promise.all(shots.map(s=>timeout(new Promise<WechatMiniprogram.GetImageInfoSuccessCallbackResult>((resolve,reject)=>
      wx.getImageInfo({src:s.image.path,success:resolve,fail:reject})),3000)));
    const shapes=sizes.map(s=>({w:s.width/Math.max(s.width,s.height),h:s.height/Math.max(s.width,s.height)}));
    const vertical=shapes.reduce((n,s)=>n+s.h-s.w,0)<=0;
    const gap=shots.length===2?16:0;
    const scale=(1920-gap)/Math.max(1,shapes.reduce((n,s)=>n+(vertical?s.h:s.w),0));
    const dims=shapes.map((s,i)=>{
      const side=Math.min(scale,Math.max(sizes[i].width,sizes[i].height));
      return {w:Math.max(1,Math.floor(s.w*side)),h:Math.max(1,Math.floor(s.h*side))};
    });
    canvas.width=vertical?Math.max(...dims.map(d=>d.w)):dims.reduce((n,d)=>n+d.w,gap);
    canvas.height=vertical?dims.reduce((n,d)=>n+d.h,gap):Math.max(...dims.map(d=>d.h));
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='#ffffff';ctx.fillRect(0,0,canvas.width,canvas.height);
    let offset=0;
    for(const [i,s] of shots.entries()){
      const img=await loadImage(canvas,s.image.path),{w,h}=dims[i];
      const x=vertical?Math.floor((canvas.width-w)/2):offset,y=vertical?offset:Math.floor((canvas.height-h)/2);
      ctx.drawImage(img,x,y,w,h);
      if(s.enhance){
        const pixels=ctx.getImageData(x,y,w,h);
        for(let k=0;k<pixels.data.length;k++)if(k%4!==3){
          const v=pixels.data[k];
          pixels.data[k]=v+0.48*v*(1-v/255);
        }
        ctx.putImageData(pixels,x,y);
      }
      offset+=(vertical?h:w)+gap;
    }
    const path=await timeout(new Promise<string>((resolve,reject)=>wx.canvasToTempFilePath({
      canvas,width:canvas.width,height:canvas.height,destWidth:canvas.width,destHeight:canvas.height,
      fileType:'jpg',quality:.96,success:r=>resolve(r.tempFilePath),fail:reject
    })),5000);
    const info=wx.getFileSystemManager().statSync(path);
    if(!info||Array.isArray(info)||!info.size)throw new Error('image');
    return {path,size:info.size,source:shots[0].image.source};
  }finally{canvas.width=canvas.height=1;}
}
