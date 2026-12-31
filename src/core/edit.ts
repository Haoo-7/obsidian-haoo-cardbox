import type { BoardData, Point } from "./types";

/** 笔记改名时保留卡片标识，使现有连线继续有效。 */
export function renameFile(data: BoardData, oldPath: string, newPath: string): BoardData {
  return {
    ...data,
    nodes: data.nodes.map((node) => node.file === oldPath ? { ...node, file: newPath } : node),
  };
}

/** 笔记删除后保留卡片和连线，等待用户重新指向或移除。 */
export function markMissing(data: BoardData, path: string): BoardData {
  return {
    ...data,
    nodes: data.nodes.map((node) => node.file === path ? { ...node, missing: true } : node),
  };
}

/** 缺失卡片重新指向笔记时移除缺失标记，连线仍沿用卡片标识。 */
export function relink(data: BoardData, nodeId: string, newPath: string): BoardData {
  return {
    ...data,
    nodes: data.nodes.map((node) => {
      if (node.id !== nodeId) return node;
      const { missing: _missing, ...rest } = node;
      return { ...rest, file: newPath };
    }),
  };
}

/** 用户移除卡片时同步移除相连的连线，避免留下悬空端点。 */
export function removeNodes(data: BoardData, ids: string[]): BoardData {
  const removed = new Set(ids);
  return {
    ...data,
    nodes: data.nodes.filter((node) => !removed.has(node.id)),
    edges: data.edges.filter((edge) => !removed.has(edge.fromNode) && !removed.has(edge.toNode)),
  };
}

export type Rect = { x: number; y: number; width: number; height: number };

const DROP_SIZE = { w: 168, h: 112 };
const DROP_GAP = 14;
const DROP_COLUMNS = 4;
const ROW_BANDS = 64;

