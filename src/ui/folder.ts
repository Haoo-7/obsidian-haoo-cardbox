import { Notice, setIcon } from "obsidian";
import { domainName, folderDomain, inkOf, validDomain } from "../core";
import type { Pile, Swatch, VaultNote } from "../core";
import { makeCard, pose } from "./card";
import { ease, reducedMotion, time } from "./motion";
import { peekPose } from "./folder-motion";
import type { Shelf } from "./shelf";

// 夹口的轮廓、高光和虚线入口共用同一段右侧页签曲线。
const RIM = "M0 32 Q0 18 14 18 H96 Q106 18 112 10 L118 3 Q121 0 128 0 H176 Q190 0 190 14";

function shell(strip: HTMLElement, cls: string) {
  const el = strip.createDiv({ cls: "sk-folder-shell " + cls });
  const back = el.createSvg("svg", { cls: "sk-f-back", attr: { viewBox: "0 0 190 140", "aria-hidden": "true" } });
  if (cls === "sk-new-folder") {
    back.createSvg("path", { attr: { d: RIM + " V126 Q190 140 176 140 H14 Q0 140 0 126 Z" } });
  } else {
    back.createSvg("rect", { attr: { width: 190, height: 140, rx: 14 } });
  }
  const front = el.createDiv({ cls: "sk-f-front" });
  front.style.setProperty("--sk-pocket", `path("${RIM} V140 H0 Z")`);
  const rim = front.createSvg("svg", { cls: "sk-f-rim", attr: { viewBox: "0 0 190 34", "aria-hidden": "true" } });
  rim.createSvg("path", { attr: { d: RIM } });
  const button = el.createEl("button", { cls: "sk-folder-hit", attr: { type: "button" } });
  return { el, front, button };
}

export function paintFolder(el: HTMLElement, swatch: Swatch): void {
  el.style.setProperty("--fc", swatch.id === "mist" ? "#f2f2f2" : swatch.hex);
  el.dataset.ink = inkOf(swatch.hex);
}

/** 夹内与摊开共用纸卡。只有图片加载成功后才盖住纸面。 */
function previewCard(note: VaultNote, pile: Pile): HTMLElement {
  const card = makeCard(note, note.path, pile.pending ? undefined : pile.name);
  card.addClass("sk-peek");
  if (note.cover) {
    const face = card.querySelector<HTMLElement>(".sk-front")!;
    const image = face.createEl("img", { cls: "sk-cover", attr: { alt: "", loading: "lazy", decoding: "async" } });
    image.onload = () => image.addClass("is-loaded");
    image.onerror = () => image.remove();
    image.src = note.cover;
  }
  return card;
}

interface Peek {
  note: VaultNote;
  el: HTMLElement;
}

/** 新卡排在现有预览前面，挑卡界面仍按原标题顺序展示。 */
function previewNotes(pile: Pile, previous: Pile | undefined, peeks: Peek[]): VaultNote[] {
  const visible: VaultNote[] = [];
  if (previous) {
    const cards = new Map(pile.cards.map((note) => [note.path, note]));
    const old = new Set(previous.cards.map((note) => note.path));
    for (const { note } of peeks) {
      const current = cards.get(note.path);
      if (current) visible.push(current);
    }
    for (const note of pile.cards) {
      if (!old.has(note.path)) visible.push(note);
    }
  }
  if (visible.length >= 3 || visible.length === pile.count) return visible.slice(-3);
  const slots = 3 - visible.length;
  const available = pile.cards.filter((note) => !visible.includes(note));
  const covers = available.filter((note) => note.cover).slice(0, slots);
  const papers = available.filter((note) => !note.cover).slice(0, slots - covers.length);
  return [...papers, ...covers, ...visible];
}

