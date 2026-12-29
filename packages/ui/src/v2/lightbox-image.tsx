import {
  type Accessor,
  batch,
  createComputed,
  createEffect,
  createRenderEffect,
  createSignal,
  type JSX,
  on,
  onCleanup,
  onMount,
} from "solid-js";
import {
  barWidth,
  clampZoom,
  createGround,
  type FitMode,
  fitAcross,
  followsStart,
  type Grab,
  type LightboxGesture,
  type ReadingPlace,
} from "./lightbox-zoom";

const middleOf = (area: HTMLElement) => {
  const { left, top } = area.getBoundingClientRect();
  return { x: left + area.clientWidth / 2, y: top + area.clientHeight / 2 };
};

/**
 * A picture on its sheet. Its zoom counts from the picture's own size: it opens fitted into the view, never larger than
 * it is, and follows the view until the person chooses a zoom. Larger than the view it scrolls: by finger, wheel, or by
 * dragging it with the mouse.
 */
export const LightboxImage = (props: {
  src: string;
  /** What `src` belongs to; another one is a newer state of the picture, also at the same address. */
  state: unknown;
  name: string;
  zoom: Accessor<number>;
  angle: number;
  place: ReadingPlace;
  gesture: LightboxGesture;
  onGrab: (grab: Grab) => void;
  /** A press on the picture while it fits into the view. */
  onOpen?: () => void;
  onScale: (value: number) => void;
  onFit: (fit: (mode: FitMode) => void) => void;
  /** The picture is drawn; `pixels` is its own size, which an SVG does not have. */
  onReady: (picture: { pixels?: { width: number; height: number } }) => void;
  onError: () => void;
}): JSX.Element => {
  const [natural, setNatural] = createSignal<{ width: number; height: number }>();
  const [view, setView] = createSignal({ width: 0, height: 0 });
  const [dragging, setDragging] = createSignal(false);
  let area!: HTMLDivElement;
  let stack!: HTMLDivElement;
  let sheet!: HTMLDivElement;
  let ground: ReturnType<typeof createGround> | undefined;
  /** The picture on the sheet. A newer one takes its place once it is loaded, together with its size. */
  const [image, setImage] = createSignal<HTMLImageElement>();
  let drawnState: unknown;

  const sideways = () => props.angle % 180 !== 0;
  const drawn = () => {
    const own = natural();
    return { width: (own?.width ?? 0) * props.zoom(), height: (own?.height ?? 0) * props.zoom() };
  };
  const box = () => (sideways() ? { width: drawn().height, height: drawn().width } : drawn());
  /** Larger than the view, by more than a fitted size can be off through its rounding. */
  const larger = () => box().width > view().width + 1 || box().height > view().height + 1;

  const fit = (mode: FitMode) => {
    const own = natural();
    if (!own || !ground || !area.clientWidth || !area.clientHeight) return;
    ground.reset();
    const inset = 2 * ground.inset();
    const [width, height] = sideways() ? [own.height, own.width] : [own.width, own.height];
    const across = () =>
      fitAcross(
        area,
        (room) => clampZoom((room - inset) / width),
        (zoom) => height * zoom + inset,
      );
    // a whole picture needs no scroll bars, so the room of those a larger one showed belongs to it
    const whole = Math.min((area.offsetWidth - inset) / width, (area.offsetHeight - inset) / height);
    const value = clampZoom(mode === "width" ? across() : mode === "page" ? whole : Math.min(1, whole));
    props.place.start = mode === "start" ? value : undefined;
    props.onScale(value);
    // WebKit keeps the ground as wide as before its new scroll bar until the area is laid out again
    barWidth(area);
  };

  /** The point of the sheet in the middle of the view, which stays there while the picture grows without a gesture. */
  let held = { across: 0.5, down: 0.5 };
  createComputed(
    on(
      props.zoom,
      () => {
        if (props.gesture.running()) return;
        const middle = middleOf(area);
        const now = sheet.getBoundingClientRect();
        if (now.width && now.height) held = { across: (middle.x - now.left) / now.width, down: (middle.y - now.top) / now.height };
      },
      { defer: true },
    ),
  );
  createEffect(
    on(
      props.zoom,
      () => {
        if (props.gesture.running()) return;
        ground?.reset();
        const middle = middleOf(area);
        const now = sheet.getBoundingClientRect();
        area.scrollBy(now.left + now.width * held.across - middle.x, now.top + now.height * held.down - middle.y);
      },
      { defer: true },
    ),
  );
  createEffect(
    on(
      () => props.angle,
      () => {
        if (followsStart(props.place, props.zoom())) fit("start");
        ground?.reset();
        area.scrollTo((area.scrollWidth - area.clientWidth) / 2, (area.scrollHeight - area.clientHeight) / 2);
      },
      { defer: true },
    ),
  );

  createEffect(
    on(
      () => [props.state, props.src] as const,
      ([state, src]) => {
        // a newer state that still loaded gave way to the shown one
        if (natural() && state === drawnState) return;
        const next = document.createElement("img");
        let left = false;
        onCleanup(() => {
          left = true;
        });
        next.className = "k2-lightbox-image";
        next.draggable = false;
        next.decoding = "sync";
        next.onload = async () => {
          // two fingers hold the shown one
          if (natural()) await props.gesture.still();
          if (left) return;
          const newer = natural() !== undefined;
          drawnState = state;
          batch(() => {
            setImage(next);
            // an SVG without a size of its own takes the browser's default one
            setNatural({ width: next.naturalWidth || 300, height: next.naturalHeight || 150 });
          });
          const { left: x = 0, top: y = 0 } = props.place;
          const zoom = newer ? props.zoom() : props.place.zoom;
          if (zoom === undefined || followsStart(props.place, zoom)) fit("start");
          else if (!newer) area.scrollTo(x, y);
          const { naturalWidth: width, naturalHeight: height } = next;
          props.onReady({ pixels: width && height ? { width, height } : undefined });
        };
        next.onerror = () => {
          if (!left) props.onError();
        };
        next.src = src;
        if (!natural()) setImage(next);
      },
    ),
  );
  createRenderEffect(() => {
    const shown = image();
    if (!shown) return;
    shown.alt = props.name;
    shown.style.width = `${drawn().width}px`;
    shown.style.height = `${drawn().height}px`;
    shown.style.transform = `translate(-50%, -50%) rotate(${props.angle}deg)`;
  });

  onMount(() => {
    const base = createGround(area, stack);
    ground = base;
    props.onFit(fit);
    props.onGrab((at) => {
      const now = sheet.getBoundingClientRect();
      const [across, down] = [(at.x - now.left) / now.width, (at.y - now.top) / now.height];
      const put = base.measure();
      return ({ x, y }) => put(box(), { x: x - across * box().width, y: y - down * box().height });
    });
    // a shortcut for the pointer; the app's own control for it serves the keyboard
    sheet.addEventListener("click", () => !larger() && props.onOpen?.());
    let size = "";
    const resize = new ResizeObserver(() => {
      // in a view of another size a small picture stands in the middle again; a scroll bar that comes or goes changes nothing
      const now = `${area.offsetWidth} ${area.offsetHeight}`;
      if (now !== size) base.reset();
      size = now;
      setView({ width: area.clientWidth, height: area.clientHeight });
      if (!props.gesture.running() && followsStart(props.place, props.zoom())) fit("start");
    });
    resize.observe(area);
    onCleanup(() => resize.disconnect());
  });

  let start: { x: number; y: number; left: number; top: number } | null = null;
  const stop = () => {
    start = null;
    setDragging(false);
  };
  return (
    <div
      ref={area}
      class="k2-lightbox-picture"
      onScroll={() => {
        const at = ground?.plain();
        props.place.left = at?.left;
        props.place.top = at?.top;
      }}
    >
      <div ref={stack} class="k2-lightbox-picture-stack">
        <div
          ref={sheet}
          class="k2-lightbox-sheet"
          data-larger={larger() ? "" : undefined}
          data-opens={props.onOpen && !larger() ? "" : undefined}
          data-dragging={dragging() ? "" : undefined}
          style={{ width: `${box().width}px`, height: `${box().height}px`, "--k2-lightbox-height": `${box().height}px` }}
          onPointerDown={(event) => {
            // a finger scrolls by itself, with its momentum
            if (event.pointerType !== "mouse" || event.button !== 0 || !larger()) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            start = { x: event.clientX, y: event.clientY, left: area.scrollLeft, top: area.scrollTop };
            setDragging(true);
          }}
          onPointerMove={(event) => {
            if (start) area.scrollTo(start.left + start.x - event.clientX, start.top + start.y - event.clientY);
          }}
          onPointerUp={stop}
          onPointerCancel={stop}
        >
          {image()}
        </div>
      </div>
    </div>
  );
};
