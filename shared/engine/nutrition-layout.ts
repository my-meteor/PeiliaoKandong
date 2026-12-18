import type { NutritionCell, NutritionRow, NutritionTable, NutritionTextLine } from './nutrition';
import { cleanNutritionName, declaredNutritionUnit, isNutritionLabel, isNrvHeader, labelQuantity,
  knownNutritionName, normalizeNutritionText, nutritionBasis } from './nutrition-schema';

const empty = (): NutritionTable => ({ found:false, basis:'', rows:[], rawText:'' });
const isTitle = (s: string) => /营养成分|營養成分|nutrition\s*(?:facts|information)/i.test(s);
const isStop = (s: string) => /^(配料|成分配料|生产|保质|贮存|储存|地址|电话|净含量|食用方法|温馨提示)/.test(s);
type GridCell = { text:string; row:number; col:number; confidence?:number };
function minimumConfidence(cells: Array<{confidence?:number}>): number | undefined {
  const values=cells.map(c=>c.confidence).filter((value):value is number=>
    typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=100);
  return values.length ? Math.min(...values) : undefined;
}

// 侧拍时表头可能拆成“每10 | 克(g) 2196千焦(kJ)”，下方含量散落在两列。
// 只合并互斥的碎列；必须有两项独立读数支持漏零，不能改写正常每10克表。
function repairSplitHeader(rows:GridCell[][]):GridCell[]|undefined {
  const index=rows.findIndex(row=>row.some(c=>/^每\s*10(?:0)?$/.test(c.text)));
  if(index<0) return;
  const head=rows[index];
  const start=head.find(c=>/^每\s*10(?:0)?$/.test(c.text))!;
  const tail=head.find(c=>c.col===start.col+1);
  const rate=head.find(c=>c.col>start.col+1 && isNrvHeader(c.text));
  const unit=tail?.text.match(/^(0?)\s*克\s*(?:\(\s*g\s*\))?\s*(.*)$/i);
  if(!tail || !rate || !unit || head.some(c=>c.col<start.col-1 || c.col>rate.col) || rate.col!==start.col+2) return;
  const energy=labelQuantity(unit[2]);
  if(unit[2] && energy?.unit!=='千焦') return;
  const body=rows.slice(index+1);
  const output:GridCell[]=[];
  const add=(name:string,value:string,nrv:string,confidence?:number)=>{
    const row=output.length/3;
    [name,value,nrv].forEach((text,col)=>output.push({row,col,text,confidence}));
  };
  const confidence=minimumConfidence(head);
  add('项目','每100克',rate.text,confidence);
  if(energy) add('能量',energy.text,'',confidence);
  const evidence=new Set<string>();
  for(const row of body){
    const name=cleanNutritionName(row.find(c=>c.col===start.col-1)?.text||'');
    if(isStop(name))break;
    if(!knownNutritionName(name) || (energy && /能量|热量/.test(name)))return;
    const cells=row.filter(c=>c.col===start.col || c.col===tail.col)
      .filter(c=>c.text && !/^(未识别|[-—])$/.test(c.text));
    if(cells.length>1 || row.some(c=>c.col>rate.col)) return;
    const q=labelQuantity(cells[0]?.text||'');
    if(q?.unit==='克' && q.value>10 && q.value<=100 && !q.qualifier &&
       /^(蛋白质|脂肪|碳水化合物)$/.test(name)) evidence.add(name);
    if(q?.unit==='克' && q.value>100)return;
    add(name,cells[0]?.text||'',row.find(c=>c.col===rate.col)?.text||'',minimumConfidence(row));
  }
  const digits=start.text.replace(/\D/g,'')+unit[1];
  if(digits==='100' || (digits==='10' && energy && energy.value>400 && evidence.size>=2))return output;
}

