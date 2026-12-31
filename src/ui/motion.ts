export type FolderAnimation = "staggered" | "quick";

/** 毫秒。快速展开和夹口预览共用半秒左右的时间。 */
export const time = {
  press: 90,
  exit: 140,
  move: 220,
  turn: 340,
  spread: 480,
  fan: 540,
} as const;

export const ease = {
  out: "cubic-bezier(.2,.75,.25,1)",
  in: "cubic-bezier(.4,0,.8,.3)",
  smooth: "cubic-bezier(.4,0,.2,1)",
  paper: "cubic-bezier(.22,.68,.32,1.1)",
} as const;

/** 每个画板独立使用同一组 CSS 和 Web Animations 参数，拖动时无需查询样式。 */
export function installMotion(root: HTMLElement): void {
  for (const [name, ms] of Object.entries(time)) root.style.setProperty(`--sk-time-${name}`, `${ms}ms`);
  for (const [name, curve] of Object.entries(ease)) root.style.setProperty(`--sk-ease-${name}`, curve);
}

export function reducedMotion(el: HTMLElement): boolean {
  return el.win.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** 浮层沿触发方向进出。独立的 translate 保留浮条本身的居中定位。 */
export function transitionSurface(el: HTMLElement, offset: number, onHidden?: () => void): void {
  const prior = el.getAnimations().find((a) => a.id === "sk-surface");
  const visible = { opacity: 1, translate: "0 0", scale: 1 };
  const closed = { opacity: 0, translate: `0 ${offset}px`, scale: .98 };
  let from: Keyframe = onHidden ? visible : closed;
  if (prior) {
    const style = el.win.getComputedStyle(el);
    from = { opacity: style.opacity, translate: style.translate, scale: style.scale };
    prior.onfinish = null;
    prior.cancel();
  }
  el.inert = !!onHidden;
  if (reducedMotion(el)) {
    onHidden?.();
    return;
  }
  const transition = el.animate([from, onHidden ? closed : visible], {
    id: "sk-surface",
    duration: onHidden ? time.exit : time.turn,
    easing: onHidden ? ease.in : ease.out,
    fill: onHidden ? "forwards" : "none",
  });
  if (onHidden) transition.onfinish = () => {
    onHidden();
    transition.cancel();
  };
}
