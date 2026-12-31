import assert from "node:assert/strict";
import { test } from "node:test";
import type { App, TFile } from "obsidian";
import { buildPiles, domainName, domainsOf, noteTypeOf, splitTitle, withDomainTag } from "../src/core";
import type { VaultNote } from "../src/core";
import { assignDomain, undoDomain } from "../src/obsidian/domain-edit";

function note(title: string, domains: string[], isBoard = false): VaultNote {
  return { path: `${title}.md`, title, type: "permanent", domains, isBoard };
}

test("笔记类型识别三种标准名称，忽略两端空格和大小写", () => {
  assert.equal(noteTypeOf(" Literature "), "literature");
  assert.equal(noteTypeOf("PERMANENT"), "permanent");
  assert.equal(noteTypeOf("\tFleeting\n"), "fleeting");
});

test("笔记类型兼容 flash 和闪念", () => {
  assert.equal(noteTypeOf(" FLASH "), "fleeting");
  assert.equal(noteTypeOf(" 闪念 "), "fleeting");
});

test("未知、空值和非字符串的笔记类型均为未分类", () => {
  for (const value of ["", " ", "文献", "unknown", null, undefined, false, 1, [], {}]) {
    assert.equal(noteTypeOf(value), "uncategorized");
  }
});

test("领域标签可以带井号，前缀比较忽略大小写", () => {
  assert.deepEqual(domainsOf(["#DOMAIN/辽史", "Domain/宋史", "other/元史"]), ["辽史", "宋史"]);
});

test("领域名称保留嵌套路径与大小写，去重并保留首次出现顺序", () => {
  assert.deepEqual(
    domainsOf(["domain/History/辽", "#domain/History/辽", "domain/history/辽", "domain/艺术", "domain/"]),
    ["History/辽", "history/辽", "艺术"],
  );
});

test("领域前缀支持自定义，没有领域时返回空数组", () => {
  assert.deepEqual(domainsOf(["#TOPIC/A/B", "topic/C", "domain/D"], "topic/"), ["A/B", "C"]);
  assert.deepEqual(domainsOf([]), []);
  assert.deepEqual(domainsOf(["domain/", "#domain/", "unrelated"]), []);
});

test("同一卡片的多个领域分别形成卡堆", () => {
  const card = note("契丹婚姻制度", ["历史", "社会"]);
  const piles = buildPiles([card]);
  assert.equal(piles.length, 2);
  for (const pile of piles) {
    assert.equal(pile.count, 1);
    assert.deepEqual(pile.cards, [card]);
  }
});

test("同一卡片重复的领域不会在卡堆内重复计数", () => {
  const card = note("韩德让", ["历史", "历史"]);
  assert.deepEqual(buildPiles([card]), [{ name: "历史", count: 1, cards: [card] }]);
});

test("卡堆内的卡片按中文标题排序", () => {
  const titles = ["中", "阿", "波"];
  const piles = buildPiles(titles.map((title) => note(title, ["历史"])));
  assert.deepEqual(piles[0].cards.map((card) => card.title), ["阿", "波", "中"]);
});

test("卡堆先按卡片数降序，同数时按中文领域名称排序", () => {
  const piles = buildPiles([
    note("甲", ["中", "波", "阿"]),
    note("乙", ["中"]),
  ]);
  assert.deepEqual(piles.map(({ name, count }) => ({ name, count })), [
    { name: "中", count: 2 },
    { name: "阿", count: 1 },
    { name: "波", count: 1 },
  ]);
});

test("归堆排除画板笔记和没有领域的笔记", () => {
  assert.deepEqual(buildPiles([note("画板", ["历史"], true), note("未归领域", [])]), []);
});

test("手动创建的空夹保留顺序，首张笔记归入时合并同名领域，撤回后仍显示原名", () => {
  const folders = ["音乐", "Retro tech", "待归类"];
  const pending = note("草稿", []);
  const refs = new Set([pending.path]);
  const empty = buildPiles([pending], refs, folders);
  assert.deepEqual(empty.map((p) => [p.name, p.count]), [
    ["待归类", 1], ["音乐", 0], ["Retro-tech", 0], ["待归类", 0],
  ]);
  pending.domains = ["Retro-tech"];
  const filled = buildPiles([pending], refs, folders);
  assert.equal(filled.length, 3);
  assert.deepEqual(filled[0], { name: "Retro-tech", label: "Retro tech", count: 1, cards: [pending] });
  pending.domains = [];
  assert.deepEqual(buildPiles([pending], refs, folders), empty);
});

