import { Menu, Notice, setIcon } from "obsidian";
import { SWATCHES, domainName, validDomain } from "../core";
import type { Pile, Swatch, VaultNote } from "../core";
import type { DropTarget } from "./canvas";
import { ease, reducedMotion, time, transitionSurface } from "./motion";
import type { FolderAnimation } from "./motion";
import { Folder, NewFolder, paintFolder } from "./folder";
import { FolderMotion } from "./folder-motion";
import { Spread, pileKey } from "./spread";

export interface ShelfHost {
  piles(): Pile[];
  cards(): VaultNote[];
  prefix(): string;
  folderAnimation(): FolderAnimation;
  setFolder(label: string, keep: boolean): Promise<void>;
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

export class Shelf {
  hideLiterature = false;
  readonly layer: HTMLElement;
  readonly motion: FolderMotion;
  private bar: HTMLElement;
  private strip: HTMLElement;
  private creator: NewFolder;
  private folders: Folder[] = [];
  private spread: Spread | null = null;
  private highlighted?: Folder;
  private fade?: Animation;
  private holdOrder = false;
  private needsRender = false;
  private returnTo?: HTMLElement;
  private picker?: { row: HTMLElement; filter(): void; choose(name: string): void; cancel(): void };

  constructor(readonly root: HTMLElement, readonly host: ShelfHost) {
    this.motion = new FolderMotion(root, () => host.folderAnimation(), () => {
      if (this.needsRender) this.render();
    });
    this.bar = root.createDiv({ cls: "sk-shelf" });
    this.strip = this.bar.createDiv({ cls: "sk-strip" });
    this.creator = new NewFolder(this.strip, this);
    this.paint();
    this.layer = root.createDiv({ cls: "sk-layer" });
    this.strip.onscroll = () => this.motion.checkAnchors();
    root.addEventListener("pointerdown", (e) => {
      if (!this.creator.el.contains(e.target as Node)) this.creator.cancel();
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
    // 按领域复用节点。夹中的卡只移动位置，输入框和横向滚动也能留在原处。
    const previous = new Map(this.folders.map((f) => [pileKey(f.pile), f]));
    const changed = piles.length !== previous.size || piles.some((p, i) => previous.get(pileKey(p)) !== this.folders[i]);
    const before = new Map<string, number>();
    if (changed) {
      this.clearFolder();
      for (const [key, f] of previous) before.set(key, f.el.getBoundingClientRect().left);
    }
    const focused = this.folders.find((f) => f.button === this.root.doc.activeElement);
    this.folders = piles.map((pile, i) => {
      const key = pileKey(pile);
      const folder = previous.get(key) ?? this.makeFolder(pile);
      previous.delete(key);
      folder.update(pile);
      const slot = this.strip.children[i];
      if (slot !== folder.el) this.strip.insertBefore(folder.el, slot);
      return folder;
    });
    for (const f of previous.values()) f.el.remove();
    if (focused?.button.isConnected && focused.button !== this.root.doc.activeElement) {
      focused.button.focus({ preventScroll: true });
    }
    if (changed) this.paint();
    this.picker?.filter();
    if (before.size && !this.picker) this.reposition(before);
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
        if (pile.count && !reduced) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: time.move, easing: ease.out });
      } else if (old !== r.left && !reduced) {
        const dx = (old - r.left) * 190 / r.width;
        el.animate([{ transform: `translateX(${dx}px)` }, { transform: "none" }],
          { duration: time.move, easing: ease.out });
      }
    });
  }

  private makeFolder(pile: Pile): Folder {
    const f = new Folder(this.strip, pile);
    const { button } = f;
    button.onclick = () => {
      if (this.picker) this.picker.choose(f.pile.name);
      else if (this.spread?.key === pileKey(f.pile)) this.close();
      else this.open(f.pile);
    };
    if (!pile.pending) button.oncontextmenu = (e) => { e.preventDefault(); this.colorMenu(f.pile, e); };
    return f;
  }

  openAll(target?: DropTarget): void {
    this.open(undefined, target);
  }

  private open(pile?: Pile, target?: DropTarget): void {
    this.creator.cancel();
    this.cancelPick(false);
    if (!this.spread) {
      this.layer.empty();
      this.layer.inert = false;
      this.returnTo = this.root.querySelector<HTMLElement>(".sk-add:focus, .sk-folder-hit:focus") ?? undefined;
      this.root.addClass("sk-spread-open");
      this.root.querySelector(".sk-board")?.setAttribute("inert", "");
      this.spread = new Spread(this);
      this.fadeLayer(1);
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
    this.creator.cancel();
    this.cancelPick(false, focusBoard);
    if (!focusBoard) {
      this.needsRender = false;
      this.motion.stop();
      this.fade?.cancel();
      this.layer.removeClass("is-revealed");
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
      this.fadeLayer(0);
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
    this.creator.cancel();
    if (this.cancelPick()) return;
    this.motion.stop();
    const scroll = this.strip.scrollLeft;
    const prefix = this.host.prefix();
    this.bar.querySelector(".sk-destination[inert]")?.remove();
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
      const match = this.folders.find(({ pile }) => !pile.pending && (pile.name === raw || pile.label === raw));
      return match?.pile.name ?? domainName(raw, prefix);
    };
    const filter = () => {
      if (prefix !== this.host.prefix()) { this.cancelPick(); return; }
      const name = target();
      const tag = prefix + name;
      const valid = validDomain(name, prefix);
      const exists = this.folders.some((f) => !f.pile.pending && f.pile.name === name);
      for (const f of this.folders) {
        const matches = [f.pile.name, f.pile.label].some((s) => s?.toLowerCase().includes(name.toLowerCase()));
        f.el.toggle(!name || (!f.pile.pending && matches));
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
        f.button.disabled = !!f.pile.pending && !f.pile.count;
      });
      this.strip.scrollLeft = scroll;
      this.markOpen(this.spread?.key ?? "");
    } };
    this.root.addClass("sk-picking");
    filter();
    transitionSurface(row, 6);
    input.focus({ preventScroll: true });
  }

  cancelPick(focus = true, animate = true): boolean {
    if (!this.picker) return false;
    this.root.removeClass("sk-picking");
    const { row } = this.picker;
    if (animate) transitionSurface(row, 6, () => row.remove());
    else row.remove();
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
    if (this.root.hasClass("sk-dragging") !== on) this.fadeLayer(on ? 0 : 1);
    this.root.toggleClass("sk-dragging", on);
    if (!on) {
      this.host.clearPreview();
      this.clearFolder();
    }
  }

  /** 松手时先看清纸卡落入的空位，再让同一批候选卡淡回。 */
  revealDrop(): void {
    if (this.spread) this.fadeLayer(1, true);
  }

  /** 开合、拖出和放回都接续当前透明度，快速反向也只保留最后一次收尾。 */
  private fadeLayer(to: 0 | 1, reveal = false): void {
    const opacity = Number(this.layer.win.getComputedStyle(this.layer).opacity);
    this.fade?.cancel();
    this.layer.toggleClass("is-revealed", to === 1);
    const finish = () => {
      if (!to && !this.spread) this.layer.empty();
      this.fade = undefined;
    };
    if (reducedMotion(this.root) || (!reveal && opacity === to)) {
      finish();
      return;
    }
    const frames = reveal
      ? [{ opacity, easing: ease.out }, { opacity: 0, offset: .2 }, { opacity: 0, offset: .5, easing: ease.out }, { opacity: 1 }]
      : [{ opacity, easing: to ? ease.out : ease.in }, { opacity: to }];
    const duration = reveal ? time.move * 2 : to ? time.move : time.exit;
    const fade = this.fade = this.layer.animate(frames, { duration });
    fade.onfinish = () => { if (this.fade === fade) finish(); };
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
    paintFolder(this.creator.el, this.host.color(""));
    this.folders.forEach((f) => {
      const s = f.pile.pending ? SWATCHES[2] : this.host.color(f.pile.name);
      paintFolder(f.el, s);
    });
  }

  private colorMenu(pile: Pile, e: MouseEvent): void {
    const { name } = pile;
    const m = new Menu().setUseNativeMenu(false);
    const cur = this.host.color(name);
    const swatch = (color: Swatch) => {
      const title = this.root.doc.createDocumentFragment();
      const chip = title.createSpan({
        cls: "sk-folder-swatch",
        attr: { role: "img", "aria-label": color.name, title: color.name },
      });
      chip.style.backgroundColor = color.hex;
      return title;
    };
    for (const color of SWATCHES) {
      m.addItem((i) => i.setTitle(swatch(color)).setChecked(color.id === cur.id)
        .onClick(() => this.host.setColor(name, color.id)));
    }
    m.addSeparator();
    const applyAll = swatch(cur);
    applyAll.createSpan({ text: "应用到所有文件夹" });
    m.addItem((i) => i.setTitle(applyAll).onClick(() => this.host.setDefaultColor(cur.id)));
    if (!pile.count) {
      m.addSeparator();
      m.addItem((i) => i.setTitle("移除空卡堆").setIcon("trash-2").onClick(async () => {
        try {
          await this.host.setFolder(pile.label ?? name, false);
        } catch (error) {
          new Notice(error instanceof Error ? error.message : "无法移除卡堆。");
        }
      }));
    }
    m.showAtMouseEvent(e);
  }
}
