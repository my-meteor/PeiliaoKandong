import {
  NUTRITION_LABELS, nutritionBasis, knownNutritionName, cleanNutritionName,
  declaredNutritionUnit, isNrvHeader, labelQuantity,
} from './nutrition-schema';
import { parseIndexedNutrition, parseGeometricNutrition } from './nutrition-layout';
/**
 * 从 OCR 文字中提取营养成分表。
 *
 * 只负责识别和展示，不做健康分级。OCR 表格可能错行，
 * 能解析多少展示多少；完全解析不了时返回原文，交给结果页展示。
 */

export interface NutritionRow {
  userConfirmed?: boolean;
  checkReason?: string;
  previewOnly?: boolean;
  confidence?: number;
  cellConfidences?: Array<number | null>;
  name: string;
  value: number | null;
  qualifier?: string;
  displayCells?: string[];
  needsReview?: boolean;
  unit: string;
  nrv: number | null;
  displayValue: string;
  displayNrv: string;
}

export interface NutritionTable {
  modelChecked?: boolean;
  evidence?: 'cells' | 'geometry' | 'text';
  found: boolean;
  basis: string;
  rows: NutritionRow[];
  rawText: string;
  columnLabels?: string[];
  needsReview?: boolean;
  reviewReason?: string;
  localizedConflict?: boolean;
  structure?: 'grid';
}

export interface NutritionCell {
  confidence?: number;
  text: string;
  rowTl: number;
  colTl: number;
  rowBr?: number;
  colBr?: number;
  polygon?: NutritionPolygonPoint[];
}

export interface NutritionTableDetection {
  cells: NutritionCell[];
}

export interface NutritionPolygonPoint {
  X: number;
  Y: number;
}

export interface NutritionTextLine {
  confidence?: number;
  text: string;
  polygon?: NutritionPolygonPoint[];
}

const NUTRIENT_NAMES = NUTRITION_LABELS;
const NAME_PATTERN = new RegExp('(' + NUTRIENT_NAMES.join('|') + ')', 'gi');
const NAME_GROUPS: string[][] = NUTRITION_LABELS.map(name => [name]);

function normalizeText(input: string): string {
  return input
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[\uFF01-\uFF5E]/g, (char) =>
      String.fromCharCode(char.charCodeAt(0) - 0xfee0),
    )
    .replace(/[．]/g, '.')
    .replace(/[／]/g, '/')
    .replace(/([\u4e00-\u9fa5])[ \t]+(?=[\u4e00-\u9fa5])/g, '$1');
}

function normalizeUnit(raw: string): string {
  const unit = raw.toLowerCase();
  if (unit === 'kj' || raw === '千焦') return '千焦';
  if (unit === 'kcal' || raw === '千卡' || raw === '大卡') return '千卡';
  if (unit === 'g' || raw === '克') return '克';
  if (unit === 'mg' || raw === '毫克') return '毫克';
  if (/^(?:[μµu]g|mcg)$/i.test(raw) || raw === '微克') return '微克';
  return raw;
}

