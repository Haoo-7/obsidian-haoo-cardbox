import { App, FuzzySuggestModal, MarkdownView, Notice, Plugin, TFile, addIcon, removeIcon, requireApiVersion } from "obsidian";
import type { Menu, WorkspaceLeaf } from "obsidian";
import type { BoardNode, Pile, Swatch, VaultNote } from "./core";
import { SWATCHES, buildPiles, folderDomain, isBoardNote, parseBoardNote, validDomain } from "./core";
import { Follow } from "./obsidian/follow";
import { BOARD_ICON, BOARD_ICON_SVG, createBoardFile } from "./obsidian/new-board";
import { SettingsTab } from "./obsidian/settings";
import { BoardView, VIEW_TYPE } from "./obsidian/view";
import { excerptOf, snapshot } from "./obsidian/vault";
import type { FolderAnimation } from "./ui/motion";

export interface Settings {
  domainPrefix: string;
  folderAnimation: FolderAnimation;
  /** 所有文件夹的默认颜色；null = 跟着主题（浅色雾白，深色石墨）。 */
  folderColor: string | null;
  /** 单独换过色的文件夹：卡堆名 → 颜色。 */
  folderColors: Record<string, string>;
  /** 手动创建的文件夹，按领域前缀隔离，清空后仍可接收卡片。 */
  folders: { prefix: string; label: string }[];
}
const DEFAULTS: Settings = {
  domainPrefix: "domain/", folderAnimation: "staggered", folderColor: null, folderColors: {}, folders: [],
};

/**
 * 插件入口：注册画板视图；带 skeuo-board 的笔记默认用画板打开；维护整个库的笔记快照，给卡片和卡堆用。
 */
export default class HaooCardbox extends Plugin {
  settings: Settings = DEFAULTS;
  notes = new Map<string, VaultNote>();
  /** 明确选择 Markdown 只影响当前分栏。 */
  markdownMode = new WeakMap<WorkspaceLeaf, TFile>();
  private references = new Map<TFile, Set<string>>();
  private excerpts = new Map<string, string>();
  private pileCache: Pile[] | null = null;
  private rebuildTimer = 0;
  private shelfFrame = 0;
  private domainEdits = Promise.resolve();
  private settingsEdits = Promise.resolve();
  private follow = new Follow(this);

  async onload() {
    const saved = (await this.loadData()) as Partial<Settings> | null;
    this.settings = {
      ...DEFAULTS, ...saved, folderColors: { ...saved?.folderColors },
      folderAnimation: saved?.folderAnimation === "quick" ? "quick" : DEFAULTS.folderAnimation,
      folders: Array.isArray(saved?.folders)
        ? saved.folders.filter((f) => typeof f?.prefix === "string" && typeof f.label === "string")
        : [],
    };
    this.registerView(VIEW_TYPE, (leaf) => new BoardView(leaf, this));
    // 悬停卡片预览原笔记：和别处一样，按住 ⌘ / Ctrl 悬停才弹出，可以在「页面预览」的设置里改。
    this.registerHoverLinkSource(VIEW_TYPE, { display: "Haoo Cardbox", defaultMod: true });
    this.addSettingTab(new SettingsTab(this));

    this.app.workspace.onLayoutReady(() => {
      this.rebuild();
      for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
        if (leaf.view instanceof MarkdownView) this.maybeBoard(leaf.view);
      }
      this.boards().forEach((v) => v.checkMissing());
      // 启动时 Obsidian 会给每篇笔记各发一次 create，等布局好了再听。
      this.registerEvent(this.app.vault.on("create", (f) => this.follow.create(f)));
    });
    this.registerEvent(this.app.metadataCache.on("resolved", () => this.scheduleRebuild()));
    this.registerEvent(this.app.metadataCache.on("changed", (f, data, cache) => {
      this.excerpts.delete(f.path);
      if (isBoardNote(cache.frontmatter)) {
        // 正在编辑的画板可能比刚写入的版本更新，直接用视图中的引用。
        if (!this.boards().some((v) => v.file === f)) this.indexText(f, data);
        if (this.notes.get(f.path)?.isBoard) return;
      }
      this.scheduleRebuild();
    }));
    this.registerEvent(this.app.vault.on("delete", (f) => { this.excerpts.delete(f.path); this.follow.delete(f); this.scheduleRebuild(); }));
    this.registerEvent(this.app.vault.on("rename", (f, from) => { this.excerpts.delete(from); this.follow.rename(f, from); this.scheduleRebuild(); }));
    // 同一分栏切换文件时，file-open 可能早于宿主最后一次激活 Markdown 视图。
    let openFrame = 0;
    const checkView = () => {
      window.cancelAnimationFrame(openFrame);
      openFrame = window.requestAnimationFrame(() => {
        const v = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (v) this.maybeBoard(v);
      });
    };
    this.registerEvent(this.app.workspace.on("file-open", checkView));
    this.registerEvent(this.app.workspace.on("active-leaf-change", checkView));
    this.register(() => {
      window.cancelAnimationFrame(openFrame);
      window.cancelAnimationFrame(this.shelfFrame);
      window.clearTimeout(this.rebuildTimer);
      this.references.clear();
      this.follow.stop();
    });
    this.registerEvent(this.app.workspace.on("file-menu", (menu, file, _src, leaf) => {
      if (!(file instanceof TFile) || file.extension !== "md") return;
      if (!this.isBoard(file)) {
        this.addFileMenu(menu, [file]);
        return;
      }
      if (leaf?.view instanceof BoardView) return;
      menu.addItem((i) => i.setTitle("用画板打开").setIcon("layout-dashboard").onClick(() => {
        const target = leaf ?? this.app.workspace.getLeaf();
        this.markdownMode.delete(target);
        void target.setViewState({ type: VIEW_TYPE, state: { file: file.path } });
      }));
    }));
    this.registerEvent(this.app.workspace.on("files-menu", (menu, files) => {
      const notes = files.filter((f): f is TFile => f instanceof TFile && f.extension === "md" && !this.isBoard(f));
      if (notes.length) this.addFileMenu(menu, notes);
    }));