function changeCount(count: HTMLElement, text: string): void {
  count.parentElement?.querySelector(".sk-old-count")?.remove();
  const old = count.cloneNode(true) as HTMLElement;
  old.addClass("sk-old-count");
  count.after(old);
  const clear = { filter: "blur(0)", opacity: 1 };
  const blurred = { filter: "blur(2px)", opacity: 0 };
  const fade = old.animate([clear, blurred], { delay: time.press, duration: time.exit, fill: "both" });
  fade.onfinish = fade.oncancel = () => old.remove();
  count.setText(text);
  count.animate([blurred, clear], { delay: time.move, duration: time.exit, fill: "backwards" });
}

export class Folder {
  readonly el: HTMLElement;
  readonly button: HTMLButtonElement;
  private cards: HTMLElement;
  private title: HTMLElement;
  private count: HTMLElement;
  private peeks: Peek[] = [];

  constructor(strip: HTMLElement, public pile: Pile) {
    const { el, front, button } = shell(strip, "sk-folder");
    this.el = el;
    this.button = button;
    el.dataset.pile = pile.name;
    el.toggleClass("sk-pending", !!pile.pending);
    this.cards = el.createDiv({ cls: "sk-f-cards", attr: { "aria-hidden": "true" } });
    front.setAttribute("aria-hidden", "true");
    const title = front.createSpan({ cls: "sk-f-name" });
    if (pile.pending) setIcon(title.createSpan(), "inbox");
    this.title = title.createSpan();
    this.count = front.createSpan({ cls: "sk-f-count" });
    button.setAttribute("aria-expanded", "false");
    this.update(pile, true);
  }

  update(pile: Pile, initial = false): void {
    if (!initial && this.pile === pile) return;
    const animate = !initial && !reducedMotion(this.el);
    const label = pile.label ?? pile.name;
    const text = pile.pending ? `全库 · ${pile.count} 张` : pile.count ? `${pile.count} 张` : "暂无卡片";
    this.title.setText(label);
    if (animate && this.pile.count !== pile.count) changeCount(this.count, text);
    else this.count.setText(text);
    this.button.setAttribute("aria-label", `${label}，${text}`);
    this.button.disabled = !!pile.pending && !pile.count;
    this.el.toggleClass("is-empty", !pile.count);

    const notes = previewNotes(pile, initial ? undefined : this.pile, this.peeks);
    const old = new Map(this.peeks.map((peek) => [peek.note.path, peek]));
    let delay = 0;
    this.peeks = notes.map((note, i) => {
      const previous = old.get(note.path);
      const same = previous && (previous.note === note || JSON.stringify(previous.note) === JSON.stringify(note));
      const card = same ? previous.el : previewCard(note, pile);
      if (same) old.delete(note.path);
      if (this.cards.children[i] !== card) this.cards.insertBefore(card, this.cards.children[i] ?? null);
      pose(card, peekPose(i, notes.length));
      if (!previous && animate) {
        // 拖入后鼠标常停在夹面上。此时卡片落点更高，仍要从前片下方升起。
        const start = this.el.matches(":hover, :has(:focus-visible)") ? "0 96px" : "0 78px";
        card.animate([{ translate: start }, { translate: "0 0" }],
          { duration: time.fan - (notes.length - 1) * 30, delay, fill: "backwards", easing: ease.paper });
        delay += 30;
      }
      return { note, el: card };
    });
    for (const { el } of old.values()) el.remove();
    this.pile = pile;
  }
}

/** 虚线入口在原位变成编辑中的文件夹。索引刷新时保留输入和焦点。 */
export class NewFolder {
  readonly el: HTMLElement;
  private button: HTMLButtonElement;
  private form: HTMLFormElement;
  private input: HTMLInputElement;
  private submit: HTMLButtonElement;
  private prefix = "";
  private saving = false;