function unitFromToken(token: string): string | null {
  const cleaned = token.replace(/[（(].*$/, '').trim();
  if (/^(千焦|kj)$/i.test(cleaned)) return '千焦';
  if (/^(千卡|kcal|大卡)$/i.test(cleaned)) return '千卡';
  if (/^(毫克|mg)$/i.test(cleaned)) return '毫克';
  if (/^(克|g)$/i.test(cleaned)) return '克';
  return null;
}

function formatNumber(value: number): string {
  return String(value);
}

function findBasis(section: string): string { return nutritionBasis(section); }

function matchName(line: string): string | null {
  const cleaned = line.replace(/^[—\-–一\s]+/, '');
  for (const aliases of NAME_GROUPS) {
    for (const alias of aliases) {
      if (cleaned.toLowerCase().indexOf(alias.toLowerCase()) === 0 &&
          /^(?:$|[\s:：0-9(（<>≤≥])/.test(cleaned.slice(alias.length))) return alias;
    }
  }
  return null;
}

function buildRow(
  name: string,
  values: Array<{ value: number; unit: string }>,
  nrv: number | null,
): NutritionRow | null {
  if (values.length === 0) return null;
  const energy = /^(能量|热量|energy|calories)$/i.test(name);
  if (values.some((item) => !Number.isFinite(item.value) || item.value < 0) ||
      (nrv !== null && (!Number.isFinite(nrv) || nrv < 0))) return null;
  if (values.some((item) => energy
    ? !['千焦', '千卡'].includes(item.unit)
    : !['克', '毫克', '微克', 'IU', '国际单位'].includes(item.unit))) return null;
  // 多个含量只允许明确的能量双单位，不能静默取第一个数值。
  if (values.length > 1 && !(energy && values.length === 2 &&
      values.some((item) => item.unit === '千焦') &&
      values.some((item) => item.unit === '千卡'))) return null;

  let primary = values[0];
  let secondary: { value: number; unit: string } | null = null;
  if (energy) {
    const kilojoule = values.find((item) => item.unit === '千焦');
    const kilocalorie = values.find((item) => item.unit === '千卡');
    if (kilojoule && kilocalorie) {
      primary = kilojoule;
      secondary = kilocalorie;
    }
  }

  const displayValue = secondary
    ? `${formatNumber(primary.value)}${primary.unit}（约${formatNumber(
        secondary.value,
      )}${secondary.unit}）`
    : `${formatNumber(primary.value)}${primary.unit}`;

  return {
    name,
    value: primary.value,
    unit: primary.unit,
    nrv,
    displayValue,
    displayNrv: nrv === null ? '-' : `${formatNumber(nrv)}%`,
  };
}

function parseLine(input: string): NutritionRow | null {
  const line = normalizeText(input).replace(/^[—–一\s-]+/,'');
  const name = matchName(line);
  if (!name) return null;
  const rest = line.slice(name.length);
  if (/[-−]\s*[0-9]/.test(rest)) return null;
  const pattern = /([<>≤≥≈~]?)\s*([0-9]+(?:\.[0-9]+)?|\.[0-9]+)\s*(千焦|千卡|大卡|毫克|微克|克|kcal|kj|mg|mcg|[μµu]g|g|IU|国际单位)(?:[\s·-]*(RAE|RE|NE|DFE|[αa]?[\s-]*TE))?/gi;
  const matches = [...rest.matchAll(pattern)];
  const values = matches.map(match => ({ value:Number(match[2]), unit:normalizeUnit(match[3]) }));
  const remainder = rest.replace(pattern, '').replace(/[0-9]+(?:\.[0-9]+)?\s*%/g,'');
  if (/[0-9<>≤≥≈~]/.test(remainder)) return null;
  const percentages = [...rest.matchAll(/([0-9]+(?:\.[0-9]+)?)\s*%/g)];
  if (percentages.length > 1) return null;
  const row = buildRow(name, values, percentages[0] ? Number(percentages[0][1]) : null);
  if (!row) return null;
  row.qualifier = matches[0]?.[1] || '';
  if (matches.length === 1 && (row.qualifier || matches[0][4])) {
    row.displayValue = matches[0][0].replace(/\s+/g,'');
    row.unit += matches[0][4] || '';
  }
  return row;
}

function parseTokens(tokens: string[]): NutritionRow[] {
  const rows: NutritionRow[] = [];
  for(let index=0; index<tokens.length; index++) {
    const name = matchName(tokens[index]);
    if(!name) continue;
    const parts = [tokens[index]];
    let cursor=index+1;
    while(cursor<tokens.length && !matchName(tokens[cursor]) && cursor<=index+16) parts.push(tokens[cursor++]);
    const row=parseLine(parts.join(' '));
    if(row) rows.push(row);
    index=cursor-1;
  }
  return rows;
}

function rawSection(lines: string[]): string {
  const text = lines
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .slice(0, 80)
    .join('\n');
  return text.length > 3000 ? `${text.slice(0, 3000)}…` : text;
}

export function parseNutritionTable(text: string): NutritionTable {
  const normalized = normalizeText(text);
  const header = normalized.match(
    /营养\s*成?\s*分\s*表?|營養\s*成?\s*分\s*表?|nutrition\s*(?:facts|information)/i,
  );
  let section = '';

  if (header && header.index !== undefined) {
    const candidate = normalized.slice(header.index + header[0].length);
    if (
      header[0].indexOf('表') >= 0 || /nutrition/i.test(header[0]) ||
      /项目|每\s*(?:[0-9]|份)|NRV\s*%/i.test(candidate.slice(0, 160))
    ) {
      section = candidate;
    }
  }

  if (section === '') {
    const nrv = normalized.match(/NRV\s*%/i);
    if (!nrv || nrv.index === undefined) {
      return { found: false, basis: '', rows: [], rawText: '' };
    }
    section = normalized.slice(Math.max(0, nrv.index - 120));
  }

  const basis = findBasis(section);
  const lines = section.split('\n').slice(0, 80);
  const tableText = lines.join('\n');
  const rawText = rawSection(lines);

  const rows: NutritionRow[] = [];
  const seen = new Set<string>();

  const splitLines = tableText
    .replace(NAME_PATTERN, '\n$1')
    .split('\n')
    .map((line) => line.replace(/^[—\-–一\s]+/, '').trim())
    .filter((line) => line !== '');

  for (const line of splitLines) {
    const row = parseLine(line);
    if (!row || seen.has(row.name)) continue;
    seen.add(row.name);
    rows.push(row);
  }

  const tokens = tableText.split(/[\s\n]+/).filter((token) => token !== '');
  for (const row of parseTokens(tokens)) {
    const existing = rows.find((item) => item.name === row.name);
    if (existing) {
      if (existing.nrv === null && row.nrv !== null) {
        existing.nrv = row.nrv;
        existing.displayNrv = row.displayNrv;
      }
      continue;
    }
    seen.add(row.name);
    rows.push(row);
  }

  return {
    found: rows.length > 0,
    basis,
    rows,
    rawText,
  };
}

function cellBox(cell: NutritionTextLine): {
  row: number;
  col: number;
  maxX: number;
  centerX: number;
  height: number;
} | null {
  const points = Array.isArray(cell.polygon) ? cell.polygon : [];
  if (points.length < 3) return null;

  const xs: number[] = [];
  const ys: number[] = [];
  for (const point of points) {
    const x = Number(point && point.X);
    const y = Number(point && point.Y);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      xs.push(x);
      ys.push(y);
    }
  }
  if (xs.length < 3 || ys.length < 3) return null;

  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  return {
    row: (minY + maxY) / 2,
    col: minX,
    maxX,
    centerX: (minX + maxX) / 2,
    height: Math.max(1, maxY - minY),
  };
}

function groupCellRows(cells: NutritionCell[]): string[] {
  const source = (cells || []).filter(
    (cell) => String(cell.text || '').trim() !== '',
  );
  if (source.length === 0) return [];

  // 表格接口的行列索引可能是 -1（没有结构），这时改用单元格多边形坐标
  const useIndex = source.some(
    (cell) =>
      Number.isFinite(cell.rowTl) &&
      Number.isFinite(cell.colTl) &&
      cell.rowTl >= 0 &&
      cell.colTl >= 0,
  );

  const items: Array<{
    cell: NutritionCell;
    row: number;
    col: number;
    height: number;
  }> = [];

  for (const cell of source) {
    if (useIndex) {
      // 混用行索引和像素坐标会错行，索引模式下跳过合并单元格
      if (!(cell.rowTl >= 0 && cell.colTl >= 0)) continue;
      items.push({
        cell,
        row: Number(cell.rowTl),
        col: Number(cell.colTl),
        height:
          Number.isFinite(cell.rowBr) && Number.isFinite(cell.rowTl)
            ? Math.max(0, Number(cell.rowBr) - Number(cell.rowTl))
            : 0,
      });
      continue;
    }

    const box = cellBox(cell);
    if (box) {
      items.push({ cell, row: box.row, col: box.col, height: box.height });
    }
  }

  if (items.length === 0) return [];
  items.sort((a, b) => a.row - b.row || a.col - b.col);

  // 同一行的单元格坐标可能有几像素偏差，按容差聚成一行
  const heights = items
    .map((item) => item.height)
    .filter((height) => height > 0)
    .sort((a, b) => a - b);
  const medianHeight =
    heights.length > 0 ? heights[Math.floor(heights.length / 2)] : 0;
  // 拿不到单元格高度时按精确坐标分组，避免把相邻行合并
  const tolerance = useIndex ? 0 :
    medianHeight > 0 ? Math.max(6, Math.min(medianHeight * 0.6, 24)) : 0;

  const rows: Array<{ row: number; items: typeof items }> = [];
  for (const item of items) {
    const last = rows[rows.length - 1];
    if (last && Math.abs(item.row - last.row) <= tolerance) {
      last.items.push(item);
    } else {
      rows.push({ row: item.row, items: [item] });
    }
  }

  return rows
    .map(({ items: list }) =>
      list
        .slice()
        .sort((a, b) => a.col - b.col)
        .map((item) => String(item.cell.text || '').trim())
        .join(' '),
    )
    .filter((line) => line !== '');
}

function buildNutritionTable(rowTexts: string[]): NutritionTable {
  if (rowTexts.length === 0) {
    return { found: false, basis: '', rows: [], rawText: '' };
  }

  let headerIndex = -1;
  for (let index = 0; index < rowTexts.length; index += 1) {
    if (/项目|NRV\s*%/i.test(rowTexts[index])) {
      headerIndex = index;
      break;
    }
  }

  const basis = findBasis(rowTexts.join('\n'));
  const rows: NutritionRow[] = [];
  const seen = new Set<string>();
  const dataRows =
    headerIndex >= 0 ? rowTexts.slice(headerIndex + 1) : rowTexts.slice();

  for (const line of dataRows) {
    // 文字识别常把数值拆成两段，先按相邻关系还原，再整体解析
    const tokens = normalizeText(line)
      .split(/\s+/)
      .filter((token) => token !== '');
    const mergedTokens = mergeValueFragments(tokens);
    const normalizedLine = mergedTokens.join(' ');

    const row = parseLine(normalizedLine);
    if (row && !seen.has(row.name)) {
      seen.add(row.name);
      rows.push(row);
      continue;
    }

    for (const tokenRow of parseTokens(mergedTokens)) {
      if (seen.has(tokenRow.name)) continue;
      seen.add(tokenRow.name);
      rows.push(tokenRow);
    }
  }

  return {
    found: rows.length > 0,
    basis,
    rows,
    rawText: rawSection(rowTexts),
  };
}

/**
 * 用表格识别接口返回的单元格重建营养表。
 * 不依赖 OCR 的文字行顺序，直接按行列坐标拼。
 */
export function parseNutritionTableCells(
  cells: NutritionCell[],
): NutritionTable {
  // 跨行单元格只有在文字行数与明确的跨度相同时才逐行展开。
  const expanded = (cells || []).flatMap((cell) => {
    const span = Number(cell.rowBr) - cell.rowTl;
    const parts = String(cell.text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (cell.rowTl >= 0 && span > 1 && span === parts.length) {
      return parts.map((text, index) => ({ ...cell, text, rowTl: cell.rowTl + index, rowBr: cell.rowTl + index + 1 }));
    }
    return [cell];
  });
  const structured = parseIndexedNutrition(expanded);
  return structured.found ? structured : buildNutritionTable(groupCellRows(expanded));
}

interface PositionedLine {
  text: string;
  minX: number;
  maxX: number;
  centerX: number;
  centerY: number;
  height: number;
}

function positionLines(lines: NutritionTextLine[]): PositionedLine[] {
  const positioned: PositionedLine[] = [];

  for (const line of lines || []) {
    const text = String(line.text || '').trim();
    const polygon = Array.isArray(line.polygon) ? line.polygon : [];
    if (text === '' || polygon.length < 3) continue;

    const xs: number[] = [];
    const ys: number[] = [];
    for (const point of polygon) {
      const x = Number(point && point.X);
      const y = Number(point && point.Y);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        xs.push(x);
        ys.push(y);
      }
    }
    if (xs.length < 3 || ys.length < 3) continue;

    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    positioned.push({
      text,
      minX,
      maxX,
      centerX: (minX + maxX) / 2,
      centerY: (minY + maxY) / 2,
      height: Math.max(1, maxY - minY),
    });
  }

  return positioned;
}

const ROW_BOUNDARY_PATTERN =
  /^(配料表?|产品标准|执行标准|生产日期|保质期|贮存|储存|温馨提示|注意事项|致敏|过敏|净含量|食用方法|地址|电话|服务热线)/;

/**
 * 用通用文字识别返回的每行坐标重建营养表。
 * 表格识别接口在整张包装照片上可能拿不到行列坐标，
 * 这时按文字的纵向位置分行、横向位置分列，比依赖识别顺序可靠。
 */
export function parseNutritionFromLines(
  lines: NutritionTextLine[],
): NutritionTable {
  const positioned = positionLines(lines);
  if (positioned.length === 0) {
    return { found: false, basis: '', rows: [], rawText: '' };
  }

  positioned.sort((a, b) => a.centerY - b.centerY);

  let header = positioned.find((line) =>
    /营养\s*成?\s*分\s*表/.test(line.text),
  );
  if (!header) {
    const nrv = positioned.find((line) => /NRV\s*%/i.test(line.text));
    if (!nrv) return { found: false, basis: '', rows: [], rawText: '' };
    header = positioned.find(
      (line) =>
        /项目/.test(line.text) &&
        Math.abs(line.centerY - nrv.centerY) <= Math.max(line.height, nrv.height),
    );
    if (!header) return { found: false, basis: '', rows: [], rawText: '' };
  }

  const headerTop = header.centerY - header.height / 2;

  // 包装左侧常有配料、产品名等文字，和右侧营养表处于同一高度。
  // 用表头文字的水平范围限定营养表区域，避免把左侧文字并进表格行。
  const regionLines = positioned.filter((line) =>
    /营养\s*成?\s*分\s*表|^项目|NRV\s*%|每\s*100|每\s*份/i.test(line.text),
  );
  let regionLeft = 0;
  let regionRight = 0;
  if (regionLines.length > 0) {
    regionLeft = Math.min(...regionLines.map((line) => line.minX));
    regionRight = Math.max(...regionLines.map((line) => line.maxX));
  }
  const hasRegion = regionRight > regionLeft;
  const margin = hasRegion ? Math.max(12, (regionRight - regionLeft) * 0.15) : 0;

  const candidates = positioned.filter((line) => {
    if (line.centerY < headerTop) return false;
    if (
      hasRegion &&
      (line.centerX < regionLeft - margin ||
        line.centerX > regionRight + margin)
    ) {
      return false;
    }
    return true;
  });

  const selected: PositionedLine[] = [];
  for (const line of candidates) {
    if (selected.length > 0 && ROW_BOUNDARY_PATTERN.test(line.text)) break;
    selected.push(line);
    if (selected.length >= 60) break;
  }

  // 整列百分比有时会被识别成一个大框（高度远超普通行），先剔除避免污染
  const selectedHeights = selected
    .map((line) => line.height)
    .sort((a, b) => a - b);
  const baseHeight =
    selectedHeights.length > 0
      ? selectedHeights[Math.floor(selectedHeights.length / 2)]
      : 0;
  const heightLimit =
    baseHeight > 0 ? Math.max(baseHeight * 2.2, baseHeight + 20) : Infinity;
  const usableSelected = selected.filter((line) => line.height <= heightLimit);

  const heights = usableSelected.map((line) => line.height).sort((a, b) => a - b);
  const medianHeight =
    heights.length > 0 ? heights[Math.floor(heights.length / 2)] : 0;
  const tolerance = Math.max(6, Math.min(medianHeight * 0.6, 24));

  const rowGroups: Array<{ centerY: number; lines: PositionedLine[] }> = [];
  for (const line of usableSelected) {
    const last = rowGroups[rowGroups.length - 1];
    if (last && Math.abs(line.centerY - last.centerY) <= tolerance) {
      last.lines.push(line);
    } else {
      rowGroups.push({ centerY: line.centerY, lines: [line] });
    }
  }

  // NRV% 或数值有时会因垂直对齐偏差单独成行，吸附回最近的营养项目行
  const namedRows = rowGroups.filter((group) =>
    group.lines.some((line) => matchName(line.text)),
  );
  const absorbed = new Set<(typeof rowGroups)[number]>();
  for (const group of rowGroups) {
    if (namedRows.indexOf(group) >= 0) continue;
    const text = group.lines
      .map((line) => line.text.trim())
      .join(' ')
      .trim();
    const isFragment = /^(?:[0-9]+(?:\.[0-9]+)?\s*%|[0-9]+(?:\.[0-9]+)?\s*(?:千焦|千卡|克|毫克|g|mg|kj|kcal))$/i.test(
      text,
    );
    if (!isFragment) continue;

    let nearest: (typeof rowGroups)[number] | null = null;
    let nearestDistance = Number.POSITIVE_INFINITY;
    for (const row of namedRows) {
      const distance = Math.abs(row.centerY - group.centerY);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearest = row;
      }
    }
    if (nearest && nearestDistance <= Math.max(24, medianHeight * 1.5)) {
      nearest.lines.push(...group.lines);
      absorbed.add(group);
    }
  }

  const rowTexts = rowGroups
    .filter((group) => !absorbed.has(group))
    .map((group) =>
      group.lines
        .slice()
        .sort((a, b) => a.minX - b.minX)
        .map((line) => line.text)
        .join(' '),
    )
    .filter((line) => line !== '');

  return buildNutritionTable(rowTexts);
}

