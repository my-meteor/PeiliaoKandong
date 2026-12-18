import { IS_LOCAL_MODE } from '../config/env';
import type { NodeMatch } from '../shared/engine/types';
import { normalizeName } from '../shared/engine/index';
import { requestCloudAnalysis } from './cloud-analysis';
import { createRequestId, missingExplanations } from './local-analysis';
import type { AnalysisPayload } from './local-analysis';

// 保留本地任务、解析树和营养数据。只为没有可用解读的名称查询一次云库。
export async function supplementIngredients(payload:AnalysisPayload):Promise<AnalysisPayload>{
  if(IS_LOCAL_MODE) return payload;
  const missing=missingExplanations(payload);
  if(!missing.length) return payload;
  const names=[...new Set(missing.map(m=>m.name))];
  try {
    const response=await requestCloudAnalysis(names.join('、'),createRequestId(),2500);
    if(!response.ok) return payload;
    return mergeSupplement(payload,response.analysis.match.matches,missing);
  }catch{
    // 云库超时、旧版本响应异常时，原有本地结果仍可用。
    return payload;
  }
}

// 用户改名后仅复用名称仍相同的解释，不沿用旧节点坐标。
export function mergeSupplement(payload:AnalysisPayload,remote:NodeMatch[],missing=missingExplanations(payload)){
  let count=0;
  const matches=payload.match.matches.map(m=>{
    if(!missing.includes(m)) return m;
    const hits=remote.filter(r=>r.status==='matched' && !r.needsReview &&
      normalizeName(r.name)===m.normalizedName);
    const hit=hits[0], entry=hit?.entry;
    if(hits.length!==1 || !entry || entry.status!=='approved' ||
        !entry.plainExplanation.trim() || typeof entry.commonUses!=='string' ||
        !Array.isArray(entry.sourceRefs) || !entry.sourceRefs.length ||
        !entry.sourceRefs.every(ref=>ref?.sourceId && ref.section) ||
        ![entry.standardName,...entry.aliases].some(term=>normalizeName(term)===m.normalizedName)) return m;
    count++;
    return {...m,status:hit.status,method:hit.method,matchedAlias:hit.matchedAlias,entry,candidates:[],message:''};
  });
  if(!count) return payload;
  const summary={...payload.match.summary};
  summary.matchedCount+=count;
  summary.notFoundCount-=count;
  const overview='已匹配 '+summary.matchedCount+' 项，未收录 '+summary.notFoundCount+' 项。';
  return {...payload,match:{...payload.match,matches,summary,overview}};
}
