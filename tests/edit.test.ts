import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyBoard, markMissing, packDrop, planDrop, relink, removeNodes, renameFile } from "../src/core";
import type { BoardData, Point, Rect } from "../src/core";

function freeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function board(): BoardData {
  return freeze({
    ...emptyBoard(),
    nodes: [
      { id: "a", type: "file", file: "共同.md", x: 0, y: 0, width: 168, height: 112 },
      { id: "b", type: "file", file: "共同.md", x: 200, y: 0, width: 168, height: 112 },
      { id: "c", type: "file", file: "保留.md", x: 400, y: 0, width: 168, height: 112, flipped: true },
      { id: "d", type: "file", file: "缺失.md", x: 0, y: 200, width: 168, height: 112, missing: true },
    ],
    edges: [
      { id: "ab", fromNode: "a", toNode: "b", label: "依据" },
      { id: "bc", fromNode: "b", toNode: "c" },
      { id: "cd", fromNode: "c", toNode: "d" },
      { id: "ac", fromNode: "a", toNode: "c" },
    ],
    strokes: [{ id: "s", type: "pen", color: "ink", points: [[0, 0], [10, 10]] }],
    custom: { keep: true },
  });
}

test("笔记改名会更新所有匹配路径的卡片，不修改输入", () => {
  const data = board();
  const before = structuredClone(data);
  const updated = renameFile(data, "共同.md", "目录/新名.md");
  assert.notStrictEqual(updated, data);
  assert.deepEqual(updated.nodes.map((node) => node.file), ["目录/新名.md", "目录/新名.md", "保留.md", "缺失.md"]);
  assert.deepEqual(updated.edges, data.edges);
  assert.deepEqual(updated.strokes, data.strokes);
  assert.deepEqual(updated.custom, { keep: true });
  assert.deepEqual(data, before);
});

test("笔记删除后所有对应卡片标记缺失，连线和输入完整保留", () => {
  const data = board();
  const before = structuredClone(data);
  const updated = markMissing(data, "共同.md");
  assert.notStrictEqual(updated, data);
  assert.deepEqual(updated.nodes.map((node) => node.missing), [true, true, undefined, true]);
  assert.deepEqual(updated.edges, data.edges);
  assert.deepEqual(updated.strokes, data.strokes);
  assert.deepEqual(data, before);
});

test("缺失卡片重新指向笔记后去掉 missing，保留标识和连线且不修改输入", () => {
  const data = board();
  const before = structuredClone(data);
  const updated = relink(data, "d", "重新找到.md");
  assert.notStrictEqual(updated, data);
  assert.deepEqual(updated.nodes[3], {
    id: "d", type: "file", file: "重新找到.md", x: 0, y: 200, width: 168, height: 112,
  });
  assert.equal(Object.prototype.hasOwnProperty.call(updated.nodes[3], "missing"), false);
  assert.deepEqual(updated.nodes.slice(0, 3), data.nodes.slice(0, 3));
  assert.deepEqual(updated.edges, data.edges);
  assert.deepEqual(data, before);
});

test("移除卡片同时移除两端相关连线，保留其他内容且不修改输入", () => {
  const data = board();
  const before = structuredClone(data);
  const ids = freeze(["b", "d", "b"]);
  const updated = removeNodes(data, ids);
  assert.notStrictEqual(updated, data);
  assert.deepEqual(updated.nodes, [data.nodes[0], data.nodes[2]]);
  assert.deepEqual(updated.edges, [{ id: "ac", fromNode: "a", toNode: "c" }]);
  assert.deepEqual(updated.strokes, data.strokes);
  assert.deepEqual(updated.viewport, data.viewport);
  assert.deepEqual(updated.custom, data.custom);
  assert.deepEqual(data, before);
  assert.deepEqual(ids, ["b", "d", "b"]);
});

test("不存在的路径或卡片标识不改变内容，仍返回新的画板对象", () => {
  const data = board();
  for (const updated of [
    renameFile(data, "不存在.md", "新.md"),
    markMissing(data, "不存在.md"),
    relink(data, "不存在", "新.md"),
    removeNodes(data, ["不存在"]),
    removeNodes(data, []),
  ]) {
    assert.notStrictEqual(updated, data);
    assert.deepEqual(updated, data);
  }
});

