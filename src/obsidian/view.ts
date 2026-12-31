import { Menu, Notice, TextFileView, TFile, WorkspaceLeaf, normalizePath } from "obsidian";
import { BoardParseError, buildMoc, History, parseBoardNote, relink, serializeBoardNote, toJsonCanvas } from "../core";
import type { BoardData, BoardNode, ParsedBoardNote } from "../core";
import { BoardCanvas } from "../ui/canvas";
import type { DropTarget, Item } from "../ui/canvas";
import { MODE_KEYS } from "../ui/ink";
import { openCardPalette } from "../ui/palette";
import { Shelf } from "../ui/shelf";
import { Organizer } from "./organize";
import type HaooCardbox from "../main";

export const VIEW_TYPE = "skeuo-board";

/**
 * 画板视图。Obsidian 负责读盘、写盘、外部改动时重载；这里只管「笔记全文 ⇄ 画板」的来回。
 * 撤销历史只记卡片、连线、标注，不记视口：平移缩放不该被 ⌘Z 撤回去。
 */
export class BoardView extends TextFileView {
  canvas!: BoardCanvas;
  shelf!: Shelf;
  private organizer!: Organizer;
  private parsed: ParsedBoardNote | null = null;
  private broken: string | null = null;
  private history = new History();

  constructor(leaf: WorkspaceLeaf, readonly plugin: HaooCardbox) {
    super(leaf);
  }

  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return this.file?.basename ?? "画板"; }
  getIcon() { return "boxes"; }
  get ready(): boolean { return !!this.parsed && !!this.file && this.canvas.root.isShown(); }

  async onOpen() {
    this.contentEl.addClass("sk-view");
    this.contentEl.tabIndex = -1; // 能接住焦点，Esc 才能收起散开的卡堆
    this.canvas = new BoardCanvas(this.contentEl, {
      note: (p) => this.plugin.notes.get(p),
      excerpt: (p) => this.plugin.excerpt(p),
      open: (p, split) => void this.app.workspace.openLinkText(p, this.file?.path ?? "", split ? "split" : false),
      hover: (e, p, el) => this.app.workspace.trigger("hover-link", { event: e, source: VIEW_TYPE, hoverParent: this, targetEl: el, linktext: p, sourcePath: this.file?.path ?? "" }),
      changed: () => {
        if (!this.parsed) return;
        this.history.commit(this.doc());
        this.changed();
      },
      viewChanged: () => this.requestSave(),
      menu: (e, it) => this.cardMenu(e, it),
      relink: (node) => this.pickRelink(node),
      add: () => this.shelf.openAll(),
      organize: (paths, domain) => this.organize(paths, domain),
      folderAt: (x, y) => this.shelf.folderAt(x, y),
      receive: (domain, paper) => this.shelf.receive(domain, paper),
      clearFolder: () => this.shelf.clearFolder(),
    });
    this.shelf = new Shelf(this.contentEl, {
      piles: () => this.plugin.piles(),
      cards: () => this.plugin.cards(),
      prefix: () => this.plugin.settings.domainPrefix,
      folderAnimation: () => this.plugin.settings.folderAnimation,
      setFolder: (label, keep) => this.plugin.setFolder(label, keep),
      onBoard: (p) => !!this.parsed && this.canvas.has(p),
      drop: (paths, target, keepOpen) => this.addNotes(paths, target, keepOpen),
      preview: (paths, target) => this.canvas.showPreview(paths, target),
      clearPreview: () => this.canvas.clearPreview(),
      focusBoard: () => this.canvas.root.focus({ preventScroll: true }),
      organize: (paths, domain) => this.organize(paths, domain),
      color: (pile) => this.plugin.swatch(pile),
      setColor: (pile, id) => { void this.plugin.setFolderColor(pile, id); },
      setDefaultColor: (id) => { void this.plugin.setDefaultColor(id); },
    });
    this.organizer = new Organizer(this.plugin, this.shelf);
    this.contentEl.addEventListener("keydown", (e) => this.onKey(e));
    this.canvas.vp.addEventListener("contextmenu", (e) => {
      if (!this.ready || (e.target as Element).closest(".sk-i-text, .sk-l-edit")) return;
      e.preventDefault();
      const menu = new Menu();
      menu.addItem((i) => i.setTitle("在这里添加卡片…").setIcon("plus").onClick(() => {
        this.shelf.openAll({ x: e.clientX, y: e.clientY });
      }));
      menu.showAtMouseEvent(e);
    });
    this.bindFileDrop();
    this.register(() => {
      this.shelf.close(false);
      this.organizer.clear();
    });
  }

  private changed(): void {
    if (!this.parsed) return;
    if (this.file) this.plugin.indexBoard(this.file, this.parsed.data.nodes);
    this.shelf.refreshOn();
    this.requestSave();
  }

  private noteFile(path: string): TFile | null {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile) || file.extension !== "md" || file === this.file || this.plugin.isBoard(file)) return null;
    return file;
  }

  addNotes(paths: string[], target?: DropTarget, keepOpen = false): HTMLElement[] {
    if (!this.ready) return [];
    const notes = [...new Set(paths)].filter((path) => this.noteFile(path));
    if (!notes.length) {
      new Notice("请选取当前库中的普通 Markdown 笔记。");
      this.plugin.scheduleRebuild();
      return [];
    }
    if (!keepOpen || notes.every((p) => this.canvas.has(p))) {
      this.app.workspace.setActiveLeaf(this.leaf, { focus: true });
      this.shelf.close();
    }
    const added = this.canvas.addFiles(notes, target);
    if (added.length && added.length < paths.length) new Notice(`已放上 ${added.length} 张，跳过 ${paths.length - added.length} 个重复或不可用的文件。`);
    if (!added.length) new Notice("已定位到画板上的卡片。");
    return added.map((item) => item.el);
  }

  private organize(paths: string[], domain?: string): void {
    if (!this.ready) return;
    const files = [...new Set(paths)].map((p) => this.noteFile(p)).filter((f): f is TFile => !!f);
    if (!files.length) {
      new Notice("找不到可归类的原笔记。");
      this.plugin.scheduleRebuild();
      return;
    }
    if (domain) this.organizer.assign(files, domain);
    else this.shelf.pickDomain(files.length, (name) => this.organizer.assign(files, name));
  }

  private bindFileDrop(): void {
    const board = this.canvas.root;
    const accepts = (e: DragEvent) => this.ready && e.dataTransfer?.types.includes("text/uri-list");
    board.addEventListener("dragover", (e) => {
      if (!accepts(e)) return;
      e.preventDefault();
      e.stopPropagation();
      board.addClass("sk-drop-over");
    });
    board.addEventListener("dragleave", (e) => {
      if (!board.contains(e.relatedTarget as Node | null)) board.removeClass("sk-drop-over");
    });
    board.addEventListener("drop", (e) => {
      board.removeClass("sk-drop-over");
      if (!accepts(e)) return;
      e.preventDefault();
      e.stopPropagation();
      const paths: string[] = [];
      for (const line of e.dataTransfer!.getData("text/uri-list").split(/\r?\n/u)) {
        if (!line.startsWith("obsidian://open?")) continue;
        const params = new URL(line).searchParams;
        if (params.get("vault") !== this.app.vault.getName()) continue;
        const file = params.get("file");
        if (file) paths.push(file.endsWith(".md") && this.noteFile(file) ? file : file + ".md");
      }
      this.addNotes(paths, { x: e.clientX, y: e.clientY });
    });
  }

  // ── 读写 ──
  getViewData(): string {
    // 读坏了的笔记原样写回，绝不用空画板覆盖用户的数据。
    if (!this.parsed) return this.data;
    const moc = buildMoc(this.parsed.data, (p) => this.plugin.linkOf(p, this.file?.path ?? ""));
    return serializeBoardNote(this.parsed, moc);
  }

  setViewData(data: string, clear: boolean): void {
    this.data = data;
    try {
      this.parsed = parseBoardNote(data);
      this.broken = null;
    } catch (e) {
      this.parsed = null;
      this.broken = e instanceof BoardParseError ? e.message : String(e);
    }
    if (this.parsed) {
      if (clear) this.history.reset(this.doc());
      else this.history.sync(this.doc());
    }
    if (clear || !this.parsed) {
      this.shelf.close(false);
      this.organizer.clear();
    }
    this.render();
    if (this.file) this.plugin.indexBoard(this.file, this.parsed?.data.nodes ?? []);
    if (this.app.workspace.layoutReady) this.checkMissing();
  }

  clear(): void {
    this.shelf?.close(false);
    this.organizer?.clear();
    this.parsed = null;
    this.history = new History();
  }

  private doc() {
    const d = this.parsed!.data;
    return { nodes: d.nodes, edges: d.edges, strokes: d.strokes };
  }

  private render(): void {
    this.contentEl.querySelector(".sk-broken")?.remove();
    this.contentEl.toggleClass("sk-read-error", !this.parsed);
    if (!this.parsed) {
      this.canvas.root.hide();
      const box = this.contentEl.createDiv({ cls: "sk-broken" });
      box.createEl("p", { text: "这块画板的数据读不出来，所以没有打开，也不会改动这篇笔记。" });
      box.createEl("p", { cls: "sk-broken-why", text: this.broken ?? "" });
      const b = box.createEl("button", { text: "用 Markdown 打开" });
      b.onclick = () => void this.openAsMarkdown();
      return;
    }
    this.canvas.root.show();
    this.canvas.load(this.parsed.data);
    this.shelf.render();
  }

  /** 库里的笔记变了（标题、类型、领域）：卡面跟着刷新。 */
  notesChanged(): void {
    if (!this.parsed) return;
    this.canvas.refreshNotes();
    this.shelf.render();
  }

  /** 处理画板关闭期间删除或恢复的源文件，双击、菜单和导出共用缺失状态。 */
  checkMissing(): void {
    const missing = (node: BoardNode) => !(this.app.vault.getAbstractFileByPath(node.file) instanceof TFile);
    if (!this.parsed?.data.nodes.some((node) => missing(node) !== !!node.missing)) return;
    this.applyEdit((d) => ({
      ...d,
      nodes: d.nodes.map((node) => {
        if (missing(node)) return { ...node, missing: true };
        if (!node.missing) return node;
        const { missing: _missing, ...rest } = node;
        return rest;
      }),
    }));
  }

  /**
   * 库里的笔记改名、删除了：改这块画板的数据，撤销历史里的快照一起改。返回 false 表示这块画板没读出来，没改。
   * 只改 nodes，连线、标注、视口原样不动。
   */
  applyEdit(fn: (d: BoardData) => BoardData): boolean {
    if (!this.parsed) return false;
    const d = this.parsed.data, before = JSON.stringify(d.nodes);
    const next = fn(d);
    // 已拿下的卡仍可能在撤销或重做里，路径同样要跟随改名。
    this.history.rewrite((doc) => ({ ...(doc as object), nodes: fn(doc as BoardData).nodes }));
    if (JSON.stringify(next.nodes) === before) return true;
    d.nodes = next.nodes;
    this.canvas.load(d);
    this.changed();
    return true;
  }

  // ── 卡片的右键菜单、缺失卡片重新指向 ──
  private cardMenu(e: MouseEvent, it: Item): void {
    const c = this.canvas, n = it.node;
    if (!it.el.hasClass("is-sel")) c.select(it, false);
    const count = c.selected().length;
    const m = new Menu();
    if (n.missing) {
      m.addItem((i) => i.setTitle("重新指向一篇笔记…").setIcon("link").onClick(() => this.pickRelink(n)));
    } else {
      m.addItem((i) => i.setTitle("在右侧打开原笔记").setIcon("separator-vertical").onClick(() => c.host.open(n.file, true)));
      m.addItem((i) => i.setTitle(n.flipped ? "翻回正面" : "翻到背面").setIcon("flip-horizontal-2").onClick(() => void c.flip(it)));
      const paths = c.selected().filter((o) => !o.node.missing).map((o) => o.node.file);
      m.addItem((i) => i.setTitle(paths.length > 1 ? `将 ${paths.length} 张卡归入卡堆…` : "归入卡堆…")
        .setIcon("folder-input").onClick(() => this.organize(paths)));
      m.addItem((i) => i.setTitle("卡片颜色…").setIcon("palette").onClick(() => {
        openCardPalette(c.root, it.el, n.color ?? null, (hex) => { c.tint(hex); });
      }));
    }
    m.addSeparator();
    m.addItem((i) => i.setTitle(count > 1 ? `从画板上拿下 ${count} 张卡` : "从画板上拿下").setIcon("x").onClick(() => c.removeSelected()));
    m.showAtMouseEvent(e);
  }
  /** 缺失卡片换成另一篇笔记：卡片标识不变，连线都还在。 */
  private pickRelink(node: BoardNode): void {
    this.plugin.pick("把这张卡重新指向哪篇笔记", (n) => !this.canvas.has(n.path), (n) => {
      if (!this.parsed || this.canvas.has(n.path) || !this.noteFile(n.path)) return;
      this.parsed.data.nodes = relink(this.parsed.data, node.id, n.path).nodes;
      this.canvas.load(this.parsed.data);
      this.canvas.host.changed();
    });
  }

  // ── 导出：同一文件夹下一份 .canvas，卡片和连线照原样，笔迹和缺失卡片不带 ──
  async exportCanvas(): Promise<void> {
    if (!this.parsed || !this.file) return;
    const d = this.parsed.data, out = toJsonCanvas(d);
    const dir = this.file.parent?.path ?? "/";
    const at = (n: string) => normalizePath(`${dir === "/" ? "" : dir + "/"}${n}.canvas`);
    let name = this.file.basename, i = 1;
    while (this.app.vault.getAbstractFileByPath(at(name))) name = `${this.file.basename} ${++i}`;
    const f = await this.app.vault.create(at(name), JSON.stringify(out, null, "\t"));
    await this.app.workspace.getLeaf("tab").openFile(f);
    const lost = [d.strokes.length && `${d.strokes.length} 条标注`, d.nodes.length - out.nodes.length && `${d.nodes.length - out.nodes.length} 张缺失卡片`].filter(Boolean);
    new Notice(`导出了「${name}.canvas」${lost.length ? `。原生画板不支持，没带上 ${lost.join("和 ")}` : ""}`);
  }

  // ── 撤销 ──
  private restore(doc: unknown): void {
    if (!doc || !this.parsed) return;
    Object.assign(this.parsed.data, doc);
    this.canvas.load(this.parsed.data);
    this.changed();
  }
  undo() { this.restore(this.history.undo()); }
  redo() { this.restore(this.history.redo()); }

  // ── 键盘：只在画板获得焦点、且焦点不在输入框里时响应 ──
  private onKey(e: KeyboardEvent): void {
    const t = e.target as HTMLElement;
    if (!this.parsed || e.isComposing || e.defaultPrevented) return;
    if (t.closest(".sk-undo")) return;
    if (e.key === "Escape" && this.shelf.cancelPick()) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.key === "Escape" && this.shelf.isOpen()) {
      e.preventDefault();
      e.stopPropagation();
      this.shelf.close();
      return;
    }
    if (t.closest("input, textarea, select, [contenteditable=true], [contenteditable=plaintext-only]")) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) this.redo(); else this.undo();
      return;
    }
    if (this.shelf.isOpen() || !this.canvas.root.contains(t)) return;
    if (e.key === "Delete" || e.key === "Backspace") {
      if (this.canvas.removeSelected()) e.preventDefault();
    } else if (e.key === "Escape") {
      if (this.canvas.ink.mode !== "select") this.canvas.ink.setMode("select");
      else this.canvas.clearSel();
    } else if (!mod && !e.altKey && MODE_KEYS[e.key.toLowerCase()]) {
      // V 选择、P 画笔、L 直线、R 矩形、T 文字、E 橡皮擦。
      this.canvas.ink.setMode(MODE_KEYS[e.key.toLowerCase()]);
    }
  }

  onPaneMenu(menu: Menu, source: string): void {
    if (this.parsed) menu.addItem((i) => i.setTitle("添加卡片…").setIcon("plus").onClick(() => this.shelf.openAll()));
    menu.addItem((i) => i.setTitle("用 Markdown 打开").setIcon("file-text").onClick(() => void this.openAsMarkdown()));
    if (this.parsed) menu.addItem((i) => i.setTitle("导出为 .canvas").setIcon("layout-dashboard").onClick(() => void this.exportCanvas()));
    super.onPaneMenu(menu, source);
  }

  private async openAsMarkdown(): Promise<void> {
    if (!this.file) return;
    this.plugin.markdownMode.set(this.leaf, this.file);
    await this.leaf.setViewState({ type: "markdown", state: { file: this.file.path }, popstate: true } as never);
  }
}
