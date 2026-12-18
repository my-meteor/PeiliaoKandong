import { ingredients } from '../data/library.js';
import { normalizeName } from '../shared/engine/index';
import type { IngredientNode } from '../shared/engine/types';

// 八类名称筛查外单独提示芝麻和软体动物，不能用于排除过敏风险。
const aliases=new Map<string,string>();
for(const item of ingredients) if(item.status==='approved'){
  for(const alias of item.aliases||[]) aliases.set(normalizeName(alias),item.standardName);
}
const rules: [string,RegExp][] = [
  ['含麸质谷物',/莜麦|小麦|黑麦|大麦|燕麦|斯佩耳特|斯佩尔特|青稞|麸质|麩質|麦麸|面筋|谷朊粉|^(?:高筋|低筋|中筋|全麦|精制|普通)?面粉$|全麦粉/],
  ['甲壳类',/虾(?!青素)|蟹(?!味菇)|磷虾/],
  ['鱼类',/大西洋鲑|鱼(?!香|腥草|胶粉)|鳕肝油|金枪魚|鲑肉|鲣节|木鱼花/],
  ['蛋类',/鸡蛋|鸭蛋|鹅蛋|鹌鹑蛋|鲜蛋|卵白|卵清蛋白|鸡卵|全蛋|蛋黄|蛋清|^(?:蛋|蛋液|蛋粉|蛋白|蛋白粉)$/],
  ['花生',/花生(?!四烯酸)|落花生/],
  ['大豆',/大豆|黄豆|黑大豆|豆腐|豆浆|豆乳|豆豉|毛豆|豆油|黄豆粉|豆奶|腐竹|豆干|腐乳|纳豆|味噌/],
  ['乳类',/巴氏杀菌乳|灭菌乳|复原乳|发酵乳|酪乳|牛乳|羊乳|生乳|牛奶|羊奶|奶粉|乳粉|乳清|乳蛋白|酪蛋白|酪朊|乳铁蛋白|乳酪|乳固体|乳固形物|乳糖(?!醇|酶|苷)|乳脂|奶油|黄油|奶酪|干酪|炼乳|炼奶|酸奶|酸乳|乳制品|^(乳|奶|乳固体|乳酪)$/],
  ['坚果',/山核桃|松籽|核桃|胡桃|扁桃仁|巴旦木|杏仁|腰果|榛子|榛仁|开心果|松子|松仁|碧根果|夏威夷果|澳洲坚果|巴西坚果|板栗|坚果/],
  ['软体动物',/鱿鱼|章鱼|墨鱼|鲍鱼(?!果)|蚝油|牡蛎|扇贝|干贝|贻贝|蛤蜊|花蛤/],
  ['芝麻',/芝麻|^香油$/],
];

export function groupsFor(name:string) {
  const s=(aliases.get(normalizeName(name)) || name).replace(/\s/g,'');
  if (/^(?:不含|无添加|未添加|可能含|不添加|无麸质|无麩質)|风味香精|味香精/.test(s)) return '';
  return rules.filter(([group,re])=>{
    if(group==='蛋类' && /^(?:植物|豌豆|大豆|乳清|复合)?蛋白粉$/.test(s)) return false;
    if(group==='鱼类' && /蒸鱼豉油|鱿鱼|鲍鱼|墨鱼|章鱼|木鱼花香精/.test(s)) return false;
    if(group==='大豆' && /土豆|绿豆|豌豆|蚕豆|红豆/.test(s) && !/大豆|黄豆/.test(s)) return false;
    if(group==='乳类' && /植物奶油|植脂奶油|人造黄油|可可黄油|半乳糖|椰奶粉|椰乳粉|豆奶粉|豆乳粉|燕麦奶粉/.test(s)) return false;
    return re.test(s);
  }).map(([group])=>group).join('、');
}

const notice=/(?:致敏物质|致敏原|过敏原|过敏提示|可能含|本生产线|本生产设备|同一生产线|同一条生产线|同一车间|本产品含有)[^\n。；;]*/g;
export function packagingNotice(raw:string,declared?:string) {
  const text=declared?.trim();
  // 包装声明可能跨行，只连接以列举标点结束且下行仍是致敏原的片段。
  const joined=raw.replace(/([、，,])[ \t]*\r?\n\s*(?=(?:蛋|鸡蛋|乳|牛奶|奶|麸质|含麸质|小麦|谷物|大豆|花生|鱼|坚果|虾|甲壳|芝麻|及其制品))/g,'$1');
  const lines=joined.match(notice)||[];
  if(text && !/^(无|未知|未标注|未识别|无信息|不详|[-—]+)$/.test(text)){
    const key=(s:string)=>s.replace(/[\s:：、,，]/g,'');
    const parts=text.split(/[；;]/).filter(Boolean);
    for(const line of lines){
      if(parts.some(p=>key(p).includes(key(line)))) continue;
      const shorter=parts.findIndex(p=>key(line).includes(key(p)));
      if(shorter>=0) parts[shorter]=line;
      else parts.push(line);
    }
    return parts.join('；');
  }
  return lines.join('；');
}

export function allergenView(nodes:IngredientNode[],text:string,statement:string|undefined,
  checks:{name:string;alternative:string}[]) {
  const boundary=text.search(notice);
  const visible=new Set<string>();
  const names=new Map<string,string>();
  for(const node of nodes) {
    if(boundary>=0 && node.start>=boundary) continue;
    visible.add(node.name);
    const groups=groupsFor(node.name);
    if(groups) names.set(node.name,groups);
  }
  const hits=Array.from(names,([name,groups])=>({name,groups,
    uncertain:checks.some(c=>c.name===name)||nodes.some(n=>n.name===name&&n.needsReview)}));
  for(const {name,alternative} of checks) {
    if(!visible.has(name)) continue;
    const groups=groupsFor(alternative);
    if(groups && !names.has(alternative) && names.get(name)!==groups)
      hits.push({name:alternative,groups,uncertain:true});
  }
  return {hits,statement:packagingNotice(text,statement)};
}
