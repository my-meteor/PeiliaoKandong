/**
 * 从 OCR 或整段包装文字中提取配料区。
 *
 * 目标：
 * - 优先找到“配料/配料表/原料/成分”标题，只保留标题之后、包装提示之前的内容；
 * - 没有标题时，按行尝试提取像配料的短行，过滤日期、营养信息、贮存条件等；
 * - 返回产品名称等基本信息，供页面单独展示，不参与配料匹配。
 */

export interface IngredientExtraction {
  /** 是否找到明确的配料标题 */
  found: boolean;
  /** 提取后的文字，带“配料：”前缀；没有可提取内容时返回原文 */
  text: string;
  /** 产品名称或品名，可能为空 */
  productInfo: string;
}

const HEADER_WITH_COLON =
  /(配料表|配料及成分|配料成分|配料|原料表|原料|成分表|成分)\s*[:：]/g;
const HEADER_LINE =
  /(?:^|\n)[ \t]*((?:配料表|配料及成分|配料成分|配料|原料表|原料|成分表|成分))[ \t]*(?=\n|$)/g;
const HEADER_INLINE =
  /(配料表|配料及成分|配料成分|配料|原料表|原料)\s+/g;

const STRONG_STOP_MARKERS: readonly string[] = [
  '致敏物质提示',
  '致敏物质',
  '致敏原信息',
  '过敏原信息',
  '致敏原',
  '过敏原',
  '可能含有',
  '净含量',
  '规格',
  '保质期',
  '生产日期',
  '生产批号',
  '贮存条件',
  '储存条件',
  '保存方法',
  '贮藏方法',
  '产品标准号',
  '产品标准代号',
  '执行标准',
  '生产许可证编号',
  '食品生产许可证',
  '温馨提示',
  '注意事项',
  '营养成分表',
  '食用方法',
  '产品类型',
  '产地',
  '制造商',
  '生产商',
  '地址',
  '电话',
  '服务热线',
  '客服',
  '条形码',
  '二维码',
];

const NOISE_LINE =
  /^(温馨提示|注意事项|致敏|过敏|可能含有|净含量|规格|保质期|生产日期|生产批号|贮存|储存|保存方法|贮藏方法|产品标准|执行标准|生产许可证|食品生产许可证|SC|食用方法|营养成分|能量|蛋白质|脂肪|碳水化合物|钠|产品类型|产地|制造商|生产商|地址|电话|服务热线|客服|条形码|二维码|干燥剂|不可食用|请保持|打码|卡牌)/i;

const DATE_LINE = /^\d{4}\s*[-/.年]\s*\d{1,2}/;
const NUMBER_LINE = /^\d+(\.\d+)?\s*(克|g|千克|kg|毫升|ml|千焦|kj|%|％)?$/i;
const QUANTITY_HINT = /(含量说明|净含量|规格|营养成分)/;

interface HeaderHit {
  index: number;
  length: number;
}

function normalize(input: string): string {
  return input.replace(/\r\n?/g, '\n').replace(/[\t\u3000]+/g, ' ').trim();
}

function isFalseHeader(text: string, index: number, header: string): boolean {
  if (header.indexOf('成分') === 0) {
    const before = text.slice(Math.max(0, index - 2), index);
    if (before === '营养' || before === '有效') return true;
  }
  return false;
}

function findHeader(text: string, pattern: RegExp): HeaderHit | null {
  pattern.lastIndex = 0;
  let match = pattern.exec(text);
  while (match) {
    const header = match[1];
    const index = match.index + match[0].indexOf(header);
    if (!isFalseHeader(text, index, header)) {
      return { index, length: header.length };
    }
    if (pattern.lastIndex === match.index) pattern.lastIndex += 1;
    match = pattern.exec(text);
  }
  return null;
}

function earliestMarkerIndex(text: string): number {
  let earliest = -1;
  for (const marker of STRONG_STOP_MARKERS) {
    const index = text.indexOf(marker);
    if (index >= 0 && (earliest < 0 || index < earliest)) earliest = index;
  }
  return earliest;
}

function joinItems(lines: string[]): string {
  const parts: string[] = [];
  for (const line of lines) {
    const cleaned = line.replace(/^[、,，;；\s]+|[、,，;；\s]+$/g, '');
    if (cleaned) parts.push(cleaned);
  }
  return parts
    .join('、')
    .replace(/、{2,}/g, '、')
    .replace(/^、+|、+$/g, '')
    .trim();
}

function collectContent(rest: string): string {
  const lines = rest
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const kept: string[] = [];

  for (const line of lines) {
    // “碳酸氢\n钠）”中的钠仍属配料，不能作为营养表起点。
    const prev=kept[kept.length-1];
    const continued=prev && /[(（][^()（）]*[^、,，;；\s]$/.test(prev) && /^[一-龥]{1,4}[）)]/.test(line);
    if (!continued && (NOISE_LINE.test(line) || DATE_LINE.test(line))) break;

    const cut = earliestMarkerIndex(line);
    if (cut >= 0) {
      const head = line.slice(0, cut).trim();
      if (head && continued) kept[kept.length-1]+=head;
      else if (head) kept.push(head);
      break;
    }
    if(continued) kept[kept.length-1]+=line;
    else kept.push(line);
  }

  return joinItems(kept);
}

function extractProductInfo(text: string, headerIndex: number | null): string {
  const before = headerIndex !== null ? text.slice(0, headerIndex) : '';
  const named = before.match(/(?:产品名称|品名|产品名)\s*[:：]\s*([^\n]+)/);
  if (named) return named[1].trim();

  const lines = before
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  if (lines.length === 0) return '';

  const first = lines[0];
  if (
    first.length <= 20 &&
    !NOISE_LINE.test(first) &&
    !DATE_LINE.test(first) &&
    !NUMBER_LINE.test(first)
  ) {
    return first;
  }
  return '';
}

function guessIngredientLines(text: string): {
  items: string[];
  productInfo: string;
} {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const items: string[] = [];
  let productInfo = '';
  let started = false;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];

    if (
      NOISE_LINE.test(line) ||
      DATE_LINE.test(line) ||
      NUMBER_LINE.test(line) ||
      QUANTITY_HINT.test(line)
    ) {
      if (started) break;
      continue;
    }

    if (line.length > 30 && !/[、,，;；]/.test(line)) {
      if (started) break;
      continue;
    }

    if (
      !started &&
      index === 0 &&
      lines.length > 1 &&
      /^(含量说明|净含量|规格|产品类型)/.test(lines[1] || '')
    ) {
      productInfo = line;
      continue;
    }

    items.push(line);
    started = true;
  }

  return { items, productInfo };
}

export function extractIngredientSection(input: string): IngredientExtraction {
  const text = normalize(input);
  if (text === '') {
    return { found: false, text: '', productInfo: '' };
  }

  const header =
    findHeader(text, HEADER_WITH_COLON) ||
    findHeader(text, HEADER_LINE) ||
    findHeader(text, HEADER_INLINE);

  if (header) {
    const rest = text
      .slice(header.index + header.length)
      .replace(/^\s*[:：]?\s*/, '');
    const content = collectContent(rest);
    const productInfo = extractProductInfo(text, header.index);

    if (content) {
      return { found: true, text: `配料：${content}`, productInfo };
    }
  }

  const guessed = guessIngredientLines(text);
  if (guessed.items.length > 0) {
    const content = joinItems(guessed.items);
    if (content) {
      return {
        found: false,
        text: `配料：${content}`,
        productInfo: guessed.productInfo,
      };
    }
  }

  return { found: false, text, productInfo: '' };
}
