import type { NoteType, Pile, VaultNote } from "./types";

/** 兼容闪念笔记的旧名称，无法识别的值统一归入未分类。 */
export function noteTypeOf(fmType: unknown): NoteType {
  if (typeof fmType !== "string") return "uncategorized";
  switch (fmType.trim().toLowerCase()) {
    case "literature":
      return "literature";
    case "permanent":
      return "permanent";
    case "fleeting":
    case "flash":
    case "闪念":
      return "fleeting";
    default:
      return "uncategorized";
  }
}

/** 领域前缀忽略大小写，领域名称保留用户写法与首次出现的顺序。 */
export function domainsOf(tags: string[], prefix = "domain/"): string[] {
  const domains = new Set<string>();
  const normalizedPrefix = prefix.toLowerCase();
  for (const tag of tags) {
    const bare = tag.replace(/^#/u, "");
    if (!bare.toLowerCase().startsWith(normalizedPrefix)) continue;
    const domain = bare.slice(prefix.length);
    if (domain) domains.add(domain);
  }
  return [...domains];
}

/** 文件夹上可以读到原名，写入 Obsidian 标签时用短横线连接单词。 */
export function folderDomain(label: string): string {
  return label.trim().replace(/\s+/gu, "-");
}

export function validDomain(name: string, prefix: string): boolean {
  const tag = prefix + name;
  return !!name && /^[\p{L}\p{M}\p{N}_/-]+$/u.test(tag) && !/\/{2}|^\/|\/$|^\d+$/u.test(tag);
}

/** 待归类只收录已经上过画板、仍被引用的无领域笔记，每篇只出现一次。 */
export function buildPiles(notes: VaultNote[], onBoards?: ReadonlySet<string>, folders: readonly string[] = []): Pile[] {
  const piles = new Map<string, Pile>();
  const pending: VaultNote[] = [];
  for (const note of notes) {
    if (note.isBoard) continue;
    if (!note.domains.length && onBoards?.has(note.path)) pending.push(note);
    for (const domain of new Set(note.domains)) {
      let pile = piles.get(domain);
      if (!pile) {
        pile = { name: domain, count: 0, cards: [] };
        piles.set(domain, pile);
      }
      pile.cards.push(note);
      pile.count++;
    }
  }
  const sorted = [...piles.values()].sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh"),
  );
  // 空夹按创建顺序留在末尾。第一张卡归入后，同名领域接管原来的位置和标题。
  for (const label of folders) {
    const name = folderDomain(label);
    if (!name) continue;
    let pile = piles.get(name);
    if (!pile) {
      pile = { name, count: 0, cards: [] };
      piles.set(name, pile);
      sorted.push(pile);
    }
    if (name !== label) pile.label = label;
  }
  if (pending.length) sorted.unshift({ name: "待归类", pending: true, count: pending.length, cards: pending });
  for (const pile of sorted) pile.cards.sort((a, b) => a.title.localeCompare(b.title, "zh"));
  return sorted;
}

type Tag = string | number;

/** 兼容 Obsidian 的单值、旧逗号分隔写法和列表。不能识别的原属性交给用户处理。 */
function tagValues(tags: unknown): Tag[] {
  const values: unknown = typeof tags === "string" ? tags.split(/[,\s]+/u).filter(Boolean) : tags ?? [];
  if (!Array.isArray(values) || values.some((v) => typeof v !== "string" && typeof v !== "number")) {
    throw new Error("笔记的 tags 属性格式异常，请先改为标签列表。");
  }
  return values as Tag[];
}

/** 只有实际新增才返回 added，避免把已归类的单值改写成列表。 */
export function planDomainTag(tags: unknown, prefix: string, name: string): { tags: Tag[]; added?: string } {
  const existing = tagValues(tags);
  if (domainsOf(existing.map((v) => String(v).trim()), prefix).includes(name)) return { tags: existing };
  const added = prefix + name;
  return { tags: [...existing, added], added };
}

export function withDomainTag(tags: unknown, prefix: string, name: string): Tag[] {
  return planDomainTag(tags, prefix, name).tags;
}

/** 优先移除写入的那一项。后来改成了字符串时，保留其他标签之间原来的分隔符。 */
export function withoutDomainTag(tags: unknown, added: string, before: unknown): unknown {
  const values = tagValues(tags);
  let index = values.indexOf(added);
  if (index < 0) index = values.indexOf(`#${added}`);
  if (index < 0) return tags;

  if (typeof tags === "string") {
    const tokens = [...tags.matchAll(/[^,\s]+/gu)];
    const left = tags.slice(0, tokens[index].index);
    if (index === tokens.length - 1) return left.replace(/[,\s]+$/u, "");
    return left + tags.slice(tokens[index + 1].index);
  }

  const remaining = values.slice();
  remaining.splice(index, 1);
  // 只有列表仍与归类时一致，才恢复缺失、空值或原始字符串。
  if (!Array.isArray(before) && index === remaining.length && values[index] === added) {
    const original = tagValues(before);
    if (original.length === remaining.length && original.every((v, i) => v === remaining[i])) return before;
  }
  return remaining;
}

/** 允许输入领域名、嵌套领域或带前缀的完整标签。 */
export function domainName(value: string, prefix: string): string {
  const bare = value.trim().replace(/^#/, "");
  return bare.toLowerCase().startsWith(prefix.toLowerCase()) ? bare.slice(prefix.length) : bare;
}

/** 只拆分约定的日期与笔记类型前缀，其他标题完整保留。 */
export function splitTitle(title: string): { prefix: string; title: string } {
  const match = title.match(/^(\d{8}_[^_]+_)(.+)$/u);
  return match
    ? { prefix: match[1].slice(0, -1).replace(/_/gu, " · "), title: match[2] }
    : { prefix: "", title };
}
