import { setTooltip } from "obsidian";
import { planDrop, removeNodes } from "../core";
import type { BoardData, BoardNode, Point, Rect, VaultNote } from "../core";
import { CARD_H, CARD_W, fillExcerpt, makeCard, paintTint, pose, settle } from "./card";
import { MIN_ZOOM, bindCard, bindViewport } from "./interact";
import { Ink } from "./ink";
import { Links } from "./links";
import { installMotion } from "./motion";

/** 画板要从视图拿的东西。画板本身不碰文件，只改 data 并通知视图。 */
export interface CanvasHost {
  note(path: string): VaultNote | undefined;
  excerpt(path: string): Promise<string>;
  open(path: string, split: boolean): void;
  hover(e: MouseEvent, path: string, target: HTMLElement): void;
  /** 卡片、连线、标注变了：进撤销历史、写回笔记。 */
  changed(): void;
  /** 只是平移缩放：写回笔记，但不进撤销历史。 */
  viewChanged(): void;
  /** 卡片上的右键菜单。 */
  menu(e: MouseEvent, it: Item): void;
  /** 缺失卡片换成另一篇笔记。 */
  relink(node: BoardNode): void;
  add(): void;
  organize(paths: string[], domain?: string): void;
  folderAt(x: number, y: number): HTMLElement | undefined;
  receive(domain: string, paper: HTMLElement): void;
  clearFolder(): void;
}

/** x、y 是屏幕上的指针位置，grab 是抓住的卡面位置（按原尺寸计算）。 */
export interface DropTarget { x: number; y: number; grab?: Point; }

/** sig：画这张卡时用的笔记内容，用来判断要不要重画。 */
export interface Item { node: BoardNode; el: HTMLElement; sig?: string; }

/** 缩小到这个比例以下，卡片只显示纸色和标题前 4 个字。 */
const TINY = 0.55;

export class BoardCanvas {
  readonly root: HTMLElement;
  readonly vp: HTMLElement;
  readonly content: HTMLElement;
  readonly items = new Map<string, Item>();
  data!: BoardData;
  readonly links: Links;
  readonly ink: Ink;
  private zoomLabel: HTMLElement;
  private preview: HTMLElement;

  constructor(parent: HTMLElement, readonly host: CanvasHost) {
    installMotion(parent);
    this.root = parent.createDiv({ cls: "sk-board" });
    this.vp = this.root.createDiv({ cls: "sk-viewport" });
    this.content = this.vp.createDiv({ cls: "sk-content" });
    this.preview = this.content.createDiv({ cls: "sk-preview", attr: { "aria-hidden": "true" } });
    this.zoomLabel = this.root.createDiv({ cls: "sk-zoom" });
    this.links = new Links(this);
    this.ink = new Ink(this);
    bindViewport(this);
  }

  /** 整块重画：第一次打开、撤销、外部改了笔记时调用。 */
  load(data: BoardData): void {
    this.data = data;
    this.clearPreview();
    this.items.forEach((it) => it.el.remove());
    this.items.clear();
    data.nodes.forEach((n) => this.mountNode(n));
    this.links.load();
    this.ink.load();
    this.applyView();
  }

  /**
   * 笔记的标题、类型、领域变了：只重画内容真的变了的那几张，位置和选中不动。
   * 不能全部重画：正在被点、被拖的那张卡如果在这时被换掉，这一下单击或双击就丢了。
   */
  refreshNotes(): void {
    this.items.forEach((it) => {
      if (this.sigOf(it.node) === it.sig) return;
      const sel = it.el.hasClass("is-sel");
      it.el.remove();
      this.renderNode(it);
      if (sel) it.el.addClass("is-sel");
    });
  }

  // 先把新元素挂到 it 上再绑事件：事件里用的是 it.el，重画后要指向新的那张。
  private sigOf(node: BoardNode): string {
    return JSON.stringify(node.missing ? null : this.host.note(node.file) ?? null);
  }

