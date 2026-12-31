import type { Point } from "../core";
import { CARD_H, CARD_W, pose, resetTilt, tilter } from "./card";
import { ease, reducedMotion, time } from "./motion";
import type { FolderAnimation } from "./motion";
import type { Spread } from "./spread";

const PEEK_SCALE = 88 / CARD_W;
const staggerEase = "cubic-bezier(.2,.8,.2,1)";
const quickDelay = time.fan - time.spread;
const flightTiming = {
  staggered: { rise: 200, travel: time.spread, step: 18, maxDelay: 360, start: staggerEase, glide: staggerEase },
  quick: { rise: time.exit, travel: time.spread - time.exit, step: 12, maxDelay: quickDelay, start: ease.in, glide: ease.out },
  fold: { rise: time.press, travel: time.turn - time.press, step: 8, maxDelay: quickDelay, start: ease.smooth, glide: ease.out },
};

/** 190 × 138 的夹口里，先居中，再左右让位，第三张压在最前面。 */
const PEEKS = [
  [{ x: 49, y: 20, r: -2 }],
  [{ x: 23, y: 22, r: -5 }, { x: 78, y: 19, r: 4 }],
  [{ x: 6, y: 25, r: -6 }, { x: 95, y: 25, r: 6 }, { x: 50, y: 20, r: -1 }],
];

export function peekPose(i: number, count: number) {
  return { ...PEEKS[count - 1][i], s: PEEK_SCALE };
}

/** 用卡片中心换算位置，可以从悬停抬起到一半的姿态接着抽。 */
function paperTransform(el: HTMLElement, root: DOMRect, zoom = 1, r = el.getBoundingClientRect()): string {
  const m = new DOMMatrixReadOnly(el.win.getComputedStyle(el).transform);
  const x = r.left - root.left + (r.width - CARD_W) / 2;
  const y = r.top - root.top + (r.height - CARD_H) / 2;
  return `translate(${x}px, ${y}px) rotate(${Math.atan2(m.b, m.a)}rad) scale(${Math.hypot(m.a, m.b) * zoom})`;
}

interface Flight {
  outgoing: boolean;
  spread?: Spread;
  width: number;
  height: number;
  left: number;
  animations: Animation[];
  stage: HTMLElement;
  buttons: HTMLElement[];
}

/** 临时在滚动容器外拷贝同一张磨砂前片，让纸卡在它背后穿过夹口。 */
function pocket(stage: HTMLElement, anchor: HTMLElement, root: DOMRect) {
  const rect = anchor.getBoundingClientRect();
  const zoom = rect.width / 190;
  const left = rect.left - root.left, top = rect.top - root.top;
  const lip = stage.createDiv({ cls: "sk-lip" });
  lip.style.transform = `translate(${left}px, ${top}px) scale(${zoom})`;
  lip.style.setProperty("--fc", anchor.style.getPropertyValue("--fc"));
  lip.dataset.ink = anchor.dataset.ink;
  const front = anchor.querySelector<HTMLElement>(".sk-f-front")!;
  const copy = lip.appendChild(front.cloneNode(true) as HTMLElement);
  // cloneNode 不复制动画，切换计数或刚创建时只保留最终文字。
  copy.querySelectorAll(".sk-old-count, .sk-folder-form").forEach((el) => el.remove());
  const at = (x: number, y: number, r: number, s: number) => {
    const dx = left + x * zoom + (s * zoom - 1) * CARD_W / 2;
    const dy = top + y * zoom + (s * zoom - 1) * CARD_H / 2;
    return `translate(${dx}px, ${dy}px) rotate(${r}deg) scale(${s * zoom})`;
  };
  return { front, copy, at, zoom };
}

function facing(grid: HTMLElement, area: DOMRect) {
  const result = [];
  for (const button of grid.querySelectorAll<HTMLElement>(".sk-choice")) {
    // 纸面有轻微错位和旋转。只露出一角的边缘卡也要跟着整排进出。
    const card = button.querySelector<HTMLElement>(".sk-fly")!;
    const rect = card.getBoundingClientRect();
    if (rect.top > area.bottom + CARD_H) break;
    if (rect.bottom > area.top && rect.top < area.bottom) result.push({ button, card, rect });
  }
  return result;
}

/** 同时切换卡堆时，前一个文件夹收回自己的卡，后一个文件夹照常抽出。 */
export class FolderMotion {
  private flights = new Map<HTMLElement, Flight>();
  private resize?: ResizeObserver;

  constructor(
    private root: HTMLElement,
    private folderAnimation: () => FolderAnimation,
    private onIdle: () => void,
  ) {}

  get busy(): boolean { return this.flights.size > 0; }