/**
 * 只拼接明确的小数点或完整单位；缺小数点、缺单位前缀时保留原文待核对。
 */
function mergeValueFragments(parts: string[]): string[] {
  const merged: string[] = [];

  for (let index = 0; index < parts.length; index += 1) {
    const current = parts[index].trim();
    const next = (parts[index + 1] || '').trim();
    const integer = current.match(/^([0-9]+)$/);

    if (integer && next !== '') {
      // 没有明确的小数点时不能推断 68 + 2克 就是 68.2克。
      if (/^[0-9]/.test(next) || next === '焦') return [];

      const leadingDecimal = next.match(/^(\.[0-9]+\D*)$/);
      if (leadingDecimal) {
        merged.push(`${integer[1]}${leadingDecimal[1]}`);
        index += 1;
        continue;
      }

      if (unitFromToken(next)) {
        merged.push(`${integer[1]}${next}`);
        index += 1;
        continue;
      }
    }

    merged.push(current);
  }

  return merged;
}

/**
 * 按「名称列 / 数值列 / 百分比列」三列配对，不依赖文字行的先后顺序。
 * 适用于表格接口把每个单元格拆开、且带坐标的情况。
 */
export function parseNutritionFromColumns(
  lines: NutritionTextLine[],
): NutritionTable {
  const positioned: Array<{
    text: string;
    minX: number;
    maxX: number;
    centerX: number;
    centerY: number;
    height: number;
  }> = [];

  for (const line of lines || []) {
    const text = String(line.text || '').trim();
    if (text === '') continue;
    const box = cellBox(line);
    if (!box) continue;
    positioned.push({
      text,
      minX: box.col,
      maxX: box.maxX,
      centerX: box.centerX,
      centerY: box.row,
      height: box.height,
    });
  }

  if (positioned.length === 0) {
    return { found: false, basis: '', rows: [], rawText: '' };
  }

  const title = positioned.find((line) =>
    /营养\s*成?\s*分\s*表/.test(line.text),
  );
  const nameAnchor = positioned.find((line) => /^项目/.test(line.text));
  const valueAnchor = positioned.find((line) =>
    /每\s*100|每\s*份/.test(line.text),
  );
  const nrvAnchor = positioned.find((line) => /NRV\s*%/i.test(line.text));

  if (!title || !nameAnchor || !valueAnchor || !nrvAnchor) {
    return { found: false, basis: '', rows: [], rawText: '' };
  }

  const regionLeft = Math.min(title.minX, nameAnchor.minX, valueAnchor.minX);
  const regionRight = Math.max(title.maxX, nrvAnchor.maxX);
  const margin = Math.max(10, (regionRight - regionLeft) * 0.15);
  const regionTop = title.centerY - title.height / 2;

  const dataCells = positioned.filter(
    (line) =>
      line !== title &&
      line !== nameAnchor &&
      line !== valueAnchor &&
      line !== nrvAnchor &&
      line.centerY >= regionTop &&
      line.centerX >= regionLeft - margin &&
      line.centerX <= regionRight + margin,
  );
  if (dataCells.length === 0) {
    return { found: false, basis: '', rows: [], rawText: '' };
  }

  // 表格接口/文字识别可能把整列合并成一个大框（高度远超普通行），先剔除
  const allHeights = dataCells
    .map((line) => line.height)
    .sort((a, b) => a - b);
  const baseHeight = allHeights[Math.floor(allHeights.length / 2)] || 0;
  const heightLimit =
    baseHeight > 0 ? Math.max(baseHeight * 2.2, baseHeight + 20) : Infinity;
  const usableCells = dataCells.filter((line) => line.height <= heightLimit);
  if (usableCells.length === 0) {
    return { found: false, basis: '', rows: [], rawText: '' };
  }

  const nameCenter = nameAnchor.centerX;
  const valueCenter = valueAnchor.centerX;
  const nrvCenter = nrvAnchor.centerX;
  const nameBoundary = (nameCenter + valueCenter) / 2;
  const valueBoundary = (valueCenter + nrvCenter) / 2;

  const heights = usableCells
    .map((line) => line.height)
    .sort((a, b) => a - b);
  const medianHeight = heights[Math.floor(heights.length / 2)] || 0;
  const tolerance = Math.max(6, Math.min(medianHeight * 0.6, 24));

  const groups: Array<{
    centerY: number;
    cells: typeof usableCells;
  }> = [];
  for (const cell of usableCells
    .slice()
    .sort((a, b) => a.centerY - b.centerY)) {
    const last = groups[groups.length - 1];
    if (last && Math.abs(cell.centerY - last.centerY) <= tolerance) {
      last.cells.push(cell);
    } else {
      groups.push({ centerY: cell.centerY, cells: [cell] });
    }
  }

  const rows: NutritionRow[] = [];
  const seen = new Set<string>();
  for (const group of groups) {
    const nameParts: string[] = [];
    const valueParts: string[] = [];
    const nrvParts: string[] = [];

    for (const cell of group.cells
      .slice()
      .sort((a, b) => a.centerX - b.centerX)) {
      if (cell.centerX < nameBoundary) nameParts.push(cell.text);
      else if (cell.centerX < valueBoundary) valueParts.push(cell.text);
      else nrvParts.push(cell.text);
    }

    const nameText = normalizeText(nameParts.join(''));
    const name = matchName(nameText);
    if (!name || seen.has(name)) continue;
    if (name === '脂肪' && nameText.indexOf('饱和脂肪') >= 0) continue;

    const valueText = normalizeText(
      mergeValueFragments(valueParts).join(' '),
    );
    const nrvText = normalizeText(nrvParts.join(' '));
    const row = parseLine(name + ' ' + valueText + ' ' + nrvText);
    if (!row) continue;

    seen.add(name);
    rows.push(row);
  }

  const rawText = rawSection(
    groups.map((group) =>
      group.cells
        .slice()
        .sort((a, b) => a.centerX - b.centerX)
        .map((cell) => cell.text)
        .join(' '),
    ),
  );

  return {
    found: rows.length > 0,
    basis: findBasis(
      [title.text, nameAnchor.text, valueAnchor.text, nrvAnchor.text].join(' '),
    ),
    rows,
    rawText,
  };
}