/** 保留全部原始列，包括每份/每100克的多个含量列；不把它们拼成一个数。 */
function parseGrid(grid: GridCell[], trustedRegion = false, transposed = false): NutritionTable {
  if (!grid.length) return empty();
  const rowNumbers = [...new Set(grid.map(c => c.row))].sort((a,b)=>a-b);
  const rows = rowNumbers.map(row => grid.filter(c=>c.row===row).sort((a,b)=>a.col-b.col));
  // 横排表：营养项目在第一行，计量基准和百分比各占一行，先交换行列。
  if(!transposed && rows.some(row=>row.filter(c=>knownNutritionName(c.text)).length>=2) &&
      rows.some(row=>row[0]&&nutritionBasis(row[0].text))) {
    return parseGrid(grid.map(c=>({...c,row:c.col,col:c.row})),trustedRegion,true);
  }
  const rawText = rows.map(row=>row.map(c=>c.text).join(' ')).join('\n').slice(0,6000);
  const repaired=repairSplitHeader(rows);
  if(repaired) return {...parseGrid(repaired,true,true),rawText};
  let titled = trustedRegion || grid.some(c=>isTitle(c.text));
  const headerIndex = rows.findIndex(row=>row.some(c=>nutritionBasis(c.text) || isNrvHeader(c.text)));
  // 多层表头（每100克 / 含量 / 单位）按列组合，不能把次级表头当数据。
  const firstData = rows.findIndex((row,index)=>index>headerIndex && row.some(c=>knownNutritionName(c.text)) ||
    (index>headerIndex && row.some(c=>isNutritionLabel(c.text,true)) &&
      row.some(c=>labelQuantity(c.text)||/^[<>≤≥≈~]?\s*(?:\d+(?:\.\d+)?|\.\d+)\s*%?$/.test(c.text))));
  const dataIndex = firstData >= 0 ? firstData : headerIndex+1;
  const headerRows = headerIndex >= 0 ? rows.slice(headerIndex,dataIndex) : [];
  const headerCols = [...new Set(headerRows.flatMap(row=>row.map(c=>c.col)))];
  const headers = headerCols.map(col=>({col,row:0,text:[...new Set(headerRows.flatMap(row=>row
    .filter(c=>c.col===col&&!isTitle(c.text)).map(c=>c.text)).filter(Boolean))].join(' ')}));
  titled ||= headers.some(c=>nutritionBasis(c.text)) && headers.some(c=>/项目|营养素|nutrient/i.test(c.text));
  const data = rows.slice(headerIndex >= 0 ? dataIndex : 0);
  const knownRows = data.filter(row=>row.some(c=>knownNutritionName(c.text)));
  if (!titled && knownRows.length < 2) return empty();
  const nameVotes = new Map<number,number>();
  for(const row of data) for(const c of row) if(knownNutritionName(c.text)) nameVotes.set(c.col,(nameVotes.get(c.col)||0)+1);
  const explicitName = headers.find(c=>/^(项目|營養素|营养素|营养成分|nutrient)$/i.test(c.text));
  const nameCol = explicitName?.col ?? [...nameVotes].sort((a,b)=>b[1]-a[1])[0]?.[0] ?? Math.min(...grid.map(c=>c.col));
  const cols = [...new Set([...headers.filter(c=>c.text).map(c=>c.col),...data.flatMap(row=>row.map(c=>c.col))])]
    .filter(col=>col!==nameCol).sort((a,b)=>a-b);
  if (!cols.length) return empty();
  const labels = cols.map(col=>{
    const head = headers.find(c=>c.col===col)?.text;
    if (head) return head.replace(/^.*[。；！]\s*(?=每\s*\d)/,'');
    const values=data.map(row=>row.find(c=>c.col===col)?.text||'').filter(Boolean);
    return values.length && values.every(s=>/^(?:[<>≤≥]?\s*\d+(?:\.\d+)?\s*%|[-—–])$/.test(s)) ? 'NRV%' : '含量（基准未识别）';
  });
  const basis = labels.map(nutritionBasis).find(Boolean) || nutritionBasis(headerRows.flatMap(row=>row.map(c=>c.text)).join(' '));
  const headerConfidence = minimumConfidence(headerRows.flat().filter(cell => nutritionBasis(cell.text)));
  let amountIndex = labels.findIndex(label=>nutritionBasis(label));
  if(amountIndex<0) amountIndex = labels.findIndex(label=>!isNrvHeader(label));
  if(amountIndex<0) return empty();
  let nrvIndex = labels.findIndex((label,index)=>index>amountIndex && isNrvHeader(label));
  if(nrvIndex<0 && labels.filter(label=>!isNrvHeader(label)).length===1) nrvIndex=labels.findIndex(isNrvHeader);
  // 窄表首两行可能粘连。只拆单位和两组 NRV 都能一一对应的情形。
  if (data.length && cols.length===2 && amountIndex===0 && nrvIndex===1) {
    const first=data[0];
    const cell=(col:number)=>first.filter(c=>c.col===col).map(c=>c.text).join(' ').trim();
    const amounts=cell(cols[0]).match(/^(\d+(?:\.\d+)?\s*(?:千焦|千卡|kJ|kcal))\s*(\d+(?:\.\d+)?\s*(?:克|g))$/i);
    const rates=cell(cols[1]).match(/^(\d+(?:\.\d+)?\s*%)\s*(\d+(?:\.\d+)?\s*%)$/);
    if (amounts && rates && /^(?:能量\s*)?蛋白质$/.test(cell(nameCol)) &&
        !data.slice(1).some(row=>row.some(c=>c.col===nameCol && /能量|热量|蛋白质/.test(c.text)))) {
      const split=(name:string,index:number)=>[name,amounts[index],rates[index]].map((text,i)=>({
        text,col:[nameCol,...cols][i],row:first[0].row,confidence:minimumConfidence(first)
      }));
      data.splice(0,1,split('能量',1),split('蛋白质',2));
    }
  }
  const result: NutritionRow[]=[];
  let incomplete = !basis;
  for(const row of data) {
    const name = cleanNutritionName(row.find(c=>c.col===nameCol)?.text||'');
    if(isStop(name)) break;
    if(!isNutritionLabel(name,titled)) continue;
    const values=cols.map(col=>row.filter(c=>c.col===col).map(c=>c.text).join(' ').trim());
    if(!values.some(s=>labelQuantity(s)||/^[<>≤≥≈~]?\s*\d+(?:\.\d+)?\s*%?$/.test(s)) && !knownNutritionName(name)) continue;
    const quantities=values.map((value,index)=>{
      const explicit=labelQuantity(value);
      const unit=declaredNutritionUnit(name)||declaredNutritionUnit(labels[index]);
      const quantity=explicit || (unit && /^[<>≤≥≈~]?\s*(?:\d+(?:\.\d+)?|\.\d+)$/.test(value)
        ? labelQuantity(`${value}${unit}`) : null);
      if(!quantity)return null;
      const energy=/^(能量|热量|energy|calories)$/i.test(cleanNutritionName(name).replace(/\s*\([^()]+\)$/,''));
      const energyUnit=/^(千焦|千卡|大卡)$/.test(quantity.unit);
      return energy===energyUnit ? quantity : null;
    });
    const quantity=quantities[amountIndex];
    const nrvText=nrvIndex>=0?values[nrvIndex]:'';
    // 百分号可来自明确的NRV%表头；不把普通裸数字认作百分比。
    const nrvMatch=nrvText.match(/^(\d+(?:\.\d+)?)\s*%?$/);
    const nrv=nrvMatch?Number(nrvMatch[1]):null;
    const confidence=minimumConfidence([...row, {confidence: headerConfidence}]);
    const cellConfidences=cols.map(col=>minimumConfidence(row.filter(c=>c.col===col))??null);
    const optionalNrv = /^(糖|反式脂肪(?:酸)?|sugars?|trans fat)$/i.test(name);
    const pending = (confidence!==undefined&&confidence<80) || !quantity || values.some((s,i)=>{
      if (!isNrvHeader(labels[i])) return !quantities[i];
      if (!s && optionalNrv) return false;
      return !/^(?:\d+(?:\.\d+)?\s*%?|[-—–])$/.test(s);
    });
    incomplete ||= pending;
    result.push({name,confidence,cellConfidences,value:quantity?.value??null,unit:quantity?.unit||'',qualifier:quantity?.qualifier||'',nrv,
      displayValue:quantity ? `${quantity.qualifier}${quantity.value}${quantity.unit}` : values[amountIndex]||'未识别',
      displayNrv:nrvText||(optionalNrv?'-':'未识别'), displayCells:values.map((s,i)=>s||(optionalNrv&&isNrvHeader(labels[i])?'-':'未识别')), needsReview:pending});
  }
  return {found:result.length>0,basis,rows:result,rawText,columnLabels:labels,needsReview:incomplete,
    reviewReason:result.some(row=>row.confidence!==undefined&&row.confidence<80)?'部分单元格识别置信度较低，请对照包装核对。':undefined,
    structure:'grid'};
}

