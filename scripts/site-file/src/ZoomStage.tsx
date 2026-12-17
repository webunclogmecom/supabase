// One photo that comes closer like on a phone (Trello #287; Fred, 2026-12-17: "it seems we can't zoom the image natively on the phone as
// an image should be. And on the PC i think we need something for that too"): two fingers, a double tap, the mouse wheel, a drag, the
// keys + - 0. Nothing lies on the photo: Fred tried three ways and took "fingers only" (pick Z). 🛑 No buttons, no magnifying glass. Used by
// the driver's large photo and by the Page Builder's. The photo never leaves its box and always comes back whole.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { clamp, hold, TAP_ZOOM, WHOLE, zoomAt, type Size, type View } from "@/lib/zoom";

/** `children` fills the photo's own box; `over` lies on the box and does not move (arrows): away while the photo is close.
 *  `ratio`: height / width, null until the photo is read. `photoKey`: a new photo starts whole.
 *  `onSwipe`: a swipe on the whole photo (1 = to the next). */
export function ZoomStage({ ratio, photoKey, onSwipe, onCloser, className, over, children }: {
  ratio: number | null;
  photoKey: string;
  onSwipe?: (d: 1 | -1) => void;
  /** Said once for a photo, when it is close enough to need a sharper copy. */
  onCloser?: () => void;
  className?: string;
  over?: ReactNode;
  children: ReactNode;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<Size>({ w: 0, h: 0 });
  const [view, setView] = useState<View>(WHOLE);
  const [soft, setSoft] = useState(false); // glide for a tap or a key; follow the hand at once otherwise
  const w = ratio && room.w ? Math.min(room.w, room.h / ratio) : 0, photo = { w, h: w * (ratio ?? 0) };
  const now = useRef({ view, room, photo });
  now.current = { view, room, photo };
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const hand = useRef<{ x: number; y: number; view: View; apart: number; pinched: boolean } | null>(null);
  const tap = useRef({ x: 0, y: 0, at: 0 });

  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const read = () => setRoom({ w: el.clientWidth, h: el.clientHeight });
    read();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(read);
    ro?.observe(el);
    return () => ro?.disconnect();
  }, []);
  useEffect(() => { setSoft(false); setView(WHOLE); fingers.current.clear(); hand.current = null; }, [photoKey]);
  useEffect(() => { setView((v) => hold(v, room, { w, h: w * (ratio ?? 0) })); }, [room, w, ratio]);
  const close = view.s > 1.6;
  useEffect(() => { if (close) onCloser?.(); }, [close, photoKey]); // eslint-disable-line react-hooks/exhaustive-deps

  /** From the box's middle. */
  const from = (x: number, y: number) => {
    const b = stage.current!.getBoundingClientRect();
    return { x: x - b.left - b.width / 2, y: y - b.top - b.height / 2 };
  };
  const to = useCallback((s: number, px = 0, py = 0, glide = true) => {
    const n = now.current;
    if (!n.photo.w) return;
    setSoft(glide);
    setView(zoomAt(n.view, s, px, py, n.room, n.photo));
  }, []);

  useEffect(() => {
    // the browser must not scroll or zoom the page itself: React's own wheel listener cannot say so
    const el = stage.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const b = el.getBoundingClientRect(), lines = e.deltaMode === 1 ? 30 : 1; // a mouse wheel that counts lines (Firefox)
      to(now.current.view.s * Math.exp(-clamp(e.deltaY * lines, -120, 120) * (e.ctrlKey ? 0.012 : 0.0025)), e.clientX - b.left - b.width / 2, e.clientY - b.top - b.height / 2, false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const s = now.current.view.s;
      if (e.key === "+" || e.key === "=") to(s * 1.5);
      else if (e.key === "-") to(s / 1.5);
      else if (e.key === "0") to(1);
      else return;
      e.preventDefault();
    };
    // the swipe is ours: else the browser glides on after it and eats the next press on a button (Chrome)
    const mine = (e: TouchEvent) => { if (e.cancelable) e.preventDefault(); };
    el.addEventListener("touchmove", mine, { passive: false });
    el.addEventListener("wheel", wheel, { passive: false });
    window.addEventListener("keydown", key);
    return () => { el.removeEventListener("touchmove", mine); el.removeEventListener("wheel", wheel); window.removeEventListener("keydown", key); };
  }, [to]);

  const spread = () => {
    const [a, b] = [...fingers.current.values()];
    return b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, apart: Math.hypot(a.x - b.x, a.y - b.y) } : { ...a, apart: 0 };
  };
  const grab = (pinched: boolean) => { hand.current = { ...spread(), view: now.current.view, pinched }; };
  const down = (e: ReactPointerEvent) => {
    // a second finger that lands on a button is still the second finger of a pinch
    if ((!fingers.current.size && (e.target as Element).closest("button")) || (e.pointerType === "mouse" && e.button !== 0)) return;
    if (fingers.current.size >= 2) return;
    stage.current?.setPointerCapture(e.pointerId);
    fingers.current.set(e.pointerId, from(e.clientX, e.clientY));
    setSoft(false);
    grab(fingers.current.size === 2 || !!hand.current?.pinched);
  };
  const move = (e: ReactPointerEvent) => {
    if (!fingers.current.has(e.pointerId) || !hand.current) return;
    fingers.current.set(e.pointerId, from(e.clientX, e.clientY));
    const h = hand.current, at = spread(), n = now.current;
    if (h.apart && at.apart) {
      const z = zoomAt(h.view, (h.view.s * at.apart) / h.apart, h.x, h.y, n.room, n.photo);
      setView(hold({ s: z.s, x: z.x + at.x - h.x, y: z.y + at.y - h.y }, n.room, n.photo));
    } else if (h.view.s > 1) setView(hold({ s: h.view.s, x: h.view.x + at.x - h.x, y: h.view.y + at.y - h.y }, n.room, n.photo));
  };
  const up = (e: ReactPointerEvent) => {
    const h = hand.current, at = fingers.current.get(e.pointerId);
    if (!h || !at || !fingers.current.delete(e.pointerId)) return;
    if (fingers.current.size) return grab(true); // one finger of two is up: the other goes on moving the photo
    hand.current = null;
    if (now.current.view.s < 1.05) { setSoft(true); setView(WHOLE); }
    if (h.pinched || e.type === "pointercancel") return;
    const dx = at.x - h.x, dy = at.y - h.y;
    if (Math.hypot(dx, dy) > 10) {
      if (h.view.s === 1 && Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) onSwipe?.(dx < 0 ? 1 : -1);
      return;
    }
    const last = tap.current, t = Date.now();
    if (t - last.at < 320 && Math.hypot(at.x - last.x, at.y - last.y) < 40) {
      tap.current = { x: 0, y: 0, at: 0 };
      to(now.current.view.s > 1 ? 1 : TAP_ZOOM, at.x, at.y);
    } else tap.current = { x: at.x, y: at.y, at: t };
  };

  return (
    <div
      ref={stage}
      data-zoom={view.s.toFixed(2)}
      className={`relative select-none overflow-hidden ${view.s > 1 ? "cursor-grab active:cursor-grabbing" : "cursor-zoom-in"} ${className ?? ""}`}
      style={{ touchAction: "none", overscrollBehavior: "contain" }}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
    >
      <div
        data-zoom-photo
        className={`absolute left-1/2 top-1/2 ${soft ? "transition-transform duration-200 ease-out motion-reduce:transition-none" : ""}`}
        style={{ ...(w ? { width: w, height: photo.h } : { width: "100%", height: "100%" }), transform: `translate(-50%, -50%) translate(${view.x}px, ${view.y}px) scale(${view.s})` }}
      >
        {children}
      </div>
      {view.s === 1 && over}
    </div>
  );
}