function hasValidTableIndex(table: NutritionTableDetection): boolean {
  const cells = (table && table.cells) || [];
  if (cells.length === 0) return false;

  let indexed = 0;
  for (const cell of cells) {
    if (cell.rowTl >= 0 && cell.colTl >= 0) indexed += 1;
  }
  // 绝大多数单元格有真实行列索引，才认为这是识别出的表格，
  // 否则只是把文字行包装成了“表”，坐标不可信。
  return indexed >= 2 && indexed >= cells.length / 2;
}

export function parseNutritionFromTables(
  tables: NutritionTableDetection[],
): NutritionTable {
  const list = tables || [];
  const candidates: NutritionTable[] = list
    .filter(hasValidTableIndex)
    .map((table) => parseNutritionTableCells(table.cells || []));

  // 表格接口对整张包装照片常返回“伪表格”：没有行列索引，但每个单元格
  // 仍带页面坐标。把所有单元格按坐标重建一次，再用营养表区域过滤。
  const allCells: NutritionCell[] = [];
  for (const table of list.filter((item) => !hasValidTableIndex(item))) {
    for (const cell of (table && table.cells) || []) allCells.push(cell);
  }
  if (allCells.length > 0) {
    candidates.push(parseGeometricNutrition(allCells));
    candidates.push(parseNutritionFromLines(allCells));
    candidates.push(parseNutritionFromColumns(allCells));
  }

  let best: NutritionTable = { found: false, basis: '', rows: [], rawText: '' };
  let bestScore = -1;

  for (const parsed of candidates) {
    const score = nutritionScore(parsed);
    if (score > bestScore) {
      bestScore = score;
      best = parsed;
    }
  }

  return best;
}

