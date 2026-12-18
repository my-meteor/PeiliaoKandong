import { ingredients } from '../data/library.js';
import { extractIngredientSection, normalizeName } from '../shared/engine/index';
import { requestLabelOcr } from './ocr';
import type { OcrSuccess } from './ocr';
import type { PickedImage } from './image-source';
import { renderCrop } from './nutrition-crop';
import { packagingNotice } from './allergens';

const names = new Set<string>();
for (const entry of ingredients) {
  for (const term of [entry.standardName,...entry.aliases || []]) names.add(normalizeName(term));
}
const header = /配\s*料(?:表)?[ \t]*(?:[,，;；:：]|\r?\n)/;
const end = /致敏|过敏|营养成分|净含量|生产日期|保质期|贮存|执行标准|食品生产许可/;

function section(raw:string, model:Set<string>) {
  const known=(s:string)=>names.has(normalizeName(s)) || model.has(s);
  const joined=raw.replace(header,'配料：').replace(/([\u4e00-\u9fff]{1,24})[ \t]*\r?\n\s*(?=([\u4e00-\u9fff]{1,24}))/g,
    (all,left,right)=>known(left+right) && !(known(left)&&known(right)) ? left : all);
  const start=joined.search(header);
  if(start<0) return extractIngredientSection(joined);
  const body=joined.slice(start).split(/(?:同一(?:条)?生产线|同一车间|本生产线|本生产设备|可能含|致敏物质|过敏原|致敏原|过敏提示|本产品含有)/)[0];
  return extractIngredientSection(joined.slice(0,start)+body.trim());
}

// 只采用顺序一致的完整读数，不把两个互相冲突的配方拼在一起。
function tokens(text:string) {
  const out:string[]=[];
  let depth=0, word='';
  for (const c of text.replace(/^配料[:：]/,'').replace(/[\s。]/g,'')) {
    if ('（('.includes(c)) depth++;
    if ('）)'.includes(c)) depth=Math.max(0,depth-1);
    if (!depth && '，,、;；'.includes(c)) {
      if(word) out.push(normalizeName(word));
      word='';
    } else word+=c;
  }
  if(word) out.push(normalizeName(word));
  return out;
}

export function ingredientRegion(ocr:OcrSuccess) {
  const lines=ocr.evidence?.lines || ocr.lines || [];
  const start=lines.findIndex(l=>/配\s*料/.test(l.text));
  const w=ocr.imageWidth,h=ocr.imageHeight;
  if(start<0 || !w || !h) return null;
  const points=[];
  for (const line of lines.slice(start,start+18)) {
    if(points.length && end.test(line.text)) break;
    for(const p of line.polygon || []) if(Number.isFinite(p.X)&&Number.isFinite(p.Y)) points.push(p);
  }
  if(points.length<4) return null;
  const xs=points.map(p=>p.X),ys=points.map(p=>p.Y);
  const pad=Math.ceil(Math.min(w,h)*0.07);
  const x=Math.max(0,Math.min(...xs)-pad), y=Math.max(0,Math.min(...ys)-pad);
  const width=Math.min(w,Math.max(...xs)+pad)-x,height=Math.min(h,Math.max(...ys)+pad)-y;
  return width>0 && height>0 && width*height<w*h*.9 ? {x,y,width,height} : null;
}

export async function readIngredients(image:PickedImage,ocr:OcrSuccess) {
  const model=new Set((ocr.aiLabel?.ingredients || []).map(i=>i.name));
  const first=section(ocr.text,model);
  let text=(first.text || ocr.text).trim();
  const raw=ocr.evidence?.text || (!ocr.aiLabel ? ocr.text : '');
  const second=section(raw,model);
  const base=tokens(text);
  const differs=second.found && JSON.stringify(tokens(second.text))!==JSON.stringify(base);
  const incomplete=/[、，,（(]$/.test(ocr.text.trim()) || /[、，,]$/.test(ocr.aiLabel?.allergensRaw?.trim()||'');
  let statement=packagingNotice(raw,ocr.aiLabel?.allergensRaw);
  let focused='';
  const shortLine=base.length<=4 && !!ocr.aiLabel && /[、，,]\s*(?:\n|$)/.test(raw);
  const region=(differs || incomplete || !second.found || shortLine || base.length<2) && ingredientRegion(ocr);
  if(region) {
    try {
      const crop=await renderCrop(image,ocr,region);
      if(crop) {
        const retry=await requestLabelOcr(crop,{evidenceOnly:true});
        if(retry.ok) {
          focused=retry.text;
          statement=packagingNotice(focused,statement);
        }
      }
    } catch { /* 局部识别失败时保留整图结果 */ }
  }
  const cropSection=section(focused,model);
  const confirmed=cropSection.found && second.found &&
    JSON.stringify(tokens(cropSection.text))===JSON.stringify(tokens(second.text));
  for(const source of [focused,raw]) {
    if(!source || source===ocr.text) continue;
    const extra=source===focused ? cropSection : second;
    if(!extra.found || !header.test(source)) continue;
    const list=tokens(extra.text);
    if(list.length<=tokens(text).length || new Set(list).size!==list.length) continue;
    let i=0;
    for(const item of list) if(item===base[i]) i++;
    const bounded=end.test(source.slice(source.search(header)+2)) || /[。.]$/.test(source.trim());
    if(/生产线|可能含|净含量|保质期|生产商|生产地址|生产许可|营养成分表|执行标准/.test(extra.text)) continue;
    if((bounded || confirmed) && i===base.length && base[0]===list[0] && (base.length>=2 || confirmed)) text=extra.text;
  }
  return {text,statement,productInfo:first.productInfo,found:first.found,stable:!differs&&!incomplete};
}