    // 换主题时，跟着主题走的文件夹颜色要换一遍。
    this.registerEvent(this.app.workspace.on("css-change", () => this.repaint()));

    addIcon(BOARD_ICON, BOARD_ICON_SVG);
    this.register(() => removeIcon(BOARD_ICON));
    this.addRibbonIcon(BOARD_ICON, "新建画板", () => void this.newBoard()).addClass("sk-new-board-icon");
    this.addCommand({ id: "new-board", name: "新建画板", callback: () => void this.newBoard() });
    this.addCommand({
      id: "add-card",
      name: "添加卡片（把笔记放上画板）",
      checkCallback: (checking) => {
        const v = this.app.workspace.getActiveViewOfType(BoardView);
        if (!v?.ready) return false;
        if (!checking) v.shelf.openAll();
        return true;
      },
    });
    this.addCommand({
      id: "send-to-board",
      name: "添加卡片（将当前笔记添加到画板）…",
      checkCallback: (checking) => {
        const f = this.app.workspace.getActiveViewOfType(MarkdownView)?.file;
        if (!f || this.isBoard(f)) return false;
        if (!checking) this.chooseBoard([f]);
        return true;
      },
    });
    this.addCommand({
      id: "export-canvas",
      name: "把画板导出为 .canvas",
      checkCallback: (checking) => {
        const v = this.app.workspace.getActiveViewOfType(BoardView);
        if (!v?.ready) return false;
        if (!checking) void v.exportCanvas();
        return true;
      },
    });
  }

  boards(): BoardView[] {
    return this.app.workspace.getLeavesOfType(VIEW_TYPE)
      .map((leaf) => leaf.view).filter((v): v is BoardView => v instanceof BoardView);
  }

  isBoard(f: TFile): boolean {
    return isBoardNote(this.app.metadataCache.getFileCache(f)?.frontmatter);
  }

  private maybeBoard(v: MarkdownView): void {
    const f = v.file;
    if (!f || this.markdownMode.get(v.leaf) === f) return;
    this.markdownMode.delete(v.leaf);
    if (!this.isBoard(f)) return;
    void v.leaf.setViewState({ type: VIEW_TYPE, state: { file: f.path } });
  }

  private addFileMenu(menu: Menu, files: TFile[]): void {
    const active = this.app.workspace.getActiveViewOfType(BoardView);
    const title = active?.ready ? `添加到画板「${active.file?.basename}」` : "添加到画板…";
    menu.addItem((i) => i.setTitle(title).setIcon("boxes").onClick(() => {
      if (active?.ready) active.addNotes(files.map((f) => f.path));
      else this.chooseBoard(files);
    }));
  }

  private chooseBoard(files: TFile[]): void {
    const candidates = this.app.vault.getMarkdownFiles().filter((f) => this.isBoard(f));
    new BoardPicker(this.app, candidates, (f) => void this.sendToBoard(files, f)).open();
  }

  private async sendToBoard(files: TFile[], target: TFile | null): Promise<void> {
    const { workspace, vault } = this.app;
    try {
      const board = target ?? await this.newBoard();
      if (!board) return;
      if (vault.getAbstractFileByPath(board.path) !== board || (target && !this.isBoard(target))) {
        throw new Error("找不到目标画板");
      }
      let leaf = this.boards().find((v) => v.file === board)?.leaf;
      if (!leaf) {
        leaf = workspace.getLeaf("tab");
        await leaf.setViewState({ type: VIEW_TYPE, state: { file: board.path }, active: true });
      }
      if (requireApiVersion("1.7.2")) await workspace.revealLeaf(leaf);
      else workspace.setActiveLeaf(leaf, { focus: true });
      if (!(leaf.view instanceof BoardView) || leaf.view.file !== board || !leaf.view.ready) {
        throw new Error("请先检查目标画板能否正常打开。");
      }
      leaf.view.addNotes(files.map((f) => f.path));
    } catch (e) {
      new Notice(`无法添加到画板。${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** 不同分栏共用一份设置。基于上次写入成功的版本改动，失败后仍能继续保存。 */
  private editSettings(edit: (draft: Settings) => void): Promise<void> {
    const save = this.settingsEdits.then(async () => {
      const draft = { ...this.settings, folderColors: { ...this.settings.folderColors } };
      edit(draft);
      await this.saveData(draft);
      Object.assign(this.settings, draft);
    });
    this.settingsEdits = save.catch(() => {});
    return save;
  }

  /** 设置里改了领域前缀：卡堆整个重算。 */
  async setPrefix(v: string): Promise<void> {
    await this.editSettings((s) => { s.domainPrefix = v.trim().replace(/^#/, "") || DEFAULTS.domainPrefix; });
    this.scheduleRebuild();
  }

  async setFolderAnimation(value: string): Promise<void> {
    if (value !== "staggered" && value !== "quick") return;
    await this.editSettings((s) => { s.folderAnimation = value; });
  }

  scheduleRebuild(): void {
    window.clearTimeout(this.rebuildTimer);
    this.rebuildTimer = window.setTimeout(() => this.rebuild(), 300);
  }

  /** 同一个库的分栏共用写入顺序，撤回等前一次批量归类完成再执行。 */
  queueDomainEdit(edit: () => Promise<void>): void {
    this.domainEdits = this.domainEdits.then(edit).catch((error: unknown) => {
      new Notice(`归类操作失败：${error instanceof Error ? error.message : String(error)}`);
    });
  }
  private rebuild(): void {
    this.notes = snapshot(this.app, this.settings.domainPrefix);
    this.pileCache = null;
    for (const f of this.references.keys()) {
      if (!this.notes.get(f.path)?.isBoard || this.app.vault.getAbstractFileByPath(f.path) !== f) this.references.delete(f);
    }
    for (const note of this.notes.values()) {
      if (!note.isBoard) continue;
      const file = this.app.vault.getAbstractFileByPath(note.path);
      if (!(file instanceof TFile) || this.references.has(file)) continue;
      // 每块尚未打开的画板只读一次。读盘期间的编辑优先。
      const pending = new Set<string>();
      this.references.set(file, pending);
      void this.app.vault.cachedRead(file).then((data) => {
        if (this.references.get(file) === pending) this.indexText(file, data);
      }).catch(() => {
        if (this.references.get(file) === pending) this.references.delete(file);
      });
    }
    this.boards().forEach((v) => v.notesChanged());
  }

  private indexText(file: TFile, text: string): void {
    let nodes: BoardNode[];
    try {
      nodes = parseBoardNote(text).data.nodes;
    } catch {
      nodes = [];
    }
    this.indexBoard(file, nodes, true);
  }

  indexBoard(file: TFile, nodes: BoardNode[], background = false): void {
    const previous = this.references.get(file);
    // 文件可能在插件关闭期间恢复。是否存在由最新库快照判断。
    const paths = new Set(nodes.map((n) => n.file));
    this.references.set(file, paths);
    if (previous?.size === paths.size && [...paths].every((p) => previous.has(p))) return;
    this.pileCache = null;
    // 初次加载可能有许多画板同时读完，只合并后台刷新，用户刚加的卡即时可见。
    const refresh = () => this.boards().forEach((v) => v.shelf?.render());
    window.cancelAnimationFrame(this.shelfFrame);
    if (background) this.shelfFrame = window.requestAnimationFrame(refresh);
    else refresh();
  }

  piles(): Pile[] {
    if (!this.pileCache) {
      const onBoards = new Set<string>();
      for (const paths of this.references.values()) paths.forEach((path) => onBoards.add(path));
      const prefix = this.settings.domainPrefix.toLowerCase();
      const names = this.settings.folders.filter((f) => f.prefix === prefix).map((f) => f.label);
      this.pileCache = buildPiles([...this.notes.values()], onBoards, names);
    }
    return this.pileCache;
  }

  /** 空夹只记在插件设置中。实际归类时才向笔记写入领域标签。 */
  async setFolder(label: string, keep: boolean): Promise<void> {
    const prefix = this.settings.domainPrefix.toLowerCase();
    const name = folderDomain(label);
    await this.editSettings((s) => {
      if (prefix !== s.domainPrefix.toLowerCase()) throw new Error("领域前缀已更改，请重新输入。");
      const pile = this.piles().find((p) => !p.pending && p.name === name);
      if (keep && pile) throw new Error("已有同名卡堆。");
      if (keep && !validDomain(name, prefix)) throw new Error("请输入有效的卡堆名称。");
      if (!keep && pile?.count) throw new Error("只能移除空卡堆。");
      s.folders = keep ? [...s.folders, { prefix, label }]
        : s.folders.filter((f) => f.prefix !== prefix || folderDomain(f.label) !== name);
    });
    this.pileCache = null;
    this.boards().forEach((v) => v.shelf?.render());
  }

  swatch(pile: string): Swatch {
    const dark = activeDocument.body.hasClass("theme-dark");
    const id = this.settings.folderColors[pile] ?? this.settings.folderColor ?? (dark ? "graphite" : "mist");
    return SWATCHES.find((s) => s.id === id) ?? SWATCHES[1];
  }
  async setFolderColor(pile: string, id: string | null): Promise<void> {
    await this.editSettings((s) => {
      if (id) s.folderColors[pile] = id;
      else delete s.folderColors[pile];
    });
    this.repaint();
  }
  /** 所有文件夹统一换成这种颜色（null = 跟着主题）。keep：设置页里只改默认，不动单独换过的。 */
  async setDefaultColor(id: string | null, keep = false): Promise<void> {
    await this.editSettings((s) => {
      s.folderColor = id;
      if (!keep) s.folderColors = {};
    });
    this.repaint();
  }
  private repaint(): void {
    this.boards().forEach((v) => v.shelf?.paint());
  }

  /** 领域只影响归堆，所有普通笔记都可以直接放上画板。 */
  cards(): VaultNote[] {
    return [...this.notes.values()].filter((n) => !n.isBoard);
  }

  pick(placeholder: string, ok: (n: VaultNote) => boolean, choose: (n: VaultNote) => void): void {
    new NotePicker(this.app, placeholder, this.cards().filter(ok), choose).open();
  }

  /** MOC 正文里的链接，按用户在 Obsidian 里的链接格式设置生成。 */
  linkOf(path: string, from: string): string {
    const f = this.app.vault.getAbstractFileByPath(path);
    if (f instanceof TFile) return this.app.fileManager.generateMarkdownLink(f, from);
    return `[[${path.replace(/\.md$/, "")}]]`;
  }

  async excerpt(path: string): Promise<string> {
    if (!this.excerpts.has(path)) this.excerpts.set(path, await excerptOf(this.app, path));
    return this.excerpts.get(path)!;
  }

  /** 新建一块画板：放在当前笔记所在的文件夹（按 Obsidian「新笔记的存放位置」设置），名字不重复。 */
  async newBoard(): Promise<TFile | null> {
    let file: TFile | undefined;
    try {
      file = await createBoardFile(this.app);
      if (!file) return null;
      await this.app.workspace.getLeaf(true).setViewState({ type: VIEW_TYPE, state: { file: file.path }, active: true });
      new Notice(`新建了画板「${file.basename}」`);
      return file;
    } catch (error) {
      const message = file ? `画板「${file.basename}」已创建，但无法打开` : "无法创建画板";
      new Notice(`${message}。${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }
}

/** 按标题和领域搜一篇笔记。 */
class NotePicker extends FuzzySuggestModal<VaultNote> {
  constructor(app: App, placeholder: string, private items: VaultNote[], private choose: (n: VaultNote) => void) {
    super(app);
    this.setPlaceholder(placeholder);
  }
  getItems(): VaultNote[] {
    return this.items;
  }
  getItemText(n: VaultNote): string {
    return [n.path.replace(/\.md$/u, ""), ...n.domains].join(" · ");
  }
  onChooseItem(n: VaultNote): void {
    this.choose(n);
  }
}

class BoardPicker extends FuzzySuggestModal<TFile | null> {
  constructor(app: App, private files: TFile[], private choose: (file: TFile | null) => void) {
    super(app);
    this.setPlaceholder("选择要添加到的画板");
  }
  getItems() { return [...this.files, null]; }
  getItemText(file: TFile | null) { return file ? file.path.replace(/\.md$/u, "") : "＋ 新建画板"; }
  onChooseItem(file: TFile | null) { this.choose(file); }
}