/** 覆盖行数优先，同等覆盖时优先百分比更完整的结果。 */
export function nutritionScore(table: NutritionTable): number {
  // 低置信度单元格不能只靠多识别几行压过可靠结果；置信度不是正确率。
  return table.rows.filter(row => row.value !== null).reduce((score,row)=>
      score + (row.confidence === undefined ? 80 : Math.max(0,Math.min(100,row.confidence))),0) +
    table.rows.filter(row => row.value === null).length * 10 + (table.structure ? 5 : 0) +
    table.rows.filter((row) => row.nrv !== null).length * 10 +
    (table.basis ? 2 : 0) + (table.found ? 1 : 0);
}

export function pickBestNutrition(
  candidates: Array<{ name: string; table: NutritionTable | null }>,
): { name: string; table: NutritionTable } {
  let best = { name: '', table: { found: false, basis: '', rows: [], rawText: '' } as NutritionTable };
  let score = -1;
  for (const candidate of candidates) {
    if (candidate.table && nutritionScore(candidate.table) > score) {
      best = { name: candidate.name, table: candidate.table };
      score = nutritionScore(candidate.table);
    }
  }
  // 两条识别路径对同一基准、同一项目给出不同数值时，择优不等于确认正确。
  const differences=new Map<NutritionRow,string>();
  const conflicting=candidates.filter(({table})=>{
    if(!table || table===best.table || !best.table.basis || table.basis!==best.table.basis) return false;
    let changed=false;
    for(const row of best.table.rows){
      const other=table.rows.find(r=>r.name.toLowerCase()===row.name.toLowerCase() &&
        row.value!==null && r.value!==null && row.unit===r.unit && (row.qualifier||'')===(r.qualifier||'') &&
        (row.value!==r.value || (row.nrv!==null && r.nrv!==null && row.nrv!==r.nrv)));
      if(other){
        changed=true;
        differences.set(row,'另一次识别为 '+other.displayValue+' '+(other.displayNrv||'')+'，请核对包装。');
      }
    }
    return changed;
  })[0];
  if(conflicting?.table) best={name:best.name,table:{...best.table,needsReview:true,
    localizedConflict:!best.table.needsReview || best.table.rows.some(r=>r.needsReview),
    rows:best.table.rows.map(row=>differences.has(row)?{...row,needsReview:true,previewOnly:false,
      checkReason:differences.get(row)}:row),
    reviewReason:[best.table.reviewReason,'同一项目的识别结果存在差异，请对照包装核对。'].filter(Boolean).join(' '),
    rawText:`${best.name}识别：\n${best.table.rawText.slice(0,6000)}\n\n${conflicting.name}识别：\n${conflicting.table.rawText.slice(0,6000)}`}};
  return best;
}

