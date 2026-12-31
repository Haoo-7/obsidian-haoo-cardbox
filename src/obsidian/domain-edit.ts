import type { App, TFile } from "obsidian";
import { domainsOf, isBoardNote, planDomainTag, withoutDomainTag } from "../core";

export interface DomainChange {
  file: TFile;
  added: string;
  before: unknown;
  undone?: boolean;
}

type Failure = { file: TFile; message: string };

function checkFile(app: App, file: TFile): void {
  if (file.extension !== "md" || app.vault.getAbstractFileByPath(file.path) !== file) {
    throw new Error("找不到原笔记");
  }
}

/** 回调抛错会中止 processFrontMatter，跳过时也避免重新序列化原属性。 */
const unchanged = new Error("标签无变化");

async function editTags(app: App, file: TFile, edit: (tags: unknown) => unknown): Promise<void> {
  checkFile(app, file);
  try {
    await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
      // 等待写入期间文件可能被替换，改名后的同一 TFile 仍可编辑。
      checkFile(app, file);
      if (isBoardNote(fm)) throw new Error("画板笔记无法归入卡堆");
      const next = edit(fm.tags);
      if (next === fm.tags) throw unchanged;
      if (next === undefined) delete fm.tags;
      else fm.tags = next;
    });
  } catch (error) {
    if (error !== unchanged) throw error;
  }
}

export async function assignDomain(
  app: App,
  files: TFile[],
  prefix: string,
  name: string,
): Promise<{ changes: DomainChange[]; failed: Failure[] }> {
  const changes: DomainChange[] = [];
  const failed: Failure[] = [];
  for (const file of new Set(files)) {
    try {
      // 缓存只用于正文中的标签，属性以原子写入时读到的值为准。
      const inline = app.metadataCache.getFileCache(file)?.tags?.map((t) => t.tag) ?? [];
      if (domainsOf(inline, prefix).includes(name)) continue;
      let change: DomainChange | undefined;
      await editTags(app, file, (tags) => {
        const plan = planDomainTag(tags, prefix, name);
        if (plan.added === undefined) return tags;
        change = { file, added: plan.added, before: tags };
        return plan.tags;
      });
      if (change) changes.push(change);
    } catch (error) {
      failed.push({ file, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return { changes, failed };
}

export async function undoDomain(app: App, changes: DomainChange[]): Promise<{ failed: Failure[] }> {
  const failed: Failure[] = [];
  for (const change of changes) {
    if (change.undone) continue;
    const { file, added, before } = change;
    try {
      await editTags(app, file, (tags) => withoutDomainTag(tags, added, before));
      // 整批重试时，已经撤回的笔记可能又被手动归入同一领域。
      change.undone = true;
    } catch (error) {
      failed.push({ file, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return { failed };
}
