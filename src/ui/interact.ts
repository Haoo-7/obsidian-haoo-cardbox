import type { BoardCanvas, Item } from "./canvas";
import { pose, resetTilt, settle, tilter } from "./card";
import { PaperHand } from "./folder-motion";

export const MIN_ZOOM = 0.35;
const MAX_ZOOM = 1.6;

/**
 * 卡片上的指针：
 * - 按住拖动：挪位置，选中的几张一起动；
 * - 没动就松手：单击选中，⇧ 加选；⌘ / Ctrl 单击在右侧分栏打开原笔记；
 * - 双击：翻面；右键：菜单。
 */
export function bindCard(c: BoardCanvas, it: Item): void {
  const el = it.el;
  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    c.root.focus({ preventScroll: true });
    // 按住 ⌥ 从卡面拖：拉一条连线，不挪卡片。
    if (e.altKey) { c.links.start(it, e); return; }
    const add = e.shiftKey;
    // 按下就选中，不等松手：点下去的那一刻就要看到选中环。
    // 已经选中的卡要等松手再处理：可能是要拖着整组走，也可能是 ⇧ 单击取消选中。
    const wasSel = el.hasClass("is-sel");
    if (!wasSel) c.select(it, add);
    el.addClass("is-press");
    const group = el.hasClass("is-sel") ? c.selected() : [it];
    if (!group.includes(it)) group.push(it);
    const start = group.map((g) => [g.node.x, g.node.y]);
    const tilt = tilter(el);
    const rect = el.getBoundingClientRect();
    const grab: [number, number] = [(e.clientX - rect.left) / c.view.zoom, (e.clientY - rect.top) / c.view.zoom];
    let hand: PaperHand | undefined;
    let moved = false, lastX = e.clientX;
    const paths = group.filter((g) => !g.node.missing).map((g) => g.node.file);
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const z = c.view.zoom, dx = (ev.clientX - e.clientX) / z, dy = (ev.clientY - e.clientY) / z;
      if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 3) return;
      if (!moved) { moved = true; el.removeClass("is-press"); }
      const overShelf = paths.length && ev.clientY >= c.vp.getBoundingClientRect().bottom;
      const target = paths.length ? c.host.folderAt(ev.clientX, ev.clientY) : undefined;
      if (overShelf) {
        hand ??= new PaperHand(c.root.parentElement!, [el, ...group.filter((g) => g !== it).map((g) => g.el)].slice(0, 3), grab);
        hand.move(ev, c.view.zoom, target);
      } else if (hand) {
        hand.remove();
        hand = undefined;
      }
      group.forEach((g, i) => {
        if (!overShelf) { g.node.x = start[i][0] + dx; g.node.y = start[i][1] + dy; }
        g.el.toggleClass("is-drag", !overShelf);
        pose(g.el, g.node, 0);
      });
      c.links.render();
      // 拖到卡堆时只归类。不要让之前排队的自动保存写入拖动途中的坐标。
      group.forEach((g, i) => { [g.node.x, g.node.y] = start[i]; });
      if (overShelf) resetTilt(el);
      else tilt(ev.clientX - lastX);
      lastX = ev.clientX;
    };
    // 松手可能以三种方式到达：pointerup、pointercancel、指针捕获被收回（lostpointercapture）。
    // 漏掉后两种的话，卡会卡在「拖着」的状态，下一次保存还会把半截的坐标写进笔记。只处理第一次。
    let ended = false;
    const up = (ev: PointerEvent) => {
      if (ended) return;
      ended = true;
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      el.removeEventListener("lostpointercapture", up);
      el.removeClass("is-press");
      if (moved) {
        const domain = paths.length ? c.host.folderAt(ev.clientX, ev.clientY)?.dataset.pile : undefined;
        c.host.clearFolder();
        const r = c.vp.getBoundingClientRect();
        const placed = ev.type === "pointerup" && ev.clientX >= r.left && ev.clientX < r.right
          && ev.clientY >= r.top && ev.clientY < r.bottom;
        group.forEach((g, i) => {
          if (placed) {
            g.node.x = Math.round(start[i][0] + (ev.clientX - e.clientX) / c.view.zoom);
            g.node.y = Math.round(start[i][1] + (ev.clientY - e.clientY) / c.view.zoom);
          }
          g.el.removeClass("is-drag");
          pose(g.el, g.node, 0);
          if (placed) settle(g.el);
          else resetTilt(g.el);
        });
        c.links.render();
        if (placed) c.host.changed();
        else if (ev.type === "pointerup" && domain) {
          if (hand) c.host.receive(domain, hand.lead);
          c.host.organize(paths, domain);
        }
        hand?.remove();
      } else if (e.metaKey || e.ctrlKey) {
        if (!it.node.missing) c.host.open(it.node.file, true);
      } else if (wasSel) {
        // 点的是已经选中的卡：⇧ 单击取消它；普通单击收成只选它一张。
        if (add) c.select(it, true);
        else c.select(it, false);
      }
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("lostpointercapture", up);
  });
  // 双击翻面；缺失卡片背面什么都没有，双击就是重新指向。
  el.addEventListener("dblclick", (e) => { e.stopPropagation(); if (it.node.missing) c.host.relink(it.node); else void c.flip(it); });
  el.addEventListener("contextmenu", (e) => { e.preventDefault(); e.stopPropagation(); c.host.menu(e, it); });
  el.addEventListener("mouseover", (e) => { if (!it.node.missing) c.host.hover(e, it.node.file, el); });
}

/** 画板空白处：拖动平移，单击取消选中；⌘ / Ctrl + 滚轮（含触控板双指捏合）缩放，普通滚轮平移。 */
export function bindViewport(c: BoardCanvas): void {
  const vp = c.vp;
  c.root.tabIndex = 0;
  vp.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    c.root.focus({ preventScroll: true });
    const v = c.view, s = { x: v.x, y: v.y };
    let moved = false;
    vp.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - e.clientX, dy = ev.clientY - e.clientY;
      if (!moved && Math.hypot(dx, dy) < 3) return;
      moved = true;
      vp.addClass("is-pan");
      v.x = s.x + dx;
      v.y = s.y + dy;
      c.applyView();
    };
    let ended = false;
    const up = () => {
      if (ended) return;
      ended = true;
      vp.removeEventListener("pointermove", move);
      vp.removeEventListener("pointerup", up);
      vp.removeEventListener("pointercancel", up);
      vp.removeEventListener("lostpointercapture", up);
      vp.removeClass("is-pan");
      if (moved) c.host.viewChanged();
      else c.clearSel();
    };
    vp.addEventListener("pointermove", move);
    vp.addEventListener("pointerup", up);
    vp.addEventListener("pointercancel", up);
    vp.addEventListener("lostpointercapture", up);
  });
  let t = 0;
  vp.addEventListener("wheel", (e) => {
    e.preventDefault();
    const v = c.view;
    if (e.ctrlKey || e.metaKey) {
      const r = vp.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
      const wx = (px - v.x) / v.zoom, wy = (py - v.y) / v.zoom;
      v.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.zoom * Math.exp(-e.deltaY * 0.0025)));
      v.x = px - wx * v.zoom;
      v.y = py - wy * v.zoom;
    } else {
      v.x -= e.deltaX;
      v.y -= e.deltaY;
    }
    c.applyView();
    window.clearTimeout(t);
    t = window.setTimeout(() => c.host.viewChanged(), 300);
  }, { passive: false });
}