export function fillMissingNrv(target: NutritionTable, donor: NutritionTable | null): NutritionTable {
  if (!donor || !target.basis || target.basis !== donor.basis) return target;
  return Object.assign({}, target, { rows: target.rows.map((row) => {
    if (row.nrv !== null || row.value === null) return row;
    const matches = donor.rows.filter((other) => other.name === row.name &&
      other.value === row.value && other.unit === row.unit && (other.qualifier || '') === (row.qualifier || '') && other.nrv !== null &&
      !other.needsReview && (other.confidence === undefined || other.confidence >= 80));
    if (!matches.length || matches.some((other) => other.nrv !== matches[0].nrv)) return row;
    const nrvColumn = target.columnLabels?.findIndex(label => /NRV|DV|参考值/i.test(label)) ?? -1;
    if (row.displayCells && nrvColumn >= 0 && /^[-—–]$/.test(row.displayCells[nrvColumn])) return row;
    const displayCells = row.displayCells?.slice();
    if (displayCells && nrvColumn >= 0) displayCells[nrvColumn] = matches[0].displayNrv;
    return Object.assign({}, row, { nrv: matches[0].nrv, displayNrv: matches[0].displayNrv, displayCells });
  }) });
}

function canonicalNutritionName(name: string): string {
  return knownNutritionName(name) || cleanNutritionName(name);
}