export function parseIndexedNutrition(cells: NutritionCell[]): NutritionTable {
  const indexed = cells.filter(c=>Number.isInteger(c.rowTl)&&c.rowTl>=0&&Number.isInteger(c.colTl)&&c.colTl>=0);
  if(indexed.length<2) return empty();
  const grid:GridCell[]=[];
  for(const c of indexed) {
    const parts=c.text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
    const span=Number(c.rowBr)-c.rowTl;
    if(span>1&&span===parts.length) parts.forEach((text,i)=>grid.push({text,row:c.rowTl+i,col:c.colTl,confidence:c.confidence}));
    else grid.push({text:normalizeNutritionText(c.text),row:c.rowTl,col:c.colTl,confidence:c.confidence});
  }
  return {...parseGrid(grid),evidence:'cells'};
}

interface Positioned { polygon:NonNullable<NutritionTextLine["polygon"]>; text:string; confidence?:number; x:number; y:number; height:number; left:number; right:number; top:number; bottom:number }
function median(values:number[]):number {const sorted=values.slice().sort((a,b)=>a-b);return sorted[Math.floor(sorted.length/2)]||0;}

/** 多边形边的中位方向用于消除轻度旋转；行聚类后再从数据推断列。 */
export function positionNutritionLines(lines: NutritionTextLine[]): Positioned[] {
  const valid=lines.filter(l=>l.polygon&&l.polygon.length>=4&&l.polygon.every(p=>Number.isFinite(p.X)&&Number.isFinite(p.Y)));
  const angles=valid.flatMap(l=>{
    const [a,b]=l.polygon!;
    const angle=Math.atan2(b.Y-a.Y,b.X-a.X);
    return Math.hypot(b.X-a.X,b.Y-a.Y)>0?[angle]:[];
  });
  // 以文字框上边的方向为准，要求至少三个框共同支持侧转。
  const side=angles.filter(a=>Math.abs(Math.abs(a)-Math.PI/2)<Math.PI/6);
  const rotation=side.length>=3 && side.length>angles.length*0.7 &&
    side.every(a=>Math.sign(a)===Math.sign(side[0]));
  const angle=median(rotation?side:angles.filter(a=>Math.abs(a)<Math.PI/3)),cos=Math.cos(angle),sin=Math.sin(angle);
  return valid.map(l=>{
    const p=l.polygon!;
    const xs=p.map(p=>p.X*cos+p.Y*sin),ys=p.map(p=>-p.X*sin+p.Y*cos);
    return {polygon:p,text:normalizeNutritionText(l.text),confidence:l.confidence,x:(Math.min(...xs)+Math.max(...xs))/2,
      y:(Math.min(...ys)+Math.max(...ys))/2,height:Math.max(1,Math.max(...ys)-Math.min(...ys)),
      left:Math.min(...xs),right:Math.max(...xs),
      top:Math.min(...ys),bottom:Math.max(...ys)};
  });
}

