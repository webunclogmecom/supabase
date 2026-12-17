// A photo that comes closer (ZoomStage.tsx, Trello #287): the arithmetic, and the sharper copy that is shown when it is close.
import { useRef, useState } from "react";

export const MAX_ZOOM = 5;
export const TAP_ZOOM = 2.5;
export type Size = { w: number; h: number };
/** How close (1 = the whole photo) and how far the photo's middle is from the box's middle, in pixels. */
export type View = { s: number; x: number; y: number };
export const WHOLE: View = { s: 1, x: 0, y: 0 };
export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** The photo held in its box: no edge comes further in than the box's own. */
export function hold(v: View, room: Size, photo: Size): View {
  const s = clamp(v.s, 1, MAX_ZOOM), mx = Math.max(0, (photo.w * s - room.w) / 2), my = Math.max(0, (photo.h * s - room.h) / 2);
  return { s, x: clamp(v.x, -mx, mx) + 0, y: clamp(v.y, -my, my) + 0 };
}
/** Closer or further, the point of the photo under (px, py) staying where it is; px and py are measured from the box's middle. */
export function zoomAt(v: View, s: number, px: number, py: number, room: Size, photo: Size): View {
  const to = clamp(s, 1, MAX_ZOOM), k = to / v.s;
  return hold({ s: to, x: px - (px - v.x) * k, y: py - (py - v.y) * k }, room, photo);
}

/** The address of a sharper copy, or how to ask for it. */
export type Sharper = string | null | (() => Promise<string | null>);
/** [the sharper copy's address once it is here, what to call when the photo is close]. Asked once for a photo and shown only when it has
 *  loaded, so nothing blinks; when it does not come, the photo stays as it is. Our survey photos are kept at up to 4032 pixels. */
export function useSharper(id: string, sharp?: Sharper): [string | null, () => void] {
  const [got, setGot] = useState<{ id: string; url: string } | null>(null);
  const asked = useRef<string | null>(null);
  const closer = async () => {
    if (!sharp || asked.current === id || got?.id === id) return;
    asked.current = id;
    try {
      const url = typeof sharp === "function" ? await sharp() : sharp;
      if (!url) return;
      const copy = new Image();
      copy.src = url;
      await copy.decode();
      setGot({ id, url });
    } catch {
      asked.current = null; // asked again the next time it comes close
    }
  };
  return [got?.id === id ? got.url : null, () => void closer()];
}