test("待归类只汇集被画板引用的无领域笔记，和同名领域相互独立", () => {
  const pending = note("沿河散步", []);
  const named = note("手动命名", ["待归类"]);
  const board = note("画板", [], true);
  const refs = new Set([pending.path, named.path, board.path]);
  const notes = [note("未上板", []), pending, named, board];
  assert.deepEqual(buildPiles(notes, refs), [
    { name: "待归类", count: 1, pending: true, cards: [pending] },
    { name: "待归类", count: 1, cards: [named] },
  ]);
  pending.domains.push("城市");
  assert.ok(buildPiles(notes, refs).every((pile) => !pile.pending));
  pending.domains = [];
  refs.delete(pending.path);
  assert.ok(buildPiles(notes, refs).every((pile) => !pile.pending));
});

test("归类保留已有标签，兼容旧单值与重复提交，异常属性不能被覆盖", () => {
  const tag = "主题/城市/交通";
  const add = (tags: unknown) => withDomainTag(tags, "主题/", "城市/交通");
  assert.equal(domainName(" #主题/城市/交通 ", "主题/"), "城市/交通");
  assert.equal(domainName("城市/交通", "主题/"), "城市/交通");
  assert.deepEqual(add(undefined), [tag]);
  assert.deepEqual(add("历史, 行走"), ["历史", "行走", tag]);
  const existing = Object.freeze(["#旅行", 2026, "主题/书店"]);
  const updated = add(existing);
  assert.deepEqual(updated, [...existing, tag]);
  assert.deepEqual(add(updated), updated);
  assert.deepEqual(withDomainTag(["#Domain/A"], "domain/", "A"), ["#Domain/A"]);
  assert.deepEqual(withDomainTag(["domain/AI"], "domain/", "ai"), ["domain/AI", "domain/ai"]);
  assert.throws(() => add(["历史", { old: "unknown" }]), /tags/u);
});

function source(path: string, fm: Record<string, unknown> = {}, inline: string[] = []) {
  const file = { path, extension: "md" } as TFile;
  return Object.assign(file, { fm, inline, writes: 0, failWrite: false });
}

type Source = ReturnType<typeof source>;

function memoryApp(...files: Source[]): App {
  return {
    vault: { getAbstractFileByPath: (path: string) => files.find((file) => file.path === path) },
    metadataCache: {
      getFileCache: (file: Source) => ({ tags: file.inline.map((tag) => ({ tag })) }),
    },
    fileManager: {
      async processFrontMatter(file: Source, edit: (fm: Record<string, unknown>) => void) {
        const draft = structuredClone(file.fm);
        edit(draft);
        if (file.failWrite) throw new Error("写入失败");
        file.fm = draft;
        file.writes++;
      },
    },
  } as unknown as App;
}

test("批量归入按文件去重，已有的单值、数组和内联标签跳过，领域名区分大小写", async () => {
  const single = source("甲.md", { tags: "读书, #TOPIC/AI/工具" });
  const list = source("乙.md", { tags: ["topic/AI/工具"] });
  const inline = source("丙.md", {}, ["#toPic/AI/工具"]);
  const other = source("丁.md", { tags: ["#topic/ai/工具", 2026] });
  const files = [single, list, inline, other];
  const app = memoryApp(...files);
  const { changes, failed } = await assignDomain(app, [...files, other], "Topic/", "AI/工具");
  assert.deepEqual(failed, []);
  assert.deepEqual(changes.map((c) => c.file), [other]);
  assert.deepEqual(files.map((file) => file.writes), [0, 0, 0, 1]);
  assert.deepEqual(other.fm.tags, ["#topic/ai/工具", 2026, "Topic/AI/工具"]);
  assert.deepEqual(await undoDomain(app, changes), { failed: [] });
  assert.deepEqual(other.fm.tags, ["#topic/ai/工具", 2026]);
});

test("标签未再编辑时，撤回恢复属性缺失、空值、原始字符串或列表，保留后来修改的字段", async () => {
  const originals = [{}, { tags: null }, { tags: "单值" }, { tags: " #读书,   旅行 " }, { tags: [] }];
  const files = originals.map((fm, i) => source(`${i}.md`, fm));
  const app = memoryApp(...files);
  const { changes } = await assignDomain(app, files, "主题/", "城市");
  assert.equal(changes.length, files.length);
  for (const file of files) file.fm.title = "新标题";
  assert.deepEqual(await undoDomain(app, changes), { failed: [] });
  files.forEach((file, i) => assert.deepEqual(file.fm, { ...originals[i], title: "新标题" }));
});

