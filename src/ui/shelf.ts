import { Menu, setIcon } from "obsidian";
import { SWATCHES, domainName, inkOf } from "../core";
import type { Pile, Swatch, VaultNote } from "../core";
import type { DropTarget } from "./canvas";
import { makeCard, pose, reducedMotion } from "./card";
import { FolderMotion, peekPose } from "./folder-motion";
import { Spread, pileKey } from "./spread";

export interface ShelfHost {
  piles(): Pile[];
  cards(): VaultNote[];
  prefix(): string;
  onBoard(path: string): boolean;
  drop(paths: string[], target?: DropTarget, keepOpen?: boolean): HTMLElement[];
  preview(paths: string[], target: DropTarget): void;
  clearPreview(): void;
  focusBoard(): void;
  organize(paths: string[], domain?: string): void;
  color(pile: string): Swatch;
  setColor(pile: string, id: string | null): void;
  setDefaultColor(id: string): void;
}

interface Folder {
  pile: Pile;
  el: HTMLElement;
  button: HTMLButtonElement;
  back: HTMLElement;
  front: HTMLElement;
}

export class Shelf {
  readonly layer: HTMLElement;
  readonly motion: FolderMotion;
  private bar: HTMLElement;
  private strip: HTMLElement;
  private folders: Folder[] = [];
  private spread: Spread | null = null;
  private sig = "";
  private highlighted?: Folder;
  private fade?: Animation;
  private holdOrder = false;
  private needsRender = false;
  private returnTo?: HTMLElement;
  private picker?: { row: HTMLElement; filter(): void; choose(name: string): void; cancel(): void };