  /** 搜索打断摊开时，把仍在飞行的纸面交给网格，避免先闪到旧落点。 */
  papers(anchor?: HTMLElement): Map<string, DOMRect> | undefined {
    const flight = anchor && this.flights.get(anchor);
    if (!flight?.outgoing) return;
    const rects = new Map<string, DOMRect>();
    for (const card of flight.stage.querySelectorAll<HTMLElement>(".sk-fly")) {
      rects.set(card.dataset.path!, card.getBoundingClientRect());
    }
    return rects;
  }

  private reflow(): void {
    const bounds = this.root.getBoundingClientRect();
    for (const [anchor, flight] of [...this.flights]) {
      if (bounds.width === flight.width && bounds.height === flight.height) continue;
      // 分栏变化会改变行列和夹口位置。沿用已播放的时间，新露出的行加入同一轮动画。
      const clock = flight.animations[0];
      const time = Number(clock.currentTime);
      const elapsed = clock.playbackRate < 0 ? Number(clock.effect!.getComputedTiming().endTime) - time : time;
      this.finish(anchor);
      if (flight.outgoing && flight.spread && bounds.width && bounds.height) {
        this.fan(anchor, flight.spread, true, elapsed);
      }
    }
  }

  /** 归类时夹口接住纸卡，画板上的原卡仍留在原位。 */
  receive(anchor: HTMLElement, source: HTMLElement): void {
    if (reducedMotion(this.root)) return;
    this.finish(anchor);
    const root = this.root.getBoundingClientRect();
    const stage = this.root.createDiv({ cls: "sk-flight", attr: { "aria-hidden": "true" } });
    const { front, copy, at } = pocket(stage, anchor, root);
    const paper = stage.appendChild(source.cloneNode(true) as HTMLElement);
    paper.removeClass("sk-carried", "is-drag");
    const animations = [
      paper.animate([
        { transform: paperTransform(source, root), easing: ease.out },
        { transform: at(34, -46, -4, .74), offset: .34, easing: ease.smooth },
        { transform: at(51, 74, 1, PEEK_SCALE) },
      ], { duration: time.turn, fill: "both" }),
      copy.animate([
        { height: front.win.getComputedStyle(front).height },
        { height: "65px", offset: .45 },
        { height: anchor.matches(":hover:not(.is-empty), .is-open") ? "69px" : "76px" },
      ], { duration: time.turn, easing: ease.out, fill: "both" }),
    ];
    anchor.addClass("is-receiving");
    this.start(anchor, stage, animations, [], false);
  }