test("从卡堆拖放默认每行四张，第一张左上角是落点", () => {
  assert.deepEqual(packDrop(["a", "b", "c", "d", "e", "f", "g", "h", "i"], [10, 20]), [
    { file: "a", x: 10, y: 20 }, { file: "b", x: 192, y: 20 },
    { file: "c", x: 374, y: 20 }, { file: "d", x: 556, y: 20 },
    { file: "e", x: 10, y: 146 }, { file: "f", x: 192, y: 146 },
    { file: "g", x: 374, y: 146 }, { file: "h", x: 556, y: 146 },
    { file: "i", x: 10, y: 272 },
  ]);
});

test("从卡堆拖放接受自定义尺寸、间距和每行张数，不修改参数", () => {
  const paths = freeze(["a", "b", "c"]);
  const at: Point = freeze([-10.5, -20.5]);
  const size = freeze({ w: 100, h: 80 });
  const gap = freeze({ x: 5, y: 7 });
  assert.deepEqual(packDrop(paths, at, size, gap, 2), [
    { file: "a", x: -10.5, y: -20.5 },
    { file: "b", x: 94.5, y: -20.5 },
    { file: "c", x: -10.5, y: 66.5 },
  ]);
  assert.deepEqual(paths, ["a", "b", "c"]);
  assert.deepEqual(at, [-10.5, -20.5]);
  assert.deepEqual(size, { w: 100, h: 80 });
  assert.deepEqual(gap, { x: 5, y: 7 });
});

test("从卡堆拖放空选择得到空数组，单列时沿 y 连续摆位", () => {
  assert.deepEqual(packDrop([], [0, 0]), []);
  assert.deepEqual(packDrop(["a", "b"], [0, 0], undefined, undefined, 1), [
    { file: "a", x: 0, y: 0 }, { file: "b", x: 0, y: 126 },
  ]);
});

test("从卡堆拖放拒绝非正整数的每行张数，避免产生无效坐标", () => {
  for (const perRow of [0, -1, 1.5, Infinity, NaN]) {
    assert.throws(() => packDrop(["a"], [0, 0], undefined, undefined, perRow), RangeError);
  }
});

function checkDrop(
  cards: ReturnType<typeof planDrop>,
  paths: string[],
  occupied: readonly Rect[],
  area?: Rect,
  size = { w: 168, h: 112 },
): void {
  assert.deepEqual(cards.map((card) => card.file), paths);
  const taken = [...occupied];
  for (const { file, x, y } of cards) {
    assert.ok(Number.isFinite(x) && Number.isFinite(y));
    if (area) {
      assert.ok(x >= area.x && x + size.w <= area.x + area.width, `${file} 横向越界`);
      assert.ok(y >= area.y && y + size.h <= area.y + area.height, `${file} 纵向越界`);
    }
    for (const rect of taken) {
      assert.ok(x + size.w <= rect.x || rect.x + rect.width <= x
        || y + size.h <= rect.y || rect.y + rect.height <= y, `${file} 与已占区域重叠`);
    }
    taken.push({ x, y, width: size.w, height: size.h });
  }
}

test("连续加卡从视口中心开始，避开控件和先前放下的卡片", () => {
  const area = freeze({ x: -500, y: 30, width: 960, height: 640 });
  const occupied: Rect[] = [{ x: -96, y: 430, width: 180, height: 48 }];
  for (let i = 0; i < 12; i++) {
    const paths = [`${i}.md`];
    const cards = planDrop(paths, area, freeze([...occupied]));
    checkDrop(cards, paths, occupied, area);
    const { x, y } = cards[0];
    if (i === 0) assert.deepEqual([x, y], [-104, 294]);
    occupied.push({ x, y, width: 168, height: 112 });
  }
});

test("自定义卡片在空白处保留精确落点，末行空位可以容纳控件", () => {
  const paths = freeze(["c", "b", "a", "d", "e"]);
  const area = freeze({ x: -300, y: -100, width: 500, height: 200 });
  const at: Point = freeze([-280.5, -91.25]);
  const size = freeze({ w: 100, h: 80 });
  const occupied = freeze([{ x: 10, y: 12, width: 100, height: 80 }]);
  assert.deepEqual(planDrop([], area, occupied, at, size), []);
  const cards = planDrop(paths, area, occupied, at, size);
  assert.deepEqual(cards, packDrop(paths, at, size));
  checkDrop(cards, paths, occupied, area, size);
});