  constructor(readonly root: HTMLElement, readonly host: ShelfHost) {
    this.motion = new FolderMotion(root, () => { if (this.needsRender) this.render(); });
    this.bar = root.createDiv({ cls: "sk-shelf" });
    this.strip = this.bar.createDiv({ cls: "sk-strip" });
    this.layer = root.createDiv({ cls: "sk-layer" });
    this.strip.onscroll = () => this.motion.checkAnchors();
    root.addEventListener("pointerdown", (e) => {
      if (this.picker && !(e.target as Element).closest(".sk-shelf, .sk-organize-button, .sk-file-cards")) {
        this.cancelPick(false);
      }
    }, true);
    this.strip.addEventListener("wheel", (e) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      this.strip.scrollLeft += e.deltaY;
      e.preventDefault();
    }, { passive: false });
  }

  /** 浮条仍可撤回时保留原来的目标位置，包括刚刚清空的待归类槽位。 */
  keepOrder(hold: boolean): void {
    this.holdOrder = hold;
  }

  private displayPiles(): Pile[] {
    const piles = this.host.piles();
    if (!this.holdOrder) return piles;
    const pending = new Map(piles.map((p) => [pileKey(p), p]));
    const ordered: Pile[] = [];
    for (const { pile } of this.folders) {
      const key = pileKey(pile);
      const updated = pending.get(key);
      if (updated) ordered.push(updated);
      else if (pile.pending) ordered.push({ ...pile, count: 0, cards: [] });
      pending.delete(key);
    }
    return ordered.concat([...pending.values()]);
  }

  render(): void {
    // 写入标签可能早于纸卡插回完成。等夹口的动作结束再更新计数和排列。
    this.needsRender = this.motion.busy;
    if (this.needsRender) return;
    const piles = this.displayPiles();
    // 只复用文件夹外观；内容始终取最新快照，改名和换标签后也能搜到。
    const sig = JSON.stringify([this.host.prefix(), piles.map((p) => [pileKey(p), p.count, p.cards.slice(0, 3)])]);
    if (sig !== this.sig) {
      this.clearFolder();
      this.sig = sig;
      const scroll = this.strip.scrollLeft;
      const before = new Map(this.folders.map((f) => [pileKey(f.pile), f.el.getBoundingClientRect().left]));
      const restore = this.folders.find((f) => this.returnTo === f.button);
      const focused = this.folders.find((f) => f.button === this.root.doc.activeElement);
      this.strip.empty();
      this.folders = piles.map((p) => this.makeFolder(p));
      this.root.toggleClass("sk-no-piles", !piles.length);
      if (!piles.length) {
        const empty = this.strip.createDiv({ cls: "sk-shelf-empty" });
        setIcon(empty.createSpan(), "folder-open");
        empty.createSpan({ text: `添加后可归入卡堆，也可在笔记中标记 #${this.host.prefix()}城市观察` });
      }
      this.strip.scrollLeft = scroll;
      this.paint();
      this.picker?.filter();
      for (const f of this.folders) {
        const key = pileKey(f.pile);
        if (restore && key === pileKey(restore.pile)) this.returnTo = f.button;
        if (focused && key === pileKey(focused.pile)) f.button.focus({ preventScroll: true });
      }
      if (before.size && !this.picker) this.reposition(before);
    } else {
      this.folders.forEach((f, i) => { f.pile = piles[i]; });
    }
    this.spread?.refresh();
  }

  /** 归类会改变顺序，也可能移走最后一个待归类文件夹。让其余文件夹从原位补上空缺。 */
  private reposition(before: Map<string, number>): void {
    const strip = this.strip.getBoundingClientRect();
    const reduced = reducedMotion(this.root);
    const positions = this.folders.map((f) => f.el.getBoundingClientRect());
    this.folders.forEach(({ el, pile }, i) => {
      const old = before.get(pileKey(pile));
      const r = positions[i];
      if (!r.width || r.right < strip.left || r.left > strip.right) return;
      if (old === undefined) {
        el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160 });
      } else if (old !== r.left && !reduced) {
        const dx = (old - r.left) * 190 / r.width;
        el.animate([{ transform: `translateX(${dx}px)` }, { transform: "none" }],
          { duration: 280, easing: "cubic-bezier(.2,.8,.2,1)" });
      }
    });
  }

  private makeFolder(pile: Pile): Folder {
    const el = this.strip.createDiv({ cls: "sk-folder" });
    el.dataset.pile = pile.name;
    el.toggleClass("sk-pending", !!pile.pending);
    const back = el.createDiv({ cls: "sk-f-back" });
    const cards = el.createDiv({ cls: "sk-f-cards", attr: { "aria-hidden": "true" } });
    const front = el.createDiv({ cls: "sk-f-front", attr: { "aria-hidden": "true" } });
    const rim = front.createSvg("svg", { attr: { viewBox: "0 0 190 104", "aria-hidden": "true" } });
    rim.createSvg("path", { attr: { d: "M2 30 Q2 20 14 20 L96 20 Q107 20 113 11 L119 4 Q122 1.5 128 1.5 L176 1.5 Q188.5 1.5 188.5 14", fill: "none", stroke: "rgba(255,255,255,.28)", "stroke-width": "1" } });
    const title = front.createSpan({ cls: "sk-f-name" });
    if (pile.pending) setIcon(title.createSpan(), "inbox");
    title.createSpan({ text: pile.name });
    front.createSpan({ cls: "sk-f-count", text: pile.pending ? `全库 · ${pile.count} 张` : `${pile.count} 张` });
    const button = el.createEl("button", {
      cls: "sk-folder-hit",
      attr: { type: "button", "aria-expanded": "false", "aria-label": `${pile.name}，${pile.count} 张` },
    });
    button.disabled = !pile.count;
    const peeks = pile.cards.slice(0, 3).map((note, i) => {
      const card = makeCard(note, note.path, pile.name);
      card.addClass("sk-peek");
      pose(card, peekPose(i, false), 0);
      cards.appendChild(card);
      return card;
    });
    const f = { pile, el, button, back, front };
    const lift = (up: boolean) => peeks.forEach((card, i) => pose(card, peekPose(i, up && !reducedMotion(el)), 260));
    el.addEventListener("mouseenter", () => lift(!this.picker && !el.matches(".is-open, .is-flying, .is-receiving")));
    el.addEventListener("mouseleave", () => lift(false));
    button.onclick = () => {
      if (this.picker) this.picker.choose(f.pile.name);
      else if (this.spread?.key === pileKey(f.pile)) this.close();
      else this.open(f.pile);
    };
    if (!pile.pending) button.oncontextmenu = (e) => { e.preventDefault(); this.colorMenu(pile.name, e); };
    return f;
  }

  openAll(target?: DropTarget): void {
    this.open(undefined, target);
  }

  private open(pile?: Pile, target?: DropTarget): void {
    this.cancelPick(false);
    if (!this.spread) {
      this.fade?.cancel();
      this.layer.empty();
      this.layer.inert = false;
      this.returnTo = this.root.querySelector<HTMLElement>(".sk-add:focus, .sk-folder-hit:focus") ?? undefined;
      this.root.addClass("sk-spread-open");
      this.root.querySelector(".sk-board")?.setAttribute("inert", "");
      this.spread = new Spread(this);
      this.fade = this.layer.animate([{ opacity: 0 }, { opacity: 1 }], { duration: reducedMotion(this.root) ? 150 : 230 });
    }
    this.spread.open(pile, target);
  }

  markOpen(key: string): HTMLElement | undefined {
    let anchor: HTMLElement | undefined;
    for (const f of this.folders) {
      const active = key === pileKey(f.pile);
      if (active) anchor = f.el;
      f.el.toggleClass("is-dim", !!key && key !== "all" && !active);
      f.el.toggleClass("is-open", active);
      f.button.setAttribute("aria-expanded", String(active));
    }
    return anchor;
  }

  folder(key: string): HTMLElement | undefined {
    return this.folders.find((f) => pileKey(f.pile) === key)?.el;
  }

  close(focusBoard = true): void {
    this.cancelPick(false);
    if (!focusBoard) {
      this.needsRender = false;
      this.motion.stop();
      this.fade?.cancel();
      this.layer.empty();
    }
    if (!this.spread) return;
    this.spread.close(focusBoard);
    this.spread = null;
    this.markOpen("");
    this.root.removeClass("sk-spread-open");
    this.layer.inert = true;
    this.root.querySelector(".sk-board")?.removeAttribute("inert");
    if (focusBoard) {
      const opacity = this.layer.win.getComputedStyle(this.layer).opacity;
      this.fade?.cancel();
      const fade = this.fade = this.layer.animate([{ opacity }, { opacity: 0 }], { duration: 150, fill: "forwards" });
      fade.onfinish = () => {
        if (this.fade !== fade) return;
        this.layer.empty();
        fade.cancel();
      };
      if (this.returnTo?.isConnected && this.returnTo.isShown() && !this.returnTo.matches(":disabled")) this.returnTo.focus({ preventScroll: true });
      else if (this.root.isShown()) this.host.focusBoard();
    }
    this.returnTo = undefined;
  }

  isOpen(): boolean { return !!this.spread; }
  refreshOn(): void { this.spread?.refreshOn(); }
  focus(): void {
    if (this.spread) this.spread.focus();
    else this.host.focusBoard();
  }

  /** 不知道目标时，直接在卡堆栏里选现有文件夹，也可以输入新领域。 */
  pickDomain(count: number, assign: (name: string) => void): void {
    if (this.cancelPick()) return;
    this.motion.stop();
    const scroll = this.strip.scrollLeft;
    const prefix = this.host.prefix();
    const row = this.bar.createDiv({ cls: "sk-destination" });
    row.createSpan({ cls: "sk-destination-title", text: `将 ${count} 张卡归入` });
    const input = row.createEl("input", {
      attr: { type: "search", placeholder: "查找或新建卡堆", "aria-label": "查找或新建卡堆" },
    });
    const submit = row.createEl("button", { cls: "sk-new-pile" });
    const cancel = row.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "取消归类" } });
    setIcon(cancel, "x");
    const choose = (name: string) => {
      this.cancelPick();
      if (name && prefix === this.host.prefix()) assign(name);
    };
    const target = () => {
      const raw = input.value.trim();
      return this.folders.some((f) => !f.pile.pending && f.pile.name === raw) ? raw : domainName(raw, prefix);
    };
    const filter = () => {
      if (prefix !== this.host.prefix()) { this.cancelPick(); return; }
      const name = target();
      const tag = prefix + name;
      const valid = !!name && /^[\p{L}\p{M}\p{N}_/-]+$/u.test(tag) && !/\/{2}|^\/|\/$|^\d+$/u.test(tag);
      const exists = this.folders.some((f) => !f.pile.pending && f.pile.name === name);
      for (const f of this.folders) {
        f.el.toggle(!name || (!f.pile.pending && f.pile.name.toLowerCase().includes(name.toLowerCase())));
        f.button.disabled = !!f.pile.pending;
        f.el.toggleClass("is-dim", false);
      }
      input.setAttribute("aria-invalid", String(!!name && !valid));
      submit.toggle(!!name);
      submit.disabled = !valid;
      submit.setText(!valid ? "名称无效" : exists ? "归入" : "新建并归入");
      submit.setAttribute("aria-label", valid ? `归入 #${tag}` : "使用文字、数字、短横线或下划线，嵌套领域用 / 分隔");
    };
    input.oninput = filter;
    input.onkeydown = (e) => {
      if (e.isComposing) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        this.folders.find((f) => !f.button.disabled && f.el.isShown())?.button.focus();
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (!submit.disabled) submit.click();
      }
    };
    submit.onclick = () => choose(target());
    cancel.onclick = () => this.cancelPick();
    this.picker = { row, filter, choose, cancel: () => {
      this.folders.forEach((f) => {
        f.el.show();
        f.button.disabled = !f.pile.count;
      });
      this.strip.scrollLeft = scroll;
      this.markOpen(this.spread?.key ?? "");
    } };
    this.root.addClass("sk-picking");
    filter();
    input.focus({ preventScroll: true });
  }

  cancelPick(focus = true): boolean {
    if (!this.picker) return false;
    this.root.removeClass("sk-picking");
    this.picker.row.remove();
    this.picker.cancel();
    this.picker = undefined;
    if (focus) this.focus();
    return true;
  }

  receive(domain: string, paper: HTMLElement): void {
    const folder = this.folder("domain:" + domain);
    if (folder) this.motion.receive(folder, paper);
  }

  dragging(on: boolean): void {
    if (on) this.fade?.cancel();
    this.root.toggleClass("sk-dragging", on);
    if (!on) {
      this.host.clearPreview();
      this.clearFolder();
    }
  }

  /** 松手时先看清纸卡落入的空位，再让同一批候选卡淡回。 */
  revealDrop(): void {
    if (!this.spread || reducedMotion(this.root)) return;
    this.fade?.cancel();
    this.fade = this.layer.animate([{ opacity: 0 }, { opacity: 0, offset: .46 }, { opacity: 1 }],
      { duration: 390, easing: "ease-in-out" });
  }

  overBoard(x: number, y: number): boolean {
    const r = this.root.getBoundingClientRect();
    return x >= r.left && x < r.right && y >= r.top && y < this.bar.getBoundingClientRect().top;
  }

  folderAt(x: number, y: number): HTMLElement | undefined {
    const bar = this.bar.getBoundingClientRect();
    const target = y >= bar.top && y < bar.bottom && x >= bar.left && x < bar.right
      ? this.folders.find(({ pile, el }) => {
        if (pile.pending) return false;
        const r = el.getBoundingClientRect();
        return x >= r.left && x < r.right && y >= r.top && y < r.bottom;
      }) : undefined;
    if (target !== this.highlighted) {
      this.clearFolder();
      this.highlighted = target;
      target?.el.addClass("is-target");
    }
    return target?.el;
  }

  clearFolder(): void {
    this.highlighted?.el.removeClass("is-target");
    this.highlighted = undefined;
  }

  paint(): void {
    this.folders.forEach((f) => {
      const s = f.pile.pending ? SWATCHES[2] : this.host.color(f.pile.name);
      for (const n of [f.back, f.front]) { n.style.setProperty("--fc", s.hex); n.dataset.ink = inkOf(s.hex); }
    });
  }

  private colorMenu(name: string, e: MouseEvent): void {
    const m = new Menu(), cur = this.host.color(name);
    SWATCHES.forEach((s) => m.addItem((i) => i.setTitle(s.name).setChecked(s.id === cur.id).onClick(() => this.host.setColor(name, s.id))));
    m.addSeparator();
    m.addItem((i) => i.setTitle(`所有文件夹都用「${cur.name}」`).setIcon("palette").onClick(() => this.host.setDefaultColor(cur.id)));
    m.showAtMouseEvent(e);
  }
}