  constructor(strip: HTMLElement, private shelf: Shelf) {
    const { el, button, front } = shell(strip, "sk-new-folder");
    this.el = el;
    this.button = button;
    setIcon(button.createSpan(), "plus");
    button.createSpan({ text: "新建卡堆" });
    this.form = front.createEl("form", { cls: "sk-folder-form" });
    this.form.inert = true;
    this.input = this.form.createEl("input", {
      attr: { type: "text", placeholder: "卡堆名称", "aria-label": "卡堆名称", autocomplete: "off" },
    });
    this.submit = this.form.createEl("button", { text: "创建", attr: { type: "submit" } });
    const cancel = this.form.createEl("button", { text: "取消", attr: { type: "button" } });
    button.onclick = () => {
      el.getAnimations().forEach((a) => a.cancel());
      this.prefix = shelf.host.prefix();
      this.input.value = "";
      this.form.inert = false;
      button.inert = true;
      el.addClass("is-editing");
      this.validate();
      el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      this.input.focus({ preventScroll: true });
    };
    cancel.onclick = () => this.cancel(true);
    this.input.oninput = () => this.validate();
    this.form.onkeydown = (e) => {
      if (e.key !== "Escape" || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      this.cancel(true);
    };
    this.form.onsubmit = (e) => {
      e.preventDefault();
      void this.create();
    };
  }

  cancel(focus = false): void {
    if (this.form.inert || this.saving) return;
    this.el.removeClass("is-editing");
    this.button.inert = false;
    this.form.inert = true;
    if (focus) this.button.focus({ preventScroll: true });
  }

  private validate(): string {
    const label = domainName(this.input.value, this.prefix);
    const name = folderDomain(label);
    const duplicate = this.shelf.host.piles().some((p) => !p.pending && p.name === name);
    const valid = validDomain(name, this.prefix);
    const error = duplicate ? "名称重复" : this.input.value.trim() && !valid ? "名称无效" : "";
    this.input.setAttribute("aria-invalid", String(!!error));
    this.submit.setText(error || "创建");
    this.submit.disabled = !valid || duplicate;
    return label;
  }

  private async create(): Promise<void> {
    if (this.saving) return;
    const label = this.validate();
    if (this.submit.disabled) return;
    if (this.prefix !== this.shelf.host.prefix()) {
      this.cancel(true);
      new Notice("领域前缀已更改，请重新输入。");
      return;
    }
    this.saving = true;
    this.input.readOnly = this.submit.disabled = true;
    try {
      await this.shelf.host.setFolder(label, true);
    } catch (error) {
      new Notice(error instanceof Error ? error.message : "无法保存卡堆。");
      this.input.focus();
      return;
    } finally {
      this.saving = this.input.readOnly = this.submit.disabled = false;
    }
    this.cancel();
    if (this.shelf.motion.busy) {
      this.shelf.motion.stop();
      this.shelf.render();
    }
    const folder = this.shelf.folder("domain:" + folderDomain(label));
    if (!folder?.isConnected) return;
    folder.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    folder.querySelector<HTMLElement>(".sk-folder-hit")?.focus({ preventScroll: true });
    if (reducedMotion(folder)) return;
    this.settle(folder);
  }

  private settle(folder: HTMLElement): void {
    // 留下输入框和按钮的短暂残影，原输入文字直接滑到夹面标题的位置。
    const front = folder.querySelector<HTMLElement>(".sk-f-front")!;
    const controls = front.appendChild(this.form.cloneNode(true) as HTMLFormElement);
    const input = controls.querySelector("input")!;
    input.value = input.placeholder = "";
    const fade = controls.animate([{ opacity: 1 }, { opacity: 0 }], { duration: time.exit });
    fade.onfinish = fade.oncancel = () => controls.remove();
    const settle = { duration: time.turn, delay: 40, easing: ease.paper, fill: "backwards" } as const;
    front.animate([{ height: "113px" }, { height: "104px" }], settle);
    folder.querySelector(".sk-f-name")?.animate([{ transform: "translate(10px,-35px)" }, { transform: "none" }], settle);
    folder.querySelector(".sk-f-count")?.animate([{ opacity: 0, filter: "blur(2px)" }, { opacity: 1, filter: "blur(0)" }],
      { duration: time.exit, delay: 280, fill: "backwards" });
    this.el.animate([{ opacity: 0, transform: "translateX(-30px)" }, { opacity: 1, transform: "none" }],
      { duration: time.turn, delay: 260, easing: ease.out, fill: "backwards" });
  }
}
