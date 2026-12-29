import type { PagePlace } from "./lightbox-pdf-place";

/** Where a person left a file: coming back to it shows the same zoom, turn and place. */
export type ReadingPlace = {
  zoom?: number;
  angle: number;
  /** The scroll position of a picture. */
  left?: number;
  top?: number;
  /** The place in a PDF. */
  at?: PagePlace;
  /** The zoom of the opening fit. While the file still has it, it follows the size of the view. */
  start?: number;
};

/** `start` is the fit a file opens with; it never enlarges the file. */
export type FitMode = "start" | "page" | "width";

/** A place on the screen, in client pixels. */
export type LightboxPoint = { x: number; y: number };

export const MIN_ZOOM = 0.025;
export const MAX_ZOOM = 5;
/** One press of plus or minus. */
export const ZOOM_STEP = 1.2;
/** The scale menu, in percent of the file's own size. */
export const ZOOM_CHOICES = [50, 75, 100, 125, 150, 200, 300] as const;

export const clampZoom = (value: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));

/** The width a vertical scroll bar takes from `area`; nothing where bars lie over the content. */
export const barWidth = (area: HTMLElement) => {
  const { overflowY } = area.style;
  area.style.overflowY = "scroll";
  const width = area.offsetWidth - area.clientWidth;
  area.style.overflowY = overflowY;
  return width;
};
/**
 * The zoom of a file in `area`, from the width it gets there. The bar that stands now belongs to the size or the state
 * before, so the file gets the whole width, or the width beside a bar if it is higher than the area with it (`down`).
 */
export const fitAcross = (area: HTMLElement, zoomAt: (width: number) => number, down: (zoom: number) => number) => {
  const zoom = zoomAt(area.offsetWidth);
  return down(zoom) > area.offsetHeight ? zoomAt(area.offsetWidth - barWidth(area)) : zoom;
};

/** Two fingers, or the wheel with Ctrl, hold the file while they zoom it. */
export type LightboxGesture = {
  running: () => boolean;
  /** Settles once no gesture holds the file: until then nothing under the fingers is replaced. */
  still: () => Promise<void>;
};
/** Takes the file at a place on the screen. The answer puts that part of it at another place, at the scale it has then. */
export type Grab = (at: LightboxPoint) => (to: LightboxPoint) => void;

/**
 * The ground around a file: the padding of `stack`, which holds the file and scrolls in `area`. The stylesheet owns it
 * (`--k2-lightbox-inset`) until a gesture puts the file where no scrolling reaches, such as a corner of a small picture
 * under the fingers. The ground then has the size this takes, and `reset` gives it back.
 */
export const createGround = (area: HTMLElement, stack: HTMLElement) => {
  /** The size of the file and the ground before it, since a gesture put it somewhere. */
  let moved: { width: number; height: number; left: number; top: number } | undefined;
  const inset = () => Number.parseFloat(getComputedStyle(stack).getPropertyValue("--k2-lightbox-inset")) || 0;
  /**
   * The scroll position that shows the file at the same place on the ground of the stylesheet, and the size of all that
   * scrolls there. The file then stands in the middle of the view that scroll bars leave.
   */
  const plain = () => {
    const { scrollLeft: left, scrollTop: top, clientWidth: across, clientHeight: down } = area;
    if (!moved) return { left, top, width: area.scrollWidth, height: area.scrollHeight };
    const room = inset();
    return {
      left: left - moved.left + Math.max(room, (across - moved.width) / 2),
      top: top - moved.top + room,
      width: Math.max(across, moved.width + 2 * room),
      height: Math.max(down, moved.height + 2 * room),
    };
  };
  return {
    inset,
    plain,
    moved: () => moved !== undefined,
    /** Measures the view once; the answer puts the upper left corner of a file of this size at a place on the screen. */
    measure: () => {
      const edge = area.getBoundingClientRect();
      const [room, across, down] = [inset(), area.offsetWidth, area.offsetHeight];
      const along = (start: number, length: number, view: number) => {
        // whole steps scroll, and the ground takes the rest of a pixel
        const scroll = start < 0 ? Math.ceil(room - start) : 0;
        const end = start + length;
        return { scroll, before: scroll + start, after: end > view ? room : scroll && Math.ceil(view - end) + 1 };
      };
      return ({ width, height }: { width: number; height: number }, corner: LightboxPoint) => {
        const x = along(corner.x - edge.left, width, across);
        const y = along(corner.y - edge.top, height, down);
        stack.dataset.ground = "";
        stack.style.cssText = `box-sizing:content-box;min-width:0;min-height:0;padding:${y.before}px ${x.after}px ${y.after}px ${x.before}px`;
        area.scrollTo(x.scroll, y.scroll);
        moved = { width, height, left: x.before, top: y.before };
      };
    },
    reset: () => {
      if (!moved) return;
      const { left, top } = plain();
      moved = undefined;
      stack.removeAttribute("data-ground");
      stack.removeAttribute("style");
      area.scrollTo(left, top);
    },
  };
};

/**
 * Whether what `area` shows is larger than its view, so that one finger moves it there. The ground a gesture left around
 * a file does not count: a file that fits stays one that fits, wherever two fingers put it.
 */
export const outgrows = (area: Element, side: "Width" | "Height") => {
  const stack = area.querySelector(":scope > [data-ground]");
  const size = stack ? Number.parseFloat(getComputedStyle(stack)[side === "Width" ? "width" : "height"]) : area[`scroll${side}`];
  return size > area[`client${side}`] + 1;
};

/** The person chose no zoom yet: the file still has the one it opened with. */
export const followsStart = (place: ReadingPlace, zoom: number) => place.start !== undefined && Math.abs(place.start - zoom) < 1e-6;