  fan(anchor: HTMLElement, spread: Spread, outgoing: boolean, elapsed = 0): void {
    const root = this.root.getBoundingClientRect();
    const folder = anchor.getBoundingClientRect();
    if (!anchor.isConnected || reducedMotion(this.root) || folder.right <= root.left || folder.left >= root.right) return;
    const grid = spread.fillViewport();
    const area = grid.getBoundingClientRect();
    const targets = facing(grid, area);
    if (!targets.length) return;
    const buttons = targets.map((target) => target.button);
    const old = this.flights.get(anchor);
    if (old) {
      // 快速反向时沿当前轨迹折返。所有纸卡共享同一段时间轴，错时也一起倒转。
      if (old.outgoing !== outgoing && buttons.length === old.buttons.length
        && buttons.every((b, i) => b.dataset.path === old.buttons[i].dataset.path)) {
        old.buttons.forEach((b) => b.removeClass("is-flying"));
        old.buttons = buttons;
        old.spread = spread;
        buttons.forEach((b) => b.addClass("is-flying"));
        old.outgoing = outgoing;
        old.animations.forEach((a) => a.reverse());
        this.watch(anchor, old);
        return;
      }
      this.finish(anchor);
    }

    // 逐张版先从夹口抽出，再散到各自的格子。快速版把错峰压进整组时长内。
    const mode = outgoing ? this.folderAnimation() : "fold";
    const { rise, travel, step, maxDelay, start, glide } = flightTiming[mode];
    const interval = Math.min(step, maxDelay / Math.max(1, buttons.length - 1));
    const duration = rise + travel;
    const total = duration + interval * (buttons.length - 1);
    if (elapsed >= total) return;
    const stage = this.root.createDiv({ cls: "sk-flight", attr: { "aria-hidden": "true" } });
    const { front, copy, at, zoom } = pocket(stage, anchor, root);
    const peeks = Array.from(anchor.querySelectorAll<HTMLElement>(".sk-peek"));
    const animations: Animation[] = [];
    const hidden = at(54, 74, 0, .44);
    const visible = new Set<string>();
    // 先读出每个格子的实际位置，再统一写入浮层，避免每张都触发一次重排。
    const homes = peeks.map((peek) => paperTransform(peek, root, zoom));
    const cards = targets.map(({ card, rect }) => {
      const index = peeks.findIndex((p) => p.dataset.path === card.dataset.path);
      const clipped = rect.top < area.top || rect.bottom > area.bottom;
      return { card, out: paperTransform(card, root, 1, rect), index, clipped };
    });
    const turn = outgoing ? rise / duration : 1 - rise / duration;
    const edge = `inset(${area.top - root.top}px 0px ${root.bottom - area.bottom}px 0px)`;
    cards.forEach(({ card, out, index, clipped }, i) => {
      const home = homes[index] ?? hidden;
      // 逐张版在夹口轮流错开五个起点，快速版沿目标格子的方向抬起。
      const target = targets[i].rect;
      const lateral = (target.left + target.width / 2 - folder.left - folder.width / 2) / area.width;
      const slot = i % 5 - 2;
      const above = mode === "staggered"
        ? at(28 + slot * 16, -60, slot * 3, .8)
        : at(31 + lateral * 100, -52, lateral * 6, .76);
      const parent = clipped ? stage.createDiv({ cls: "sk-flight-edge" }) : stage;
      const paper = parent.appendChild(card.cloneNode(true) as HTMLElement);
      paper.removeClass("is-sel");
      const delay = (outgoing ? i : buttons.length - 1 - i) * interval;
      const timing = { duration, delay, endDelay: Math.max(0, total - duration - delay), fill: "both" } as const;
      if (index >= 0) {
        visible.add(card.dataset.path!);
        (clipped ? parent : paper).style.zIndex = String(index + 1);
        // 在夹口内显示封面，越过前片后换成可阅读的纸面，收回时反向播放。
        const face = paper.appendChild(peeks[index].firstElementChild!.cloneNode(true) as HTMLElement);
        const surface = paper.querySelector<HTMLElement>(".sk-in")!;
        const swapDelay = outgoing ? delay : delay + duration - rise;
        const swap = {
          duration: rise, delay: swapDelay, endDelay: Math.max(0, total - swapDelay - rise),
          direction: outgoing ? "normal" : "reverse", fill: "both",
        } as const;
        animations.push(
          face.animate([{ opacity: 1, height: "140px" }, { opacity: 0, height: CARD_H + "px" }], { ...swap, easing: glide }),
          surface.animate([{ opacity: 0 }, { opacity: 1, offset: .4 }, { opacity: 1 }], swap),
        );
      }
      if (clipped) {
        // 按屏幕坐标裁切，边界跟随第二段飞行收紧，交接给网格时不会盖住工具条或突然切掉半张纸。
        const full = "inset(0px)";
        animations.push(parent.animate([
          { clipPath: outgoing ? full : edge, easing: glide },
          { clipPath: full, offset: turn, easing: glide },
          { clipPath: outgoing ? edge : full },
        ], timing));
      }
      animations.push(paper.animate([
        { transform: outgoing ? home : out, easing: start },
        { transform: above, offset: turn, easing: glide },
        { transform: outgoing ? out : home },
      ], timing));
    });
    // 封面可能在当前搜索结果或可见网格之外，开合时仍要穿过夹口。
    peeks.forEach((peek, i) => {
      if (visible.has(peek.dataset.path!)) return;
      const paper = stage.appendChild(peek.cloneNode(true) as HTMLElement);
      paper.style.zIndex = String(i + 1);
      const frames = [{ transform: hidden }, { transform: homes[i] }];
      animations.push(paper.animate(outgoing ? frames.reverse() : frames,
        { duration: rise, delay: outgoing ? 0 : total - rise, endDelay: outgoing ? total - rise : 0, fill: "both", easing: glide }));
    });
    animations.push(copy.animate([
      { height: front.win.getComputedStyle(front).height },
      { height: outgoing || anchor.matches(":hover") ? "69px" : "76px" },
    ], { duration: time.move, endDelay: total - time.move, easing: ease.out, fill: "both" }));
    anchor.addClass("is-flying");
    buttons.forEach((b) => b.addClass("is-flying"));
    if (elapsed > 0) {
      const start = Number(this.root.doc.timeline.currentTime) - elapsed;
      for (const animation of animations) animation.startTime = start;
    }
    this.start(anchor, stage, animations, buttons, outgoing, spread);
  }