  private renderNode(it: Item): void {
    const { node } = it;
    it.sig = this.sigOf(node);
    it.el = makeCard(node.missing ? undefined : this.host.note(node.file), node.file, undefined, node.color);
    it.el.addClass("on-board");
    if (node.flipped && !node.missing) it.el.addClass("is-flip");
    if (!node.missing) {
      const note = this.host.note(node.file);
      // 短标题已在纸面上完整显示，避免拖入卡堆时在原位另浮出一份。
      if (note && note.title.length >= 12) setTooltip(it.el, note.title, { placement: "top", delay: 650 });
    }
    pose(it.el, node);
    this.content.appendChild(it.el);
    bindCard(this, it);
    this.links.ports(it);
    // 存档里本来就翻着面的卡，打开画板时也要把背面的正文开头读出来。
    if (node.flipped && !node.missing) {
      const el = it.el;
      void this.host.excerpt(node.file).then((t) => fillExcerpt(el, t));
    }
  }

  private mountNode(node: BoardNode): Item {
    const it = { node } as Item;
    this.items.set(node.id, it);
    this.renderNode(it);
    return it;
  }

  has(path: string): boolean {
    return this.data.nodes.some((n) => n.file === path);
  }

  /** 自动添加和拖放共用摆位逻辑，预览用的也是最终画板坐标。 */
  private placement(paths: string[], target?: DropTarget) {
    const vp = this.vp.getBoundingClientRect();
    const zoom = this.view.zoom;
    const [x, y] = this.toWorld(vp.left + 10, vp.top + 10);
    const area = { x, y, width: Math.max(0, vp.width - 20) / zoom, height: Math.max(0, vp.height - 20) / zoom };
    const occupied: Rect[] = [...this.data.nodes];
    for (const el of this.root.querySelectorAll<HTMLElement>(".sk-i-bar, .sk-l-lab, .sk-i-text, .sk-zoom")) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const [left, top] = this.toWorld(r.left, r.top);
      // 落下后会选中新卡，给工具条里随选择出现的归类图标留位。
      const organize = el.querySelector<HTMLElement>(".sk-organize-button");
      const extra = organize ? Math.max(0, 32 - organize.offsetWidth) : 0;
      occupied.push({ x: left, y: top, width: (r.width + extra) / zoom, height: r.height / zoom });
    }
    let at: Point | undefined;
    if (target) {
      const [px, py] = this.toWorld(target.x, target.y);
      const [gx, gy] = target.grab ?? [CARD_W / 2, CARD_H / 2];
      at = [px - gx, py - gy];
    }
    return planDrop(paths, area, occupied, at, { w: CARD_W, h: CARD_H });
  }

  showPreview(paths: string[], target: DropTarget): void {
    const plan = this.placement(paths, target);
    if (this.preview.childElementCount !== plan.length) {
      this.preview.empty();
      plan.forEach(() => this.preview.createDiv({ cls: "sk-card sk-ghost" }));
    }
    plan.forEach((p, i) => pose(this.preview.children[i] as HTMLElement, p));
  }

  clearPreview(): void {
    this.preview.empty();
  }

  addFiles(paths: string[], target?: DropTarget): Item[] {
    const fresh = [...new Set(paths)].filter((p) => !this.has(p));
    if (!fresh.length) {
      if (paths.length) this.locate(paths[0]);
      return [];
    }
    this.ink.setMode("select");
    this.clearSel();
    const added = this.placement(fresh, target).map(({ file, x, y }) => {
      const node: BoardNode = { id: crypto.randomUUID(), type: "file", file, x, y, width: CARD_W, height: CARD_H };
      this.data.nodes.push(node);
      const item = this.mountNode(node);
      item.el.addClass("is-sel");
      return item;
    });
    this.host.changed();
    this.showItems(added);
    if (!target?.grab) for (const item of added) settle(item.el);
    return added;
  }

  locate(path: string): void {
    const item = [...this.items.values()].find((it) => it.node.file === path);
    if (!item) return;
    this.ink.setMode("select");
    this.select(item, false);
    this.showItems([item], true);
  }

  private showItems(items: Item[], center = false): void {
    const nodes = items.map((it) => it.node);
    const left = Math.min(...nodes.map((n) => n.x)), top = Math.min(...nodes.map((n) => n.y));
    const right = Math.max(...nodes.map((n) => n.x + n.width)), bottom = Math.max(...nodes.map((n) => n.y + n.height));
    const { width, height } = this.vp.getBoundingClientRect();
    const v = this.view;
    if (center || left * v.zoom + v.x < 0 || top * v.zoom + v.y < 0
      || right * v.zoom + v.x > width || bottom * v.zoom + v.y > height) {
      const maxZoom = center ? Math.max(1, v.zoom) : v.zoom;
      v.zoom = Math.max(MIN_ZOOM, Math.min(maxZoom, (width - 24) / (right - left), (height - 110) / (bottom - top)));
      // 一次选择超过最小缩放所能容纳的卡片时，仍让第一行在手边。
      v.x = Math.max(12, (width - (right - left) * v.zoom) / 2) - left * v.zoom;
      v.y = Math.max(Math.min(55, height / 4), (height - (bottom - top) * v.zoom) / 2) - top * v.zoom;
      this.applyView();
      this.host.viewChanged();
    }
    if (!this.root.inert) this.root.focus({ preventScroll: true });
  }

  selected(): Item[] {
    return [...this.items.values()].filter((it) => it.el.hasClass("is-sel"));
  }
  select(it: Item, add: boolean): void {
    if (!add) this.items.forEach((o) => o !== it && o.el.removeClass("is-sel"));
    it.el.toggleClass("is-sel", add ? !it.el.hasClass("is-sel") : true);
    if (!add) { this.links.clearSel(); this.ink.clearSel(); }
    else this.links.render();
  }
  clearSel(): void {
    this.items.forEach((o) => o.el.removeClass("is-sel"));
    this.links.clearSel();
    this.ink.clearSel();
  }

  /** 把选中的卡从画板上拿下来（不删原笔记），连着它们的线一起删；选中的连线、标注也删。一次按键只记一步历史。 */
  removeSelected(): boolean {
    const ids = this.selected().map((it) => it.node.id);
    const lines = this.links.dropSelected(), marks = this.ink.dropSelected();
    if (!ids.length && !lines && !marks) return false;
    if (ids.length) {
      const next = removeNodes(this.data, ids);
      this.data.nodes = next.nodes;
      this.data.edges = next.edges;
      ids.forEach((id) => { this.items.get(id)!.el.remove(); this.items.delete(id); });
      this.links.load(); // 拿下的卡连着的线一起没了
    }
    this.host.changed();
    return true;
  }

  /** 给选中的卡片上色；hex 为 null 时回到按笔记类型的纸色。一张都没变就什么都不记。 */
  tint(hex: string | null): boolean {
    let changed = false;
    for (const it of this.selected()) {
      if (it.node.missing || it.node.color === (hex ?? undefined)) continue;
      if (hex) it.node.color = hex;
      else delete it.node.color;
      paintTint(it.el, hex);
      changed = true;
    }
    if (changed) this.host.changed();
    return changed;
  }

  async flip(it: Item): Promise<void> {
    it.node.flipped = !it.node.flipped;
    if (!it.node.flipped) delete it.node.flipped;
    it.el.toggleClass("is-flip", !!it.node.flipped);
    if (it.node.flipped && !it.node.missing) fillExcerpt(it.el, await this.host.excerpt(it.node.file));
    this.host.changed();
  }

  // ── 视口 ──
  get view() { return this.data.viewport; }
  toWorld(cx: number, cy: number): Point {
    const r = this.vp.getBoundingClientRect(), v = this.view;
    return [(cx - r.left - v.x) / v.zoom, (cy - r.top - v.y) / v.zoom];
  }
  applyView(): void {
    const v = this.view;
    for (const n of [this.vp, this.content]) {
      n.style.setProperty("--vx", `${v.x}px`);
      n.style.setProperty("--vy", `${v.y}px`);
      n.style.setProperty("--z", String(v.zoom));
    }
    this.root.toggleClass("is-tiny", v.zoom < TINY);
    this.zoomLabel.setText(`${Math.round(v.zoom * 100)}%`);
    this.ink.zoomed();
  }
}