export function parseGeometricNutrition(lines: NutritionTextLine[]): NutritionTable {
  const boxes=positionNutritionLines(lines);
  if(!boxes.length)return empty();
  const known=boxes.filter(b=>knownNutritionName(b.text));
  if(known.length<2)return empty();
  const typical=median(known.map(b=>b.height));
  const names=known.map(anchor=>known.filter(b=>Math.abs(b.x-anchor.x)<Math.max(typical*5,40)))
    .sort((a,b)=>b.length-a.length)[0];
  if(names.length<2)return empty();
  const nameX=median(names.map(b=>b.x));
  const title=boxes.filter(b=>isTitle(b.text)).sort((a,b)=>Math.abs(a.x-nameX)-Math.abs(b.x-nameX))[0];
  const top=title ? title.y-typical : Math.min(...names.map(b=>b.y))-typical*3;
  const extraNames=boxes.filter(b=>b.y>=Math.min(...names.map(n=>n.y)) && Math.abs(b.x-nameX)<typical*5 &&
    isNutritionLabel(b.text,Boolean(title)) && boxes.some(value=>value.x>b.x+typical &&
      Math.abs(value.y-b.y)<typical && labelQuantity(value.text)));
  const bottom=Math.max(...names.concat(extraNames).map(b=>b.y))+typical;
  const left=Math.min(...names.map(b=>b.x))-typical*4;
  const otherNames=known.filter(b=>b.x>nameX+typical*8);
  const right=otherNames.length ? Math.min(...otherNames.map(b=>b.x))-typical*2 : Infinity;
  const selected=boxes.filter(b=>b.y>=top&&b.y<=bottom&&b.x>=left&&b.x<right&&b.height<typical*2.5&&!isTitle(b.text));
  // 合并表头按文字比例拆分，数值仍只取自实际文字框。
  const sorted=selected.flatMap(b=>{
    const parts=b.text.match(/^(.+?)\s*(NRV\s*%?|%\s*DV)$/i);
    if(!parts || !nutritionBasis(parts[1])) return [b];
    const width=b.right-b.left;
    const split=width*parts[1].length/(parts[1].length+parts[2].length);
    return [{...b,text:parts[1],x:b.x-(width-split)/2},
      {...b,text:parts[2],x:b.x+split/2}];
  }).sort((a,b)=>a.y-b.y||a.x-b.x);
  const ys=names.map(b=>b.y).sort((a,b)=>a-b);
  const gaps=ys.slice(1).map((y,i)=>y-ys[i]).filter(g=>g>typical*0.7);
  const tolerance=Math.max(4,Math.min(typical*0.85,(median(gaps)||typical*1.2)*0.46));
  const groups:Positioned[][]=[];
  for(const b of sorted){
    const last=groups[groups.length-1];
    const distinctNames=last?.some(c=>knownNutritionName(c.text))&&knownNutritionName(b.text);
    if(last&&Math.abs(b.y-median(last.map(c=>c.y)))<=tolerance&&!distinctNames)last.push(b);
    else groups.push([b]);
  }
  const header=groups.find(row=>row.some(c=>nutritionBasis(c.text)||isNrvHeader(c.text)));
  let centers:number[]=[];
  if(header&&header.length>=2) centers=header.map(c=>c.x);
  // 缺失“项目”表头时，名称列由数据本身补充，绝不补数值。
  if(!centers.some(x=>Math.abs(x-nameX)<typical*3))centers.push(nameX);
  // 即便 NRV 表头漏识别，也能从独立的百分比列发现该列。
  const xs=selected.filter(b=>labelQuantity(b.text)||/^\d+(?:\.\d+)?\s*%$/.test(b.text)).map(b=>b.x).sort((a,b)=>a-b);
  for(const x of xs)if(!centers.some(c=>Math.abs(c-x)<typical*2))centers.push(x);
  centers.sort((a,b)=>a-b);
  if(centers.length<2)return empty();
  const grid:GridCell[]=[];
  groups.forEach((row,index)=>{
    // 相邻完整行已包含同名项目时，忽略重叠的孤立重复框。
    if(row.length===1 && knownNutritionName(row[0].text) &&
      [groups[index-1],groups[index+1]].some(adjacent=>adjacent?.some(c=>labelQuantity(c.text)) &&
        adjacent.some(c=>c.text===row[0].text && Math.abs(c.y-row[0].y)<typical))) return;
    const grouped=new Map<number,Positioned[]>();
    const name=row.find(c=>knownNutritionName(c.text));
    for(const b of row){
      if(name && b.right<=name.left && (b.confidence??100)<80 && /^[a-z]$/i.test(b.text))continue;
      let col=0;centers.forEach((x,i)=>{if(Math.abs(x-b.x)<Math.abs(centers[col]-b.x))col=i;});
      const group=grouped.get(col)||[];group.push(b);grouped.set(col,group);
    }
    grouped.forEach((cells,col)=>{
      const text=cells.sort((a,b)=>a.x-b.x).map(c=>c.text).join(' ');
      // 汉字碎片可直接连写；数字仍保留间隔，避免凭空补小数点。
      grid.push({row:index,col,confidence:minimumConfidence(cells),text:text.replace(/([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g,'$1')});
    });
  });
  return {...parseGrid(grid,Boolean(title)),evidence:'geometry'};
}
