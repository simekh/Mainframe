import { createEffect, createMemo, createSignal, on } from 'solid-js';

/** How far a press on a row moves before it is a drag and no longer a click. */
const DRAG_THRESHOLD = 4;
/** How near the edge of a list that scrolls a drag scrolls it, and the most it does so in a frame. */
const EDGE = 36;
const EDGE_STEP = 12;

/** A row being dragged: where it was and where it would land, how far it has moved, and how far the others slide. */
interface Drag {
  key: string;
  from: number;
  to: number;
  dy: number;
  slot: number;
}

/**
 * Where the row at `from` lands once dragged by `dy`: past each row whose middle its leading edge has passed. The edge
 * rather than its own middle, which in rows of unlike heights may never get as far as the last row's.
 */
export function dropIndex(rows: readonly { top: number; bottom: number }[], from: number, dy: number): number {
  const { top, bottom } = rows[from];
  return rows.filter((row, i) => i !== from && (row.top + row.bottom) / 2 < (i < from ? top : bottom) + dy).length;
}

/** Which way another row slides while the row at `from` hovers over the slot at `to`: up (-1), down (1) or not at all. */
export function shiftOf(i: number, from: number, to: number): -1 | 0 | 1 {
  if (from < i && i <= to) return -1;
  if (to <= i && i < from) return 1;
  return 0;
}

/** Swallows the click that ends a drag, wherever the pointer was let go, so it presses nothing. */
function swallowClick(): void {
  const swallow = (e: MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
  };
  window.addEventListener('click', swallow, { capture: true, once: true });
  // A drag let go off any element gets no click, and the next real one must not be lost.
  setTimeout(() => window.removeEventListener('click', swallow, { capture: true }));
}

/**
 * Rows dragged up and down to a new place in their list. A press on one, past the threshold, drags it along the list,
 * kept within it; the others slide to make room, and letting go calls `onDrop`.
 */
export function createRowDrag(o: {
  /** The rows that drag, the list's first children in this order; none while the list doesn't show. A change ends a drag. */
  keys(): string[];
  onDrop(key: string, to: number): void;
  /** What in a row doesn't drag it: its own buttons. */
  ignore: string;
  /** What scrolls the list, if anything does: a drag held near its top or bottom edge scrolls it. */
  scroller?(): HTMLElement;
}) {
  const [drag, setDrag] = createSignal<Drag | null>(null);
  /** Ends the press under way, if any, without moving its row. */
  let letGo: (() => void) | undefined;
  // The list going, or a row coming or going, leaves nothing the drag measured true.
  // By value: the list is built anew at each change to a card, its rows the same.
  createEffect(on(createMemo(() => o.keys().join('\n')), () => letGo?.(), { defer: true }));

  const press = (e: PointerEvent & { currentTarget: HTMLElement }, key: string) => {
    if (e.button !== 0 || !o.keys().includes(key) || (e.target as Element).closest(o.ignore)) return;
    // One whose pointerup went astray.
    letGo?.();
    const list = e.currentTarget.parentElement!;
    const scroller = o.scroller?.();
    const startY = e.clientY;
    const startScroll = scroller?.scrollTop ?? 0;
    let y = startY;
    let frame: number | undefined;
    // Only once the press is a drag: a plain click needs none of it.
    const measure = () => {
      const keys = o.keys();
      const from = keys.indexOf(key);
      const rows = [...list.children].slice(0, keys.length).map((el) => el.getBoundingClientRect());
      const own = rows[from];
      return {
        from,
        rows,
        slot: own.height + (parseFloat(getComputedStyle(list).rowGap) || 0),
        min: rows[0].top - own.top,
        max: rows[rows.length - 1].bottom - own.bottom,
      };
    };
    let measured: ReturnType<typeof measure> | undefined;
    const follow = () => {
      const { from, rows, slot, min, max } = measured!;
      const dy = Math.min(Math.max(y - startY + (scroller?.scrollTop ?? 0) - startScroll, min), max);
      setDrag({ key, from, to: dropIndex(rows, from, dy), dy, slot });
    };
    // Each frame, as a pointer held still at the edge reports no move.
    const scroll = (el: HTMLElement) => {
      const { top, bottom } = el.getBoundingClientRect();
      const past = Math.min(y - top - EDGE, 0) + Math.max(y - bottom + EDGE, 0);
      const before = el.scrollTop;
      el.scrollTop += Math.min(Math.max(past / 3, -EDGE_STEP), EDGE_STEP);
      if (el.scrollTop !== before) follow();
      frame = requestAnimationFrame(() => scroll(el));
    };
    // On the window, not captured: a capture would take the click of a short press away from the row's button.
    const move = (ev: PointerEvent) => {
      // Its pointerup went astray.
      if ((ev.buttons & 1) === 0) return stop();
      if (measured === undefined && Math.abs(ev.clientY - startY) < DRAG_THRESHOLD) return;
      y = ev.clientY;
      if (measured === undefined) {
        measured = measure();
        if (scroller) scroll(scroller);
      }
      follow();
    };
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', drop);
      window.removeEventListener('pointercancel', stop);
      if (frame !== undefined) cancelAnimationFrame(frame);
      letGo = undefined;
      setDrag(null);
    };
    const drop = () => {
      const done = drag();
      stop();
      if (done === null) return;
      swallowClick();
      o.onDrop(done.key, done.to);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', drop);
    window.addEventListener('pointercancel', stop);
    letGo = stop;
  };

  return {
    press,
    dragging: () => drag()?.key ?? null,
    /** The row's `transform` while a drag is on: the dragged row follows the pointer, and the others make room. */
    transform(key: string, index: number): string | undefined {
      const d = drag();
      if (d === null) return undefined;
      const by = d.key === key ? d.dy : shiftOf(index, d.from, d.to) * d.slot;
      return by === 0 ? undefined : `translateY(${by}px)`;
    },
  };
}