// 每一列都要有可辨认、同序的基准。仅比较首列会把每份和每100克混在一起。
function compatibleColumns(target: NutritionTable, evidence: NutritionTable): boolean {
  const expected = target.columnLabels || [];
  const actual = evidence.columnLabels || [];
  if (!target.basis || target.basis !== evidence.basis || !expected.length ||
      expected.length !== actual.length) return false;
  return expected.every((header, index) => {
    const other = actual[index];
    const basis = nutritionBasis(header);
    if (basis) return basis === nutritionBasis(other) && !isNrvHeader(header) && !isNrvHeader(other);
    if (!isNrvHeader(header) || !isNrvHeader(other) || nutritionBasis(other)) return false;
    const dailyValue = /DV|daily\s*value/i;
    return dailyValue.test(header) === dailyValue.test(other);
  });
}

function sameCells(row: NutritionRow, other: NutritionRow, headers: string[], actual: string[]): boolean {
  if (row.value === null || row.value !== other.value || row.unit !== other.unit ||
      (row.qualifier || '') !== (other.qualifier || '') || row.nrv !== other.nrv) return false;
  return headers.every((header, index) => {
    const a = row.displayCells?.[index];
    const b = other.displayCells?.[index];
    if (!a || !b || a === '未识别' || b === '未识别') return false;
    if (isNrvHeader(header)) {
      if (/^[-—–]$/.test(a)) return /^[-—–]$/.test(b);
      const percent = /^(\d+(?:\.\d+)?)\s*%?$/;
      const left = percent.exec(a), right = percent.exec(b);
      return !!left && !!right && Number(left[1]) === Number(right[1]);
    }
    const left = labelQuantity(a) || labelQuantity(a + (declaredNutritionUnit(row.name) || declaredNutritionUnit(header)));
    const right = labelQuantity(b) || labelQuantity(b + (declaredNutritionUnit(other.name) || declaredNutritionUnit(actual[index])));
    return !!left && !!right && left.value === right.value && left.unit === right.unit &&
      left.qualifier === right.qualifier;
  });
}