test("落点紧靠已有卡片时保留空白落点，确实相交才移开", () => {
  const area = { x: 0, y: 0, width: 800, height: 600 };
  const occupied = [{ x: 180, y: 10, width: 96, height: 60 }];
  assert.deepEqual(planDrop(["a"], area, occupied, [10, 10]), [{ file: "a", x: 10, y: 10 }]);
  checkDrop(planDrop(["a"], area, occupied, [13, 10]), ["a"], occupied, area);
});

test("同一窄视口在不同缩放下按画板坐标换列", () => {
  const paths = ["a", "b", "c"];
  for (const zoom of [0.75, 1.25, 2]) {
    const area = { x: -123.5, y: 60.25, width: 360 / zoom, height: 760 / zoom };
    const cards = planDrop(paths, area, []);
    checkDrop(cards, paths, [], area);
    assert.equal(new Set(cards.map(({ x }) => x)).size, zoom === 0.75 ? 2 : 1);
  }
});

test("批量靠右落下时优先换列保留落点，靠近右下角时整组移入视口", () => {
  const paths = ["f", "a", "d", "b", "e", "c"];
  const area = { x: 120, y: 60, width: 800, height: 394 };
  const at: Point = [545, 80];
  assert.deepEqual(planDrop(paths, area, [], at), packDrop(paths, at, undefined, undefined, 2));
  const occupied = [{ x: 730, y: 380, width: 190, height: 74 }];
  checkDrop(planDrop(paths, area, occupied, [910, 450]), paths, occupied, area);
});

test("视口仅够一行时允许超过四列", () => {
  const paths = ["a", "b", "c", "d", "e"];
  const area = { x: 0, y: 0, width: 896, height: 112 };
  checkDrop(planDrop(paths, area, []), paths, [], area);
});

test("控件分隔了视口时利用两边空位，让整组按顺序可见", () => {
  const paths = ["a", "b", "c", "d", "e", "f"];
  const area = { x: 0, y: 0, width: 532, height: 364 };
  const occupied = [{ x: 182, y: 0, width: 168, height: 364 }];
  const cards = planDrop(paths, area, occupied);
  checkDrop(cards, paths, occupied, area);
  assert.deepEqual(cards, [...cards].sort((a, b) => a.y - b.y || a.x - b.x));
});

test("局部堆叠大量卡片时仍能找到上下控件之间仅够一张卡的空位", () => {
  const area = { x: 0, y: 0, width: 700, height: 600 };
  const occupied = [
    { x: 0, y: 0, width: 700, height: 100 },
    { x: 0, y: 212, width: 700, height: 388 },
    ...Array.from({ length: 1024 }, (_, i) => ({ x: i % 500, y: 270 + i / 4, width: 168, height: 112 })),
  ];
  assert.deepEqual(planDrop(["a"], area, occupied), [{ file: "a", x: 266, y: 100 }]);
});

test("视口被占满或小于单张卡时，整组在画板上有确定的空位", () => {
  const paths = ["a", "b", "c"];
  const occupied = Array.from({ length: 4096 }, (_, i) => ({
    x: (i % 64) * 182, y: Math.floor(i / 64) * 126, width: 168, height: 112,
  }));
  for (const width of [800, 100]) {
    const area = { x: 250, y: 200, width, height: 500 };
    const cards = planDrop(paths, area, occupied);
    checkDrop(cards, paths, occupied);
    assert.deepEqual(cards, planDrop(paths, area, [...occupied].reverse()));
  }
});

test("整堆放上画板时按窗口比例换行，缩放后能看到首尾两张", () => {
  const paths = Array.from({ length: 97 }, (_, i) => `笔记${i}.md`);
  const area = { x: 0, y: 0, width: 1076, height: 584 };
  const cards = planDrop(paths, area, []);
  checkDrop(cards, paths, []);
  const width = Math.max(...cards.map((c) => c.x)) - cards[0].x + 168;
  const height = cards[cards.length - 1].y - cards[0].y + 112;
  assert.ok(width * 0.35 <= area.width && height * 0.35 <= area.height - 90);
});
