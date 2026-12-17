import type { IngredientNode } from '../shared/engine/types';

// GB 7718—2011 4.4.3.1 的八类提示，按名称筛查，不能用于排除过敏风险。
const rules: [string,RegExp][] = [
  ['含麸质谷物',/小麦|黑麦|大麦|燕麦|斯佩耳特|麦麸|面筋|谷朊粉|^(?:高筋|低筋|中筋|全麦|精制|普通)?面粉$|全麦粉/],
  ['甲壳类',/虾(?!青素)|蟹(?!味菇)|磷虾/],
  ['鱼类',/鱼(?!香|腥草|胶粉)|鳕肝油|金枪魚/],
  ['蛋类',/鸡蛋|鸭蛋|鹅蛋|鹌鹑蛋|鲜蛋|全蛋|蛋黄|蛋清|^(?:蛋|蛋液|蛋粉|蛋白|蛋白粉)$/],
  ['花生',/花生(?!四烯酸)|落花生/],
  ['大豆',/大豆|黄豆|黑大豆|豆腐|豆浆|豆乳|豆豉|毛豆|豆油|黄豆粉/],
  ['乳类',/牛乳|羊乳|生乳|牛奶|羊奶|奶粉|乳粉|乳清|乳蛋白|酪蛋白|乳糖(?!醇)|乳脂|奶油|黄油|奶酪|干酪|炼乳|炼奶|酸奶|酸乳|乳制品|^(乳|奶|乳固体|乳酪)$/],
  ['坚果',/核桃|胡桃|扁桃仁|巴旦木|杏仁|腰果|榛子|榛仁|开心果|松子|松仁|碧根果|夏威夷果|澳洲坚果|巴西坚果|板栗|坚果/],
];

export function groupsFor(name:string) {
  const s=name.replace(/\s/g,'');
  if (/^(?:不含|无添加|未添加|可能含|不添加)|风味香精|味香精/.test(s)) return '';
  return rules.filter(([group,re])=>{
    if(group==='蛋类' && /^(?:植物|豌豆|大豆|乳清|复合)?蛋白粉$/.test(s)) return false;
    if(group==='鱼类' && /鱿鱼|鲍鱼|墨鱼|章鱼|木鱼花香精/.test(s)) return false;
    if(group==='大豆' && /土豆|绿豆|豌豆|蚕豆|红豆/.test(s) && !/大豆|黄豆/.test(s)) return false;
    if(group==='乳类' && /植物奶油|植脂奶油|人造黄油|可可黄油|半乳糖|椰奶粉|椰乳粉|豆奶粉|豆乳粉|燕麦奶粉/.test(s)) return false;
    return re.test(s);
  }).map(([group])=>group).join('、');
}

const notice=/(?:致敏物质|致敏原|过敏原|过敏提示|可能含有|可能含微量|本生产线|本生产设备|同一生产线|本产品含有)[^\n。；;]*/g;
export function packagingNotice(raw:string,declared?:string) {
  const text=declared?.trim();
  if(text && !/^(无|未知|未标注|未识别|无信息|不详|[-—]+)$/.test(text)) return text;
  return (raw.match(notice)||[]).join('；');
}

export function allergenView(nodes:IngredientNode[],text:string,statement:string|undefined,
  checks:{name:string;alternative:string}[]) {
  const boundary=text.search(notice);
  const names=new Map<string,string>();
  for(const node of nodes) {
    if(boundary>=0 && node.start>=boundary) continue;
    const groups=groupsFor(node.name);
    if(groups) names.set(node.name,groups);
  }
  const hits=Array.from(names,([name,groups])=>({name,groups,
    uncertain:checks.some(c=>c.name===name)||nodes.some(n=>n.name===name&&n.needsReview)}));
  for(const {alternative} of checks) {
    const groups=groupsFor(alternative);
    if(groups && !names.has(alternative)) hits.push({name:alternative,groups,uncertain:true});
  }
  return {hits,statement:packagingNotice(text,statement)};
}
