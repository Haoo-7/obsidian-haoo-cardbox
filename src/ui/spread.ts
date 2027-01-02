import { prepareFuzzySearch, setIcon } from "obsidian";
import type { Pile, Point, VaultNote } from "../core";
import type { DropTarget } from "./canvas";
import { CARD_H, CARD_W, makeCard, pose } from "./card";
import { PaperHand } from "./folder-motion";
import { GridMotion } from "./grid-motion";
import type { Shelf } from "./shelf";

/** 同名的领域与待归类文件夹可以同时存在。 */
export const pileKey = (pile?: Pile) => !pile ? "all" : pile.pending ? "pending" : "domain:" + pile.name;

const BATCH = 40;

/** 全库和单个卡堆共用挑卡界面。选中项跟随笔记路径，搜索和滚动都不丢选择。 */
export class Spread {
  key = "all";
  private target?: DropTarget;
  private scope: HTMLSelectElement;
  private search: HTMLInputElement;
  private literature: HTMLButtonElement;
  private grid: HTMLElement;
  private gridMotion: GridMotion;
  private more: IntersectionObserver;
  private count: HTMLElement;
  private hint: HTMLElement;
  private chosen: HTMLButtonElement;
  private clear: HTMLButtonElement;
  private place: HTMLButtonElement;
  private organize: HTMLButtonElement;
  private selected = new Set<string>();
  private matches: VaultNote[] = [];
  private duplicates = new Set<string>();
  private showingSelected = false;
  private shown = 0;
  private dragging = false;
  private refreshAfterDrag = false;
  private cancelDrag?: () => void;
  private anchor?: HTMLElement;

