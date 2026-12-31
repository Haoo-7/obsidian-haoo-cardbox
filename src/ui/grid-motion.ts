import { ease, reducedMotion, time } from "./motion";

interface Slot {
  el: HTMLElement;
  rect: DOMRect;
  opacity: number;
  scale: number;
}

/** 根据路径衔接同一张纸。只量视口内的候选，退出层不参与网格布局或键盘导航。 */
export class GridMotion {
  private running = new Set<Animation>();
  private exits?: HTMLElement;

  constructor(private grid: HTMLElement) {}

  private visible(flying?: Map<string, DOMRect>): Map<string, Slot> {
    const area = this.grid.getBoundingClientRect();
    const slots = new Map<string, Slot>();
    for (const el of this.grid.querySelectorAll<HTMLElement>(".sk-choice")) {
      const path = el.dataset.path!;
      const paper = flying?.get(path);
      const rect = el.getBoundingClientRect();
      if (!paper && rect.top >= area.bottom && !this.running.size) break;
      let scale = 1;
      if (paper) {
        const target = el.querySelector(".sk-fly")!.getBoundingClientRect();
        if (!target.width) continue;
        scale = paper.width / target.width;
        rect.x += paper.x - target.x + (paper.width - target.width) / 2;
        rect.y += paper.y - target.y + (paper.height - target.height) / 2;
      } else if (this.running.size && rect.width && el.offsetWidth) {
        // 连续按键时，上一轮从飞行层接过来的缩放还未归零。
        scale = rect.width / el.offsetWidth;
        rect.x += (rect.width - el.offsetWidth) / 2;
        rect.y += (rect.height - el.offsetHeight) / 2;
      }
      if (rect.bottom <= area.top || rect.top >= area.bottom) continue;
      const opacity = this.running.size ? Number(el.win.getComputedStyle(el).opacity) : 1;
      slots.set(path, { el, rect, opacity, scale });
    }
    return slots;
  }

  /** 新输入打断滑动时，先读出这一帧的位置，再取消旧动画。 */
  capture(flying?: Map<string, DOMRect>): Map<string, Slot> | undefined {
    const before = reducedMotion(this.grid) ? undefined : this.visible(flying);
    this.stop();
    return before;
  }

  play(before: Map<string, Slot>): void {
    const current = this.visible();
    const area = this.grid.getBoundingClientRect();
    // 先让原卡滑开，再显出新标题。两者在同一时刻落定。
    const enterDelay = before.size ? time.press : 0;
    for (const [path, { el, rect }] of current) {
      const old = before.get(path);
      before.delete(path);
      const x = old ? old.rect.left - rect.left : 0;
      const y = old ? old.rect.top - rect.top : 6;
      if (!x && !y && old?.opacity === 1 && old.scale === 1) continue;
      const delay = old ? 0 : enterDelay;
      const motion = el.animate([
        { translate: `${x}px ${y}px`, opacity: old?.opacity ?? 0, scale: old?.scale ?? 1 },
        { translate: "0 0", opacity: 1, scale: 1 },
      ], { delay, duration: time.move - delay, easing: ease.out, fill: "backwards" });
      this.running.add(motion);
      motion.onfinish = motion.oncancel = () => this.running.delete(motion);
    }

    const leaving = [...before.values()].filter(({ el }) => !this.grid.contains(el));
    if (!leaving.length) return;
    const exits = this.exits = this.grid.parentElement!.createDiv({ cls: "sk-grid-exit", attr: { "aria-hidden": "true" } });
    exits.inert = true;
    exits.style.top = `${this.grid.offsetTop}px`;
    exits.style.height = `${area.height}px`;
    for (const { el, rect, opacity, scale } of leaving) {
      el.removeClass("sk-choice");
      el.style.left = `${rect.left - area.left}px`;
      el.style.top = `${rect.top - area.top}px`;
      el.style.opacity = String(opacity);
      el.style.scale = String(scale);
      exits.appendChild(el);
    }
    const fade = exits.animate([{ opacity: 1 }, { opacity: 0 }], { duration: time.exit, easing: ease.out, fill: "forwards" });
    const empty = this.grid.querySelector(".sk-no-match");
    if (empty) empty.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: time.exit, delay: time.press, easing: ease.out, fill: "backwards",
    });
    fade.onfinish = fade.oncancel = () => {
      exits.remove();
      if (this.exits === exits) this.exits = undefined;
    };
  }

  stop(): void {
    this.running.forEach((a) => a.cancel());
    this.running.clear();
    this.exits?.remove();
    this.exits = undefined;
  }
}
