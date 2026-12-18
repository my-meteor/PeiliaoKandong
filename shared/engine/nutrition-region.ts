import type { NutritionTextLine } from './nutrition';
import { positionNutritionLines } from './nutrition-layout';
import { isNutritionLabel, knownNutritionName, nutritionBasis, isNrvHeader, labelQuantity } from './nutrition-schema';

export interface NutritionRegion { x:number; y:number; width:number; height:number }

/** 使用营养项目列与数值分布定位，不要求标题、项目或 NRV 表头全部存在。 */
export function findNutritionRegion(lines:NutritionTextLine[], width:number, height:number):NutritionRegion|null {
  if(!(width>0&&height>0))return null;
  const boxes=positionNutritionLines(lines);
  const title=boxes.find(b=>/营养成分|營養成分|nutrition\s*(?:facts|information)/i.test(b.text));
  const known=boxes.filter(b=>knownNutritionName(b.text));
  if(known.length<(title?2:3))return null;
  const heights=known.map(b=>b.height).sort((a,b)=>a-b);
  const rowHeight=Math.max(6,heights[Math.floor(heights.length/2)]);
  // 选择支持行数最多的名称列，避免相邻的另一张表混入当前区域。
  const cluster=known.map(anchor=>known.filter(b=>Math.abs(b.x-anchor.x)<rowHeight*5))
    .sort((a,b)=>b.length-a.length)[0];
  if(cluster.length<2)return null;
  const minY=Math.min(...cluster.map(b=>b.y));
  const maxY=Math.max(...cluster.map(b=>b.y));
  const nameX=cluster.map(b=>b.x).sort((a,b)=>a-b)[Math.floor(cluster.length/2)];
  const names=boxes.filter(b=>b.y>=minY-rowHeight&&Math.abs(b.x-nameX)<rowHeight*5&&
    isNutritionLabel(b.text,Boolean(title))&&b.height<rowHeight*2.5).sort((a,b)=>a.y-b.y);
  const included=names.filter((b,index)=>b.y<=maxY||index===0||b.y-names[index-1].y<rowHeight*4);
  const bottom=Math.max(...included.map(b=>b.y),maxY);
  const left=Math.min(...cluster.map(b=>b.left),...(title?[title.left]:[]));
  const anchors=boxes.filter(b=>b.y>=minY-rowHeight*4&&b.y<=bottom+rowHeight&&b.left>=left-rowHeight&&
    (nutritionBasis(b.text)||isNrvHeader(b.text)));
  const quantities=boxes.filter(b=>b.y>=minY-rowHeight&&b.y<=bottom+rowHeight&&b.left>=left&&b.height<rowHeight*2.5&&
    (labelQuantity(b.text)||/^[<>≤≥]?\s*\d{1,7}(?:\.\d+)?\s*%?$/.test(b.text)));
  if(!quantities.length&&!anchors.length)return null;
  const region=cluster.concat(included,anchors,quantities,title?[title]:[]);
  // 聚类采用旋正坐标，裁剪必须回到原图坐标。
  const points=region.flatMap(b=>b.polygon);
  const margin=Math.max(8,rowHeight*0.6);
  const x=Math.max(0,Math.floor(Math.min(...points.map(p=>p.X))-margin));
  const y=Math.max(0,Math.floor(Math.min(...points.map(p=>p.Y))-margin));
  const right=!quantities.length&&!anchors.some(b=>isNrvHeader(b.text)) ? width :
    Math.min(width,Math.ceil(Math.max(...points.map(p=>p.X))+margin));
  const end=Math.min(height,Math.ceil(Math.max(...points.map(p=>p.Y))+rowHeight));
  if(right<=x||end<=y||(right-x)*(end-y)>width*height*0.90)return null;
  return {x,y,width:right-x,height:end-y};
}