  constructor(private shelf: Shelf) {
    const panel = shelf.layer;
    const header = panel.createDiv({ cls: "sk-picker-head" });
    this.scope = header.createEl("select", { cls: "dropdown", attr: { "aria-label": "查找范围" } });
    this.scope.onchange = () => {
      const pile = shelf.host.piles().find((p) => pileKey(p) === this.scope.value);
      if (pile) shelf.folder(pileKey(pile))?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      this.open(pile, this.target);
    };
    const field = header.createDiv({ cls: "sk-picker-field" });
    setIcon(field.createSpan(), "search");
    this.search = field.createEl("input", {
      attr: { type: "search", "aria-label": "搜索笔记", placeholder: "标题、路径或领域" },
    });
    this.search.oninput = () => this.filter();
    this.search.onkeydown = (e) => this.searchKey(e);
    this.literature = header.createEl("button", { cls: "clickable-icon sk-literature", attr: { type: "button" } });
    this.literature.onclick = () => {
      shelf.hideLiterature = !shelf.hideLiterature;
      this.updateLiteratureButton();
      this.filter();
    };
    this.updateLiteratureButton();
    this.count = header.createSpan({ cls: "sk-match-count", attr: { "aria-live": "polite" } });
    const close = header.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "收起卡堆", "aria-keyshortcuts": "Escape" } });
    setIcon(close, "x");
    close.onclick = () => shelf.close();

    this.grid = panel.createDiv({ cls: "sk-grid" });
    this.gridMotion = new GridMotion(this.grid);
    // 观察最后一张卡，宽屏一次放得下整批时也能继续加载。
    this.more = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting && e.target === this.grid.lastElementChild)) this.appendBatch();
    }, { root: this.grid, rootMargin: "240px 0px" });
    this.grid.onscroll = () => {
      if (this.grid.scrollTop) {
        this.gridMotion.stop();
        shelf.motion.stop();
      }
    };
    this.grid.onkeydown = (e) => this.gridKey(e);
    this.grid.onclick = (e) => {
      if (e.target === this.grid) shelf.close();
    };
    const footer = panel.createDiv({ cls: "sk-picker-foot" });
    this.hint = footer.createSpan({ cls: "sk-picker-hint" });
    this.chosen = footer.createEl("button", { cls: "sk-choice-count" });
    this.chosen.onclick = () => {
      this.showingSelected = !this.showingSelected;
      this.filter();
    };
    this.clear = footer.createEl("button", { cls: "sk-choice-clear", text: "清空" });
    this.clear.onclick = () => {
      this.selected.clear();
      this.showingSelected = false;
      this.filter();
      this.search.focus();
    };
    this.place = footer.createEl("button", { cls: "sk-place sk-i-tool clickable-icon" });
    this.place.onclick = () => this.confirm(this.matches[0]?.path, true);
    this.organize = footer.createEl("button", {
      cls: "sk-file-cards sk-i-tool clickable-icon",
      attr: { "aria-label": "归入卡堆", "aria-keyshortcuts": "Enter" },
    });
    setIcon(this.organize, "folder-input");
    this.organize.onclick = () => shelf.host.organize([...this.selected]);
  }

  private updateLiteratureButton(): void {
    const hidden = this.shelf.hideLiterature;
    this.literature.setAttribute("aria-label", hidden ? "显示文献笔记" : "隐藏文献笔记");
    this.literature.setAttribute("aria-pressed", String(hidden));
    setIcon(this.literature, hidden ? "eye-off" : "book-open");
  }

  open(pile?: Pile, target?: DropTarget): void {
    this.shelf.cancelPick(false);
    if (this.anchor && this.key !== pileKey(pile)) this.shelf.motion.fan(this.anchor, this, false);
    this.gridMotion.stop();
    if ((this.key === "pending") !== !!pile?.pending) this.selected.clear();
    this.key = pileKey(pile);
    this.target = target;
    this.search.value = "";
    this.showingSelected = false;
    this.refresh(true);
    this.focus();
  }

  focus(): void {
    (this.showingSelected ? this.chosen : this.search).focus({ preventScroll: true });
  }

  /** 只在当前文件夹仍存在时保留作用域，避免改名或归类后误选旧卡。 */
  refresh(animate = false): void {
    if (this.dragging) {
      this.refreshAfterDrag = true;
      return;
    }
    const piles = this.shelf.host.piles();
    if (this.key !== "all" && !piles.some((p) => pileKey(p) === this.key)) {
      this.shelf.close();
      return;
    }
    this.scope.empty();
    this.scope.createEl("option", { text: "全部笔记", value: "all" });
    for (const pile of piles) {
      const text = pile.name === "待归类" && !pile.pending ? "#" + this.shelf.host.prefix() + pile.name : pile.label ?? pile.name;
      this.scope.createEl("option", { text, value: pileKey(pile) });
    }
    this.scope.value = this.key;
    this.anchor = this.shelf.markOpen(this.key);
    const all = this.shelf.host.cards();
    const available = this.key === "pending" ? piles.find((p) => p.pending)?.cards ?? [] : all;
    const valid = new Set(available.map((n) => n.path));
    for (const path of this.selected) {
      if (!valid.has(path) || (this.key !== "pending" && this.shelf.host.onBoard(path))) this.selected.delete(path);
    }
    const seen = new Set<string>();
    this.duplicates.clear();
    for (const note of all) {
      if (seen.has(note.title)) this.duplicates.add(note.title);
      seen.add(note.title);
    }
    if (!this.selected.size) this.showingSelected = false;
    this.filter(!animate, animate);
    if (animate && this.anchor) this.shelf.motion.fan(this.anchor, this, true);
  }

  /** 首次打开、筛选和调整分栏时都先补齐视口，包含只露出一角的边缘行。 */
  fillViewport(): HTMLElement {
    const bottom = this.grid.getBoundingClientRect().bottom;
    while (this.shown < this.matches.length && this.grid.lastElementChild
      && this.grid.lastElementChild.getBoundingClientRect().top < bottom + CARD_H) {
      this.appendBatch();
    }
    return this.grid;
  }

  private filter(keepScroll = false, opening = false): void {
    const previous = this.matches;
    const pile = this.shelf.host.piles().find((p) => pileKey(p) === this.key);
    const all = this.shelf.host.cards();
    const scope = pile?.cards ?? all;
    let cards = scope;
    if (this.showingSelected) cards = all.filter((n) => this.selected.has(n.path));
    else if (this.shelf.hideLiterature) cards = scope.filter((n) => n.type !== "literature");
    this.literature.toggle(!this.showingSelected);
    this.search.parentElement?.toggle(!this.showingSelected);
    this.scope.toggle(!this.showingSelected);
    const query = this.showingSelected ? "" : this.search.value.trim();
    if (query) {
      const match = prepareFuzzySearch(query);
      const ranked: { note: VaultNote; score: number }[] = [];
      for (const note of cards) {
        const hit = match(`${note.title} ${note.domains.join(" ")} ${note.path}`);
        if (hit) ranked.push({ note, score: hit.score });
      }
      this.matches = ranked.sort((a, b) => b.score - a.score).map((result) => result.note);
    } else {
      this.matches = cards;
    }
    const top = keepScroll ? this.grid.scrollTop : 0;
    const limit = keepScroll ? Math.max(BATCH, this.shown) : BATCH;
    const focused = keepScroll ? this.grid.querySelector<HTMLElement>(".sk-choice:focus")?.dataset.path : undefined;
    // 切文件夹时交给夹口动画。搜索和索引更新时按路径复用按钮，包括未滚回视口的选中项。
    const before = opening ? undefined : this.gridMotion.capture(this.shelf.motion.papers(this.anchor));
    if (!opening && !keepScroll) this.shelf.motion.stop();
    const reuse = new Map<string, { button: HTMLButtonElement; note: VaultNote }>();
    if (!opening) {
      for (let i = 0; i < this.shown; i++) {
        const note = previous[i];
        reuse.set(note.path, { button: this.grid.children[i] as HTMLButtonElement, note });
      }
    }
    this.more.disconnect();
    if (opening || !this.matches.length || !this.shown) this.grid.empty();
    this.shown = 0;
    this.count.setText(`${this.showingSelected ? "已选 " : ""}${this.matches.length} 张`);
    this.count.toggleClass("is-reviewing", this.showingSelected);
    if (this.matches.length) {
      this.appendBatch(limit, reuse);
    } else {
      const empty = this.grid.createDiv({ cls: "sk-no-match" });
      const hint = pile ? "切换到「全部笔记」，把卡片拖到下方文件夹即可归入。" : "写好一篇笔记后，就可以把它放上画板。";
      if (!cards.length && scope.length) empty.createSpan({ text: "此范围内只有文献笔记，已全部隐藏" });
      else empty.createSpan({ text: query ? "没有匹配的笔记" : hint });
      if (query && pile) {
        const reset = empty.createEl("button", { text: "在全部笔记中搜索" });
        reset.onclick = () => {
          this.open(undefined, this.target);
          this.search.value = query;
          this.filter();
        };
      }
    }
    this.grid.scrollTop = top;
    if (focused) {
      const el = this.grid.querySelector<HTMLElement>(`.sk-choice[data-path="${CSS.escape(focused)}"]`);
      (el ?? (this.showingSelected ? this.chosen : this.search)).focus({ preventScroll: true });
    }
    this.feedback();
    this.fillViewport();
    if (before) this.gridMotion.play(before);
  }

  private appendBatch(limit = BATCH, reuse?: Map<string, { button: HTMLButtonElement; note: VaultNote }>): void {
    this.more.disconnect();
    const end = Math.min(this.matches.length, this.shown + limit);
    for (; this.shown < end; this.shown++) {
      const note = this.matches[this.shown];
      const old = reuse?.get(note.path);
      const same = old && (old.note === note || JSON.stringify(old.note) === JSON.stringify(note))
        && this.duplicates.has(note.title) === !!old.button.querySelector(".sk-choice-path");
      const button = same ? old.button : this.makeChoice(note);
      if (same) reuse!.delete(note.path);
      const slot = this.grid.children[this.shown];
      if (slot !== button) this.grid.insertBefore(button, slot);
      // Tab 可以直接从候选区进入底部操作，方向键在卡片之间移动。
      button.tabIndex = this.shown === 0 ? 0 : -1;
      this.updateChoice(button, note);
    }
    reuse?.forEach(({ button }) => button.remove());
    if (this.shown < this.matches.length && this.grid.lastElementChild) this.more.observe(this.grid.lastElementChild);
  }

  private makeChoice(note: VaultNote): HTMLButtonElement {
    const button = this.grid.createEl("button", { cls: "sk-choice", attr: { type: "button" } });
    button.dataset.path = note.path;
    const card = makeCard(note, note.path, this.key.startsWith("domain:") ? this.key.slice(7) : undefined);
    card.addClass("sk-fly");
    card.setAttribute("aria-hidden", "true");
    // 稳定的错位，搜索、清空再摊开时同一张纸仍是原来的角度。
    let seed = 17;
    for (const ch of note.path) seed = (seed * 31 + ch.codePointAt(0)!) >>> 0;
    pose(card, { x: seed % 9 - 4, y: (seed >> 8 & 7) - 3, r: ((seed >> 16 & 31) - 15) / 5 });
    button.appendChild(card);
    if (this.duplicates.has(note.title)) {
      const folder = note.path.slice(0, note.path.lastIndexOf("/") + 1);
      button.createSpan({ cls: "sk-choice-path", text: folder || "库根目录" });
    }
    this.bindDrag(button, note.path);
    return button;
  }

  private updateChoice(button: HTMLElement, note: VaultNote): void {
    const card = button.querySelector<HTMLElement>(".sk-fly")!;
    const on = this.shelf.host.onBoard(note.path);
    const locate = on && this.key !== "pending";
    const label = this.duplicates.has(note.title) ? note.path.replace(/\.md$/u, "") : note.title;
    if (locate) this.selected.delete(note.path);
    if (!note.domains.length && this.key === "all") card.querySelector(".sk-tag")?.setText(on ? "待归类" : "无领域标签");
    card.toggleClass("is-on", on);
    card.toggleClass("is-sel", this.selected.has(note.path));
    button.setAttribute("aria-label", locate ? `定位到「${label}」` : label);
    if (locate) button.removeAttribute("aria-pressed");
    else button.setAttribute("aria-pressed", String(this.selected.has(note.path)));
  }

  refreshOn(): void {
    const active = this.grid.doc.activeElement;
    for (const path of this.selected) {
      if (this.key !== "pending" && this.shelf.host.onBoard(path)) this.selected.delete(path);
    }
    if (this.showingSelected && this.matches.length !== this.selected.size) {
      if (!this.selected.size) this.showingSelected = false;
      this.filter(true);
      this.focus();
      return;
    }
    for (let i = 0; i < this.shown; i++) this.updateChoice(this.grid.children[i] as HTMLElement, this.matches[i]);
    this.feedback();
    if (active === this.place && this.place.disabled) this.focus();
  }

  private toggle(path: string, button: HTMLElement): void {
    if (this.selected.has(path)) this.selected.delete(path);
    else this.selected.add(path);
    button.setAttribute("aria-pressed", String(this.selected.has(path)));
    button.querySelector(".sk-card")?.toggleClass("is-sel", this.selected.has(path));
    if (this.showingSelected) {
      if (!this.selected.size) this.showingSelected = false;
      this.filter(true);
    } else this.feedback();
  }

  private feedback(): void {
    const count = this.selected.size;
    const pending = this.key === "pending";
    const onlyOnBoard = this.matches.length > 0 && this.matches.every((n) => this.shelf.host.onBoard(n.path));
    const single = !count && !pending && this.matches.length === 1;
    this.hint.toggle(!count && !!this.matches.length);
    const hint = onlyOnBoard ? "已在当前画板，点击卡片定位" : "点选多张，或直接拖到画板";
    this.hint.setText(pending ? "这里汇总全库各画板上还没有领域标签的笔记" : hint);
    this.chosen.toggle(!!count);
    this.chosen.setText(this.showingSelected ? "返回结果" : `查看已选 ${count} 张`);
    this.clear.toggle(!!count);
    const locate = single && onlyOnBoard;
    const action = locate ? "定位到卡片" : "放上画板";
    if (this.place.getAttribute("aria-label") !== action) {
      this.place.setAttribute("aria-label", action);
      setIcon(this.place, locate ? "locate" : "square-plus");
    }
    if (pending) this.place.removeAttribute("aria-keyshortcuts");
    else this.place.setAttribute("aria-keyshortcuts", "Enter");
    this.place.toggle(!pending || (!!count && [...this.selected].some((p) => !this.shelf.host.onBoard(p))));
    this.place.disabled = !count && !single;
    this.organize.toggle(pending);
    this.organize.disabled = !count;
  }

  private confirm(path?: string, place = false): void {
    const paths = this.selected.size ? [...this.selected] : path ? [path] : [];
    if (!paths.length) return;
    if (this.key === "pending" && !place) this.shelf.host.organize(paths);
    else {
      const placed = this.shelf.host.drop(paths, this.target, this.key !== "all");
      if (placed.length) this.shelf.revealDrop();
    }
  }

  private searchKey(e: KeyboardEvent): void {
    if (e.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "Enter" || e.key === "Tab") this.shelf.motion.stop();
    if (e.key === "ArrowDown") {
      e.preventDefault();
      this.grid.querySelector("button")?.focus();
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (this.selected.size || this.matches.length === 1) this.confirm(this.matches[0]?.path);
      else this.grid.querySelector("button")?.focus();
    }
  }

  private gridKey(e: KeyboardEvent): void {
    const button = (e.target as HTMLElement).closest<HTMLElement>(".sk-choice");
    if (!button || e.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      if (!button.hasAttribute("aria-pressed")) button.click();
      else {
        this.confirm(button.dataset.path);
        if (this.key.startsWith("domain:") && !button.hasAttribute("aria-pressed") && button.isConnected) {
          let next = button.nextElementSibling;
          while (next && !next.hasAttribute("aria-pressed")) next = next.nextElementSibling;
          if (next instanceof HTMLElement) next.focus();
          else this.focus();
        }
      }
      return;
    }
    const index = Array.from(this.grid.children).indexOf(button);
    const columns = this.grid.win.getComputedStyle(this.grid).gridTemplateColumns.split(" ").length;
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns };
    if (!(e.key in step)) return;
    e.preventDefault();
    const next = index + step[e.key];
    if (next < 0) (this.showingSelected ? this.chosen : this.search).focus();
    if (next >= this.shown) this.appendBatch();
    (this.grid.children[next] as HTMLElement | undefined)?.focus();
  }

  private bindDrag(button: HTMLButtonElement, path: string): void {
    let dragged = false;
    button.onclick = (e) => {
      if (dragged && e.detail) return;
      if (button.hasAttribute("aria-pressed")) this.toggle(path, button);
      else this.shelf.host.drop([path]);
    };
    button.onpointerdown = (e) => {
      dragged = false;
      if (e.button !== 0 || !button.hasAttribute("aria-pressed") || this.dragging) return;
      this.shelf.motion.stop();
      const card = button.querySelector<HTMLElement>(".sk-fly")!;
      const r = card.getBoundingClientRect();
      const grab: Point = [(e.clientX - r.left) * CARD_W / r.width, (e.clientY - r.top) * CARD_H / r.height];
      const paths = this.selected.has(path) ? [path, ...[...this.selected].filter((p) => p !== path)] : [path];
      const fresh = paths.filter((p) => !this.shelf.host.onBoard(p));
      const target = (event: PointerEvent): DropTarget => ({ x: event.clientX, y: event.clientY, grab });
      let hand: PaperHand | undefined;
      button.setPointerCapture(e.pointerId);
      button.onpointermove = (event) => {
        if (!hand && Math.hypot(event.clientX - e.clientX, event.clientY - e.clientY) < 4) return;
        if (!hand) {
          dragged = this.dragging = true;
          const papers = [card];
          for (const other of paths.slice(1, 3)) {
            const found = this.grid.querySelector<HTMLElement>(`.sk-choice[data-path="${CSS.escape(other)}"] .sk-fly`);
            if (found) papers.push(found);
          }
          hand = new PaperHand(this.shelf.root, papers, grab);
          this.shelf.dragging(true);
        }
        const folder = this.shelf.folderAt(event.clientX, event.clientY);
        hand.move(event, 1, folder);
        if (fresh.length && this.shelf.overBoard(event.clientX, event.clientY)) {
          this.shelf.host.preview(fresh, target(event));
        } else this.shelf.host.clearPreview();
      };
      const finish = (event?: PointerEvent) => {
        button.onpointermove = button.onpointerup = button.onpointercancel = button.onlostpointercapture = null;
        this.cancelDrag = undefined;
        if (!hand) return;
        this.dragging = false;
        const up = event?.type === "pointerup";
        const domain = up ? this.shelf.folderAt(event.clientX, event.clientY)?.dataset.pile : undefined;
        this.shelf.dragging(false);
        if (domain) {
          this.shelf.receive(domain, hand.lead);
          hand.remove();
          this.shelf.host.organize(paths, domain);
        } else if (up && fresh.length && this.shelf.overBoard(event.clientX, event.clientY)) {
          const placed = this.shelf.host.drop(fresh, target(event), true);
          hand.release(placed.length ? placed : undefined);
          if (placed.length) this.shelf.revealDrop();
        } else if (event) hand.release();
        else hand.remove();
        if (this.refreshAfterDrag && this.grid.isConnected && this.shelf.isOpen()) {
          this.refreshAfterDrag = false;
          this.refresh();
        }
      };
      this.cancelDrag = () => finish();
      button.onpointerup = button.onpointercancel = button.onlostpointercapture = finish;
    };
  }

  close(animate: boolean): void {
    this.cancelDrag?.();
    this.more.disconnect();
    this.grid.onscroll = null;
    if (animate && this.anchor) this.shelf.motion.fan(this.anchor, this, false);
    this.gridMotion.stop();
    this.shelf.dragging(false);
  }
}