/** 从卡堆拖入多张卡片时保留选择顺序，并从落点开始紧凑摆位。 */
export function packDrop(
  paths: string[],
  at: Point,
  size = DROP_SIZE,
  gap = { x: DROP_GAP, y: DROP_GAP },
  perRow = DROP_COLUMNS,
): Array<{ file: string; x: number; y: number }> {
  if (!Number.isInteger(perRow) || perRow < 1) {
    throw new RangeError("每行卡片数必须是正整数。");
  }
  return paths.map((file, index) => ({
    file,
    x: at[0] + (index % perRow) * (size.w + gap.x),
    y: at[1] + Math.floor(index / perRow) * (size.h + gap.y),
  }));
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

// 按占用区域的右边缘从右向左扫一遍，得到这一行能放下整组的左上角范围。
function freeSpans(
  area: Rect, occupied: readonly Rect[], group: Rect, gap: number,
  lastWidth = group.width, lastHeight = group.height,
): [number, number][] {
  const spans: [number, number][] = [];
  let right = area.x + area.width - group.width;
  const bottom = group.y + group.height;
  for (const rect of occupied) {
    const left = rect.x + rect.width + gap;
    if (left <= area.x || right < area.x) break;
    if (rect.y >= bottom + gap || rect.y + rect.height + gap <= group.y) continue;
    if (left <= right) spans.push([left, right]);
    // 末行没排满时，剩余的空位仍能容纳已有卡片或控件。
    const width = rect.y >= bottom - lastHeight ? lastWidth : group.width;
    right = Math.min(right, rect.x - width - gap);
  }
  if (right >= area.x) spans.push([area.x, right]);
  return spans;
}

function candidateRows(area: Rect, occupied: readonly Rect[], group: Rect, gap: number, rowCount = 1): number[] {
  const last = area.y + area.height - group.height;
  const rows = new Set([group.y, area.y, last]);
  for (let i = 1; i < Math.min(rowCount, ROW_BANDS); i++) {
    rows.add(area.y + i * (group.height + gap));
  }
  for (const rect of occupied) {
    const above = rect.y - group.height - gap;
    const below = rect.y + rect.height + gap;
    if (above >= area.y && above <= last) rows.add(above);
    if (below >= area.y && below <= last) rows.add(below);
  }
  // 大量矩形挤在同一处时，按实际高度分段，保留每段两端和期望落点。
  const sorted = [...rows].sort((a, b) => a - b);
  if (sorted.length <= ROW_BANDS || sorted.length * occupied.length <= 65536) return sorted;
  const band = (y: number) => Math.floor((y - area.y) * ROW_BANDS / (last - area.y));
  return sorted.filter((y, i) => y === group.y || y === area.y || y === last
    || band(sorted[i - 1]) !== band(sorted[i + 1]));
}

// 整块放不下时，按从上到下、从左到右的顺序利用分散的空位。
function fillGaps(paths: string[], area: Rect, occupied: readonly Rect[], size: typeof DROP_SIZE, gap: number) {
  const cards: ReturnType<typeof packDrop> = [];
  const single = { x: area.x, y: area.y, width: size.w, height: size.h };
  const rows = Math.floor((area.height + gap) / (size.h + gap));
  let nextY = area.y;
  for (const y of candidateRows(area, occupied, single, gap, rows)) {
    if (y < nextY) continue;
    for (const [left, right] of freeSpans(area, occupied, { ...single, y }, gap).reverse()) {
      const count = Math.min(paths.length - cards.length, 1 + Math.floor((right - left) / (size.w + gap)));
      for (let i = 0; i < count; i++) {
        cards.push({ file: paths[cards.length], x: left + i * (size.w + gap), y });
      }
      if (cards.length === paths.length) return cards;
      nextY = y + size.h + gap;
    }
  }
}

// 这些水平线的间隔小于一张卡的高度。若每条线上都挤不下一张卡，就可以跳过整组搜索。
function hasOpenRow(area: Rect, occupied: readonly Rect[], size: typeof DROP_SIZE): boolean {
  const rows = Math.floor(area.height / size.h);
  if (rows > ROW_BANDS) return true;
  for (let i = 1; i <= rows; i++) {
    const y = area.y + i * area.height / (rows + 1);
    if (freeSpans(area, occupied, { x: area.x, y, width: size.w, height: 0 }, 0).length) return true;
  }
  return false;
}

function planInView(paths: string[], area: Rect, occupied: readonly Rect[], at: Point | undefined, size: typeof DROP_SIZE) {
  if (area.width < size.w || area.height < size.h) return;
  const visible = occupied.filter((rect) => rect.x < area.x + area.width + DROP_GAP
    && rect.x + rect.width > area.x - DROP_GAP && rect.y < area.y + area.height + DROP_GAP
    && rect.y + rect.height > area.y - DROP_GAP);
  visible.sort((a, b) => (b.x + b.width) - (a.x + a.width));
  if (!hasOpenRow(area, visible, size)) return;

  for (const gap of [DROP_GAP, 0]) {
    const dx = size.w + gap;
    const dy = size.h + gap;
    const maxCols = Math.min(paths.length, Math.floor((area.width + gap) / dx));
    const maxRows = Math.floor((area.height + gap) / dy);
    if (maxCols * maxRows < paths.length) continue;
    const columns = new Set([DROP_COLUMNS, 3, 2, 1, Math.ceil(paths.length / maxRows), maxCols]);
    let best: { point: Point; cols: number; distance: number } | undefined;
    for (const cols of columns) {
      const rows = Math.ceil(paths.length / cols);
      if (cols > maxCols || rows > maxRows) continue;
      const width = cols * dx - gap;
      const height = rows * dy - gap;
      const lastWidth = ((paths.length % cols) || cols) * dx - gap;
      const x = at?.[0] ?? area.x + (area.width - width) / 2;
      const y = at?.[1] ?? area.y + (area.height - height) / 2;
      const group = { x, y: clamp(y, area.y, area.y + area.height - height), width, height };
      // 用户指定的空白落点可以贴近已有卡片，无需为了留出间距而挪开。
      if (at && group.y === y && freeSpans(area, visible, group, 0, lastWidth, size.h)
        .some(([left, right]) => x >= left && x <= right)) {
        return packDrop(paths, at, size, { x: gap, y: gap }, cols);
      }
      for (const top of candidateRows(area, visible, group, gap)) {
        if (best && Math.abs(top - y) >= best.distance) continue;
        const spans = freeSpans(area, visible, { ...group, y: top }, gap, lastWidth, size.h);
        for (const [left, right] of spans) {
          const point: Point = [clamp(x, left, right), top];
          const distance = Math.hypot(point[0] - x, top - y);
          if (!best || distance < best.distance) best = { point, cols, distance };
        }
      }
      if (best?.distance === 0) break;
    }
    if (best) return packDrop(paths, best.point, size, { x: gap, y: gap }, best.cols);
  }

  if (paths.length > 1) {
    return fillGaps(paths, area, visible, size, DROP_GAP) ?? fillGaps(paths, area, visible, size, 0);
  }
}

/** 在画板坐标中优先保留拖放落点，未指定落点时从视口中心找空位。 */
export function planDrop(
  paths: string[],
  area: Rect,
  occupied: readonly Rect[],
  at?: Point,
  size = DROP_SIZE,
): Array<{ file: string; x: number; y: number }> {
  if (!paths.length) return [];
  const cards = planInView(paths, area, occupied, at, size);
  if (cards) return cards;

  // 放不下时会缩小视图，按视口宽高比排成一块，避免在窄栏堆出几十行。
  const aspect = Math.max(1, area.width) / Math.max(1, area.height);
  const idealCols = Math.ceil(Math.sqrt(paths.length * aspect * (size.h + DROP_GAP) / (size.w + DROP_GAP)));
  const cols = Math.min(paths.length, Math.max(1, idealCols));
  const width = cols * (size.w + DROP_GAP) - DROP_GAP;
  const height = Math.ceil(paths.length / cols) * (size.h + DROP_GAP) - DROP_GAP;
  let x = at?.[0] ?? area.x + (area.width - width) / 2;
  const y = at?.[1] ?? area.y + (area.height - height) / 2;
  const blockers = occupied.filter((rect) => rect.y < y + height + DROP_GAP && rect.y + rect.height + DROP_GAP > y);
  for (const rect of blockers.sort((a, b) => a.x - b.x)) {
    if (rect.x < x + width + DROP_GAP) x = Math.max(x, rect.x + rect.width + DROP_GAP);
  }
  return packDrop(paths, [x, y], size, undefined, cols);
}
