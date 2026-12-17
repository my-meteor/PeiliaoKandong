import type { FoodForm } from '../shared/engine/index';

import { readBasis } from '../shared/engine/nutrition-assessment';

type Product = {category?:string;productName?:string;foodForm?:string;formEvidence?:string};
const solid=/(水果干制品|蔬菜干制品|果蔬干制品|水果干|果干|香蕉干|香蕉片|苹果片|芒果干|蔬菜干|冻干水果|果蔬脆|膨化食品|肉制品|肉干|肉脯|肉松|香肠|火腿肠|培根|饼干|薯片|脆片|锅巴|米粉干|面条|馒头|食用盐|奶粉|乳粉|坚果|坚果制品|炒货食品|瓜子|花生米|面包|糕点|蛋糕|巧克力|麦片|硬糖|糖果|米饼|方便面|固体饮料|冲调粉|咖啡粉|奶茶粉|蛋白粉|速溶咖啡粉|燕麦片|米饼干|面粉|粉末)(类)?$/;
const liquid=/(饮料|饮品|果汁|蔬菜汁|纯牛奶|液态乳|鲜牛奶|食用油|植物油|酱油|食醋|矿泉水|饮用水|汽水|茶汤|豆奶|豆浆|乳饮品|牛奶|果蔬汁|气泡水|液体饮料)(类)?$/;
const ambiguous=/(半固体|混合装|组合装|固液混合|冲调后|冲泡后|即食汤|果冻|酸奶|果酱|肉酱|沙拉酱|调味酱|冰淇淋|布丁|粥)(类)?$/;

export function inferForm(text:string,product?:Product) {
  const basis=readBasis(text);
  const unknown={basis,form:'unknown' as FoodForm,conflict:false};
  if(!basis)return unknown;
  const normalize=(s='')=>String(s||'').normalize('NFKC').replace(/\s/g,'');
  const names=[product?.category,product?.productName].map(s=>normalize(s)
    .replace(/\d+(\.\d+)?(克|毫升|g|ml)$/i,'').replace(/\([^()]*味\)$/,''));
  const expected:FoodForm=basis.kind==='volume'?'liquid':'solid';
  const evidence=normalize(product?.formEvidence);
  // 模型必须引用可回查的品名或类别。缺字段的旧识别结果仍按标签判断。
  const hint=evidence.length>=2 && names.some(n=>n.includes(evidence)) ? product?.foodForm : '';
  const hasSolid=names.some(n=>solid.test(n)) || hint==='solid';
  const hasLiquid=names.some(n=>!solid.test(n) && liquid.test(n)) || hint==='liquid';
  const mixed=names.some(n=>ambiguous.test(n)) || /冲调后|冲泡后|固液混合/.test(text) || hint==='mixed';
  if(mixed || (expected==='solid'?hasLiquid:hasSolid))return {...unknown,conflict:true};
  return {basis,form:expected,conflict:false};
}