/** 整图和局部各自重建坐标。缺行可互补，同基准的可靠读数相互矛盾时保留待核对。 */
export function verifyAiNutrition(target: NutritionTable, ...passes: NutritionTextLine[][]): NutritionTable {
  // 缺少置信度的文字框在核验路径按低置信度处理，避免同一行的高分遮盖缺失值。
  const tables = passes.filter(lines => lines.length).map(lines => parseGeometricNutrition(
    lines.map(line => typeof line.confidence === 'number' && line.confidence >= 0 && line.confidence <= 100
      ? line : { ...line, confidence: 0 })
  ))
    .filter(table => table.found);
  const comparable = tables.filter(table => compatibleColumns(target, table));
  const names = target.rows.map(row => canonicalNutritionName(row.name));
  const rows = target.rows.map((row, index) => {
    const name = names[index];
    const pending = { ...row, needsReview: true, previewOnly:false };
    if (!name || names.indexOf(name) !== names.lastIndexOf(name)) return pending;
    let best: NutritionRow | undefined;
    for (const table of comparable) {
      const matches = table.rows.filter(candidate => canonicalNutritionName(candidate.name) === name);
      if (matches.length > 1) return pending;
      const candidate = matches[0];
      if (!candidate || candidate.needsReview || !Number.isFinite(candidate.confidence) ||
          candidate.confidence! < 80 || candidate.confidence! > 100) continue;
      if (!sameCells(row, candidate, target.columnLabels!, table.columnLabels!)) return pending;
      if (!best || candidate.confidence! > best.confidence!) best = candidate;
    }
    // 没有可用佐证时允许按读数试算，表头不一致或同一行读数矛盾时禁止。
    if (!best) return {...pending,previewOnly:tables.length===comparable.length};
    return { ...row, needsReview: false, confidence: best.confidence, cellConfidences: best.cellConfidences };
  });
  const pending = rows.filter(row => row.needsReview).length;
  let reviewReason: string | undefined;
  if (pending) {
    if (!tables.length) reviewReason = '未取得独立 OCR 证据，模型数值请对照包装核对。';
    else if (!comparable.length) reviewReason = '计量基准或列标题无法对应，请对照包装核对。';
    else reviewReason = '仍有 ' + pending + '/' + rows.length + ' 行未通过独立 OCR 核对，请对照包装确认。';
  }
  return { ...target, rows, needsReview: pending > 0, reviewReason };
}

export function nutritionNeedsReview(table: NutritionTable): boolean {
  if (table.needsReview) return true;
  if (table.structure) return Boolean(table.needsReview);
  if (!table.found || !table.basis) return true;
  if (table.rows.some((row) => row.name !== '糖' && row.nrv === null)) return true;
  const mentioned = NUTRIENT_NAMES.filter((name) =>
    new RegExp(`(?:^|[\\s、])(?:[—–-]\\s*)?${name}`).test(table.rawText));
  return mentioned.some((name) => !table.rows.some((row) => row.name === name));
}

