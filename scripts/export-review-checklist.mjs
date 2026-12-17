import fs from 'node:fs';
import path from 'node:path';
import { loadLibrary, root } from './lib/library.mjs';

const { ingredients, sources, meta } = loadLibrary();
const sourceById = new Map(sources.map((source) => [source.id, source]));

function sourceTitles(item, separator) {
  const refs = item.sourceRefs || [];
  if (refs.length === 0) {
    return '缺失';
  }
  return refs
    .map((ref) => (sourceById.get(ref.sourceId) || { title: `缺失来源(${ref.sourceId})` }).title)
    .join(separator);
}

function sourceSections(item, separator) {
  const refs = item.sourceRefs || [];
  if (refs.length === 0) {
    return '缺失';
  }
  return refs.map((ref) => ref.section || '缺失章节').join(separator);
}

const lines = [
  '# 解释库审阅清单',
  '',
  `- 库版本：${meta.version}`,
  `- 更新时间：${meta.updatedAt}`,
  `- 覆盖范围：${meta.coverage}`,
  `- 未覆盖：${meta.excluded}`,
  `- 审核口径：${meta.reviewPolicy}`,
  `- 条目数：${ingredients.length}（approved ${meta.approved}，draft ${meta.draft}）`,
  '',
  '## 条目总览',
  '',
  '| 序号 | 标准名称 | 类别 | 状态 | 来源 | 对应章节 | 版本 | 更新时间 |',
  '| --- | --- | --- | --- | --- | --- | --- | --- |',
];

ingredients.forEach((item, index) => {
  lines.push(
    `| ${index + 1} | ${item.standardName} | ${item.category} | ${item.status} | ${sourceTitles(item, '<br>')} | ${sourceSections(item, '<br>')} | ${item.version} | ${item.updatedAt} |`,
  );
});

lines.push('', '## 解释文本逐条核对', '', '核对方法：逐条阅读解释文本，点开对应来源，确认文本描述与来源章节一致；发现不一致时改回 draft 并标注原因。', '');

ingredients.forEach((item, index) => {
  lines.push(
    `### ${index + 1}. ${item.standardName}（${item.status}，v${item.version}）`,
    '',
    `- 别名：${(item.aliases || []).join('、') || '无'}`,
    `- 通俗解释：${item.plainExplanation}`,
    `- 常见用途：${item.commonUses}`,
    `- 适用条件：${item.conditions}`,
    `- 来源：${sourceTitles(item, '；')}`,
    `- 对应章节：${sourceSections(item, '；')}`,
    `- 审核方式：${item.reviewMethod}`,
    `- 更新时间：${item.updatedAt}`,
    '',
  );
});

lines.push('## 来源登记', '', '| 编号 | 标题 | 发布机构 | 发布日期 | 实施日期 | 网址 |', '| --- | --- | --- | --- | --- | --- |');
for (const source of sources) {
  lines.push(
    `| ${source.id} | ${source.title} | ${source.issuer} | ${source.publishedAt} | ${source.effectiveAt || '—'} | [打开](${source.url}) |`,
  );
}

lines.push('', '> 本清单由 `npm run export:checklist` 生成，用于人工逐条核对解释文本、来源与版本是否一致。', '');

const outputPath = path.join(root, 'docs/解释库审阅清单.md');
fs.writeFileSync(outputPath, lines.join('\n'), 'utf8');
console.log(`已导出 ${ingredients.length} 条到 ${path.relative(root, outputPath)}`);