test("后来编辑过标签时只移除一次新增项，保留顺序、重复项、字符串和手动删除", async () => {
  const list = source("甲.md", { tags: "原值" });
  const single = source("乙.md");
  const removed = source("丙.md", { tags: ["旧值"] });
  const reordered = source("丁.md", { tags: "原值" });
  const files = [list, single, removed, reordered];
  const app = memoryApp(...files);
  const { changes } = await assignDomain(app, files, "topic/", "AI");
  list.fm.tags = ["后来", "#topic/AI", "topic/AI", "topic/ai", "topic/AI", 2026];
  single.fm.tags = "新增,  #topic/AI,  旅行  阅读";
  delete removed.fm.tags;
  reordered.fm.tags = ["topic/AI", "原值"];
  assert.deepEqual(await undoDomain(app, changes), { failed: [] });
  assert.deepEqual(list.fm.tags, ["后来", "#topic/AI", "topic/ai", "topic/AI", 2026]);
  assert.equal(single.fm.tags, "新增,  旅行  阅读");
  assert.deepEqual(removed.fm, {});
  assert.equal(removed.writes, 1);
  assert.deepEqual(reordered.fm.tags, ["原值"]);
});

test("写入失败不记入撤回，归入和撤回都可部分成功，整批重试保护已撤回后手动加回的标签", async () => {
  const broken = source("坏属性.md", { tags: [{ key: "值" }] });
  const first = source("甲.md");
  const second = source("乙.md");
  const files = [broken, first, second];
  const app = memoryApp(...files);
  first.failWrite = true;
  const result = await assignDomain(app, files, "domain/", "历史");
  assert.deepEqual(result.failed.map((f) => f.file), [broken, first]);
  assert.equal(result.failed[1].message, "写入失败");
  assert.deepEqual(result.changes.map((c) => c.file), [second]);
  assert.deepEqual(broken.fm.tags, [{ key: "值" }]);
  first.failWrite = false;
  const retry = await assignDomain(app, [first], "domain/", "历史");
  const changes = [...result.changes, ...retry.changes];
  second.failWrite = true;
  assert.deepEqual((await undoDomain(app, changes)).failed, [{ file: second, message: "写入失败" }]);
  assert.deepEqual(second.fm.tags, ["domain/历史"]);
  assert.deepEqual(first.fm, {});
  first.fm.tags = ["domain/历史"];
  second.failWrite = false;
  assert.deepEqual(await undoDomain(app, changes), { failed: [] });
  assert.deepEqual(second.fm, {});
  assert.deepEqual(first.fm.tags, ["domain/历史"]);
});

test("归入和撤回只操作原 Markdown 笔记，跟随改名，拒绝同路径替代文件和中途变成的画板", async () => {
  const renamed = source("旧名.md");
  const deleted = source("删除.md");
  const board = source("画板.md", { "skeuo-board": 1 });
  const attachment = source("附件.pdf");
  attachment.extension = "pdf";
  const converted = source("普通.md");
  const files = [renamed, deleted, converted, board, attachment];
  const result = await assignDomain(memoryApp(...files), files, "domain/", "历史");
  assert.deepEqual(result.failed.map((f) => f.file), [board, attachment]);
  assert.equal(result.changes.length, 3);
  const replacement = source(deleted.path, { tags: ["domain/历史"] });
  renamed.path = "移动/新名.md";
  converted.fm["skeuo-board"] = 1;
  const app = memoryApp(renamed, replacement, converted);
  const { failed } = await undoDomain(app, result.changes);
  assert.deepEqual(failed.map((f) => f.file), [deleted, converted]);
  assert.deepEqual(renamed.fm, {});
  assert.deepEqual(converted.fm.tags, ["domain/历史"]);
  assert.equal((await assignDomain(app, [deleted], "domain/", "地理")).failed[0].file, deleted);
  assert.equal(replacement.writes, 0);
  assert.equal(deleted.writes, 1);
});

test("归堆不改变传入笔记或领域的顺序", () => {
  const notes = [note("中", ["波", "阿"]), note("阿", ["阿"])];
  const before = structuredClone(notes);
  buildPiles(notes);
  assert.deepEqual(notes, before);
});

test("卡片标题拆出日期与笔记类型前缀，保留正文中的下划线", () => {
  assert.deepEqual(splitTitle("20260520_简述_谢缅诺夫《中世纪史》"), {
    prefix: "20260520 · 简述",
    title: "谢缅诺夫《中世纪史》",
  });
  assert.deepEqual(splitTitle("20260520_简述_标题_补充"), {
    prefix: "20260520 · 简述",
    title: "标题_补充",
  });
});

test("不符合完整前缀约定的卡片标题逐字保留", () => {
  for (const title of ["普通标题", "2026052_简述_标题", "20260520__标题", "20260520_简述_", ""]) {
    assert.deepEqual(splitTitle(title), { prefix: "", title });
  }
});
