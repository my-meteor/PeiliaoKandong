import type { FoodForm } from '../shared/engine/index';

type Product = {category?:string;productName?:string};
const solid=/(水果干制品|蔬菜干制品|果蔬干制品|水果干|果干|香蕉干|香蕉片|苹果片|芒果干|蔬菜干|冻干水果|果蔬脆|膨化食品|肉制品|肉干|肉脯|肉松|香肠|火腿肠|培根|饼干|薯片|脆片|锅巴|米粉干|面条|馒头|食用盐|奶粉|乳粉|坚果|坚果制品|炒货食品|瓜子|花生米|面包|糕点|蛋糕|巧克力|麦片|硬糖|糖果|米饼|方便面|固体饮料)(类)?$/;
const liquid=/(饮料|饮品|果汁|蔬菜汁|纯牛奶|液态乳|鲜牛奶|食用油|植物油|酱油|食醋|矿泉水|饮用水|汽水|茶汤|豆奶|豆浆)(类)?$/;
const ambiguous=/(半固体|混合装|组合装|固液混合|冲调后|冲泡后|即食汤|果冻|酸奶|果酱|肉酱|沙拉酱|调味酱|冰淇淋|布丁|粥)(类)?$/;

export function inferForm(basis:string,product?:Product):{form:FoodForm;conflict:boolean}{
  const match=/^(?:每)?(?:份\()?(\d+(?:\.\d+)?)(毫升|ml|千克|kg|克|g)\)?$/i.exec(
    basis.normalize('NFKC').replace(/\s/g,''));
  const unknown={form:'unknown' as const,conflict:false};
  if(!match || +match[1]<=0) return unknown;
  const volume=/^(毫升|ml)$/i.test(match[2]);
  const names=[product?.category,product?.productName].map(s=>String(s||'').normalize('NFKC')
    .replace(/\s/g,'').replace(/\([^()]*味\)$/,'').replace(/\d+(\.\d+)?(克|毫升|g|ml)$/i,''));
  const hasSolid=names.some(s=>solid.test(s));
  const hasLiquid=names.some(s=>!solid.test(s) && liquid.test(s));
  if(names.some(s=>ambiguous.test(s)) || (volume?hasSolid:hasLiquid)) return {...unknown,conflict:true};
  return {form:volume?'liquid':hasSolid?'solid':'unknown',conflict:false};
}
