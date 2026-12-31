import { Notice, setIcon } from "obsidian";
import type { TFile } from "obsidian";
import type HaooCardbox from "../main";
import type { Shelf } from "../ui/shelf";
import { assignDomain, undoDomain } from "./domain-edit";
import type { DomainChange } from "./domain-edit";

interface Entry {
  name: string;
  prefix: string;
  changes: DomainChange[];
  failed: { file: TFile; message: string }[];
  undoing: boolean;
}

/** 一次归类是一笔独立的标签修改。连续归类时，浮条从最近一笔依次撤回。 */
export class Organizer {
  private bar: HTMLElement;
  private label: HTMLElement;
  private undo: HTMLButtonElement;
  private retry: HTMLButtonElement;
  private stack: Entry[] = [];
  private timer?: number;
  private generation = 0;

  constructor(private plugin: HaooCardbox, private shelf: Shelf) {
    this.bar = shelf.root.createDiv({ cls: "sk-undo" });
    this.bar.hide();
    this.label = this.bar.createSpan({ attr: { role: "status", "aria-live": "polite" } });
    this.undo = this.bar.createEl("button", { text: "撤回" });
    this.retry = this.bar.createEl("button", { text: "重试" });
    const close = this.bar.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "关闭提示" } });
    setIcon(close, "x");
    close.onclick = () => this.dismiss();
    this.bar.onkeydown = (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      this.dismiss();
    };
    this.bar.onmouseenter = () => this.pause();
    this.bar.onmouseleave = () => this.resume();
    this.bar.addEventListener("focusin", () => this.pause());
    this.bar.addEventListener("focusout", () => queueMicrotask(() => this.resume()));
  }

  private get latest(): Entry | undefined {
    return this.stack[this.stack.length - 1];
  }

  assign(files: TFile[], name: string): void {
    const entry: Entry = { name, prefix: this.plugin.settings.domainPrefix, changes: [], failed: [], undoing: false };
    this.write(entry, files);
  }

  private write(entry: Entry, files: TFile[]): void {
    const generation = this.generation;
    this.plugin.queueDomainEdit(async () => {
      if (entry.prefix !== this.plugin.settings.domainPrefix) {
        if (this.latest === entry) this.show();
        new Notice("领域前缀已更改，请重新选择卡堆。");
        return;
      }
      if (generation === this.generation) this.shelf.keepOrder(true);
      const { changes, failed } = await assignDomain(this.plugin.app, files, entry.prefix, entry.name);
      if (changes.length) this.plugin.scheduleRebuild();
      if (generation !== this.generation) return;
      entry.changes.push(...changes);
      entry.failed = failed;
      if (this.latest !== entry) this.stack.push(entry);
      this.show();
    });
  }

  private revert(entry: Entry): void {
    this.pause();
    if (this.bar.matches(":focus-within")) this.shelf.focus();
    entry.undoing = true;
    this.undo.disabled = this.retry.disabled = true;
    this.plugin.queueDomainEdit(async () => {
      const { failed } = await undoDomain(this.plugin.app, entry.changes);
      this.plugin.scheduleRebuild();
      const index = this.stack.indexOf(entry);
      if (index < 0) return;
      entry.failed = failed;
      if (!failed.length) this.stack.splice(index, 1);
      this.show();
    });
  }

  private show(): void {
    const entry = this.latest;
    if (!entry) { this.dismiss(true); return; }
    const { name, changes, failed, undoing } = entry;
    const label = this.plugin.piles().find((p) => !p.pending && p.name === name)?.label ?? name;
    const count = changes.length;
    const messages: string[] = [];
    if (count && !undoing) messages.push(`${count} 张卡已归入「${label}」`);
    else if (!failed.length) messages.push(`已在「${label}」中`);
    if (failed.length) messages.push(`${failed.length} 张${undoing ? "撤回" : "归类"}失败`);
    this.label.setText(messages.join("，"));
    this.label.title = failed.length ? failed.map((f) => `${f.file.basename}（${f.message}）`).join("、") : `#${entry.prefix}${name}`;
    this.undo.toggle(count > 0 && !undoing);
    this.undo.disabled = false;
    this.undo.onclick = () => this.revert(entry);
    this.retry.toggle(!!failed.length);
    this.retry.disabled = false;
    this.retry.onclick = () => {
      if (this.bar.matches(":focus-within")) this.shelf.focus();
      this.retry.disabled = this.undo.disabled = true;
      if (undoing) this.revert(entry);
      else this.write(entry, failed.map((f) => f.file));
    };
    const visible = this.bar.isShown();
    this.bar.inert = false;
    this.bar.getAnimations().forEach((a) => a.cancel());
    this.bar.show();
    if (!visible) this.bar.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150 });
    this.resume();
  }

  private pause(): void {
    this.bar.win.clearTimeout(this.timer);
  }

  private resume(): void {
    this.pause();
    if (!this.latest || this.bar.matches(":hover, :focus-within") || this.latest.failed.length) return;
    this.timer = this.bar.win.setTimeout(() => {
      if (this.latest?.changes.length) this.dismiss();
      else { this.stack.pop(); this.show(); }
    }, this.latest?.changes.length ? 8000 : 2500);
  }

  private dismiss(rebuilding = false): void {
    if (this.bar.matches(":focus-within")) this.shelf.focus();
    this.pause();
    this.stack = [];
    this.shelf.keepOrder(false);
    if (!rebuilding) this.shelf.render();
    this.bar.inert = true;
    const fade = this.bar.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140 });
    fade.onfinish = () => { if (!this.stack.length) this.bar.hide(); };
  }

  clear(): void {
    this.generation++;
    this.pause();
    this.stack = [];
    this.shelf.keepOrder(false);
    this.bar.hide();
  }
}