  private start(anchor: HTMLElement, stage: HTMLElement, animations: Animation[], buttons: HTMLElement[], outgoing: boolean, spread?: Spread): void {
    const { width, height } = this.root.getBoundingClientRect();
    const flight = {
      stage, animations, buttons, outgoing, spread, width, height,
      left: anchor.getBoundingClientRect().left,
    };
    this.flights.set(anchor, flight);
    if (!this.resize) {
      this.resize = new ResizeObserver(() => this.reflow());
      this.resize.observe(this.root);
    }
    this.watch(anchor, flight);
  }

  private watch(anchor: HTMLElement, flight: Flight): void {
    const direction = flight.outgoing;
    void Promise.allSettled(flight.animations.map((a) => a.finished)).then(() => {
      if (this.flights.get(anchor) === flight && flight.outgoing === direction) this.finish(anchor);
    });
  }

  private finish(anchor: HTMLElement): void {
    const flight = this.flights.get(anchor);
    if (!flight) return;
    this.flights.delete(anchor);
    // 重排会在同一轮回调里交接动画，不能在 ResizeObserver 回调里重复注册自己。
    if (!this.busy) queueMicrotask(() => {
      if (this.busy || !this.resize) return;
      this.resize.disconnect();
      this.resize = undefined;
      this.onIdle();
    });
    flight.animations.forEach((a) => a.cancel());
    flight.stage.remove();
    flight.buttons.forEach((b) => b.removeClass("is-flying"));
    anchor.removeClass("is-flying", "is-receiving");
  }

  stop(): void {
    for (const anchor of this.flights.keys()) this.finish(anchor);
  }

  checkAnchors(): void {
    for (const [anchor, flight] of this.flights) {
      if (anchor.getBoundingClientRect().left !== flight.left) this.finish(anchor);
    }
  }
}

/** 指针始终抓在同一个纸面位置。叠起的几张随手走，落点轮廓由画板另画。 */
export class PaperHand {
  private papers: HTMLElement[];
  private tilt: (dx: number) => void;
  private lastX?: number;
  private over?: HTMLElement;

  constructor(private root: HTMLElement, private origins: HTMLElement[], private grab: Point) {
    this.papers = origins.map((el) => {
      const paper = el.cloneNode(true) as HTMLElement;
      paper.removeClass("is-sel", "is-press", "is-on", "on-board", "sk-fly");
      paper.addClass("sk-carried", "is-drag");
      paper.setAttribute("aria-hidden", "true");
      paper.querySelectorAll(".sk-l-port").forEach((p) => p.remove());
      return paper;
    });
    this.root.append(...this.papers.slice().reverse());
    this.tilt = tilter(this.lead);
  }

  get lead(): HTMLElement { return this.papers[0]; }

  move(e: PointerEvent, zoom = 1, folder?: HTMLElement): void {
    const bounds = this.root.getBoundingClientRect();
    const target = folder?.getBoundingClientRect();
    const s = target ? target.width / 190 * .72 : zoom;
    const x = target ? target.left + (target.width - CARD_W * s) / 2 : e.clientX - this.grab[0] * s;
    const y = target ? target.top - 48 * s : e.clientY - this.grab[1] * s;
    const entering = folder && folder !== this.over && this.lastX !== undefined && !reducedMotion(this.root);
    const from = entering ? this.papers.map((paper) => paperTransform(paper, bounds)) : undefined;
    this.papers.forEach((paper, i) => {
      if (this.over !== folder) paper.getAnimations().forEach((a) => a.cancel());
      pose(paper, { x: x - bounds.left + i * 9, y: y - bounds.top + i * 7, r: i * 3, s });
      if (from) paper.animate([{ transform: from[i], offset: 0 }], { duration: time.exit, easing: ease.out });
    });
    this.over = folder;
    this.tilt(e.clientX - (this.lastX ?? e.clientX));
    this.lastX = e.clientX;
  }

  release(landings = this.origins): void {
    const root = this.root.getBoundingClientRect();
    const returning = landings === this.origins;
    this.papers.forEach((paper, i) => {
      const target = landings[i] ?? landings[0];
      if (!target?.isConnected || reducedMotion(this.root)) {
        paper.remove();
        return;
      }
      const zoom = target.hasClass("on-board") ? target.getBoundingClientRect().width / CARD_W : 1;
      const duration = returning ? time.turn : time.move;
      paper.removeClass("is-drag");
      resetTilt(paper);
      const flight = paper.animate([
        { transform: paperTransform(paper, root) },
        { transform: paperTransform(target, root, zoom) },
      ], { duration, easing: ease.out });
      if (!returning) target.animate([{ opacity: 0 }, { opacity: 1 }], { duration: time.press, delay: duration - time.press, fill: "backwards" });
      flight.onfinish = flight.oncancel = () => paper.remove();
    });
  }

  remove(): void { this.papers.forEach((paper) => paper.remove()); }
}
