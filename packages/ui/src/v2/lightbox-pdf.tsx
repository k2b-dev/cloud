import { isComposingKey } from "@k2b/stdlib/browser";
import {
  batch,
  createEffect,
  createMemo,
  createRenderEffect,
  createSignal,
  Index,
  type JSX,
  on,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";
import { PDF_POINT, PDF_TOO_LARGE, type PdfDocumentHandle, type PdfPageSize, pageImageWidth } from "../content/pdf-limits";
import { usePdfMessages } from "../content/pdf-messages";
import { Button } from "./button";
import { useLightboxMessages } from "./lightbox-frame-messages";
import { useKeyTips } from "./lightbox-keys";
import { type Drawn, type Opened, openPages, release, sheetOf } from "./lightbox-pdf-document";
import { PdfPages, SMALL_WIDTH } from "./lightbox-pdf-pages";
import { heightOf, type PagePlace, type PagesView, partAt, placeAt, viewAt } from "./lightbox-pdf-place";
import { printDocument } from "./lightbox-print";
import {
  clampZoom,
  createGround,
  type FitMode,
  fitAcross,
  followsStart,
  type Grab,
  type LightboxGesture,
  type LightboxPoint,
  type ReadingPlace,
} from "./lightbox-zoom";

/** Why a PDF is not drawn: too large for the page, protected with a password, or broken. */
export type PdfFailure = "too-large" | "protected" | "failed";
export type PdfControls = {
  /** The small pages, for the panel of the Lightbox; `onChosen` runs once a person has chosen one. */
  Pages: (props: { onChosen?: () => void }) => JSX.Element;
  /** The bar of the search while a person searches; it stays the same one when the viewer changes its look. */
  Search: (props: { floating: boolean }) => JSX.Element;
  searching: () => boolean;
  fit: (mode: "width" | "page") => void;
  jump: (page: number) => void;
  find: () => void;
  key: (event: KeyboardEvent) => boolean;
  print: () => void;
  open: () => void;
};

/** What the document says about itself: how many pages, and their size in millimetres where all have the same. */
export type PdfFacts = { pages: number; paper?: { width: number; height: number } };

export type LightboxPdfProps = {
  onPdf: (tools: PdfControls | undefined) => void;
  onScale: (value: number) => void;
  angle: number;
  place: ReadingPlace;
  initialFit?: "width" | "page";
  /** The page it opens on, from 1; a place this viewer already remembers comes first. */
  initialPage?: number;
  /**
   * The PDF; the Lightbox mounts the pages again for another file. Another `data` is a newer state of this one: it opens
   * behind the shown pages, which change in one step once everything in view is drawn. The shown `data` again stops that.
   */
  data: Blob;
  /** The file's name, for the scroll area and the page images. */
  title: string;
  /** `false`: the file has no print (`LightboxItem.print`). */
  print?: false;
  /** The Lightbox's zoom, relative to 96 CSS pixels per inch. */
  scale: number;
  gesture: LightboxGesture;
  onGrab: (grab: Grab) => void;
  /** The first page is drawn, or a newer state took the place of the shown one. */
  onReady: (document: PdfFacts) => void;
  /** The page in the middle of the view changed (zero-based). */
  onPage: (index: number) => void;
  /** The document could not be opened, or a page could not be drawn. */
  onError: (reason: PdfFailure) => void;
};

/** The names under which the browser marks the search's matches (`::highlight()` in v2.css). */
const MATCHES = "k2-lightbox-match";
const CURRENT_MATCH = "k2-lightbox-current-match";
/** Pages within this distance of the view draw; farther ones keep only their box. */
const NEAR_MARGIN = "150% 0px";
/** At most this many drawn pages stay in memory; the ones out of view are released first. */
const KEPT_IMAGES = 24;
/** The longest a page waits for an idle moment before its text layer is built anyway. */
const IDLE_TEXT_MS = 200;
/** The width a page is drawn at; one drawn at `width` is too small (blurred) or far too large (memory) for it. */
const target = (page: PdfPageSize, scale: number) => pageImageWidth(page.width * scale, window.devicePixelRatio, page.height / page.width);
const fits = (drawn: Drawn | undefined, wanted: number) =>
  drawn !== undefined && wanted <= drawn.width * 1.15 && wanted >= drawn.width * 0.5;

/** Points in an inch, and millimetres in one. */
const [POINTS, MILLIMETRES] = [72, 25.4];
const factsOf = (pages: readonly PdfPageSize[]): PdfFacts => {
  const first = pages[0];
  // a page can be off by the rounding of its writer
  const same = first && pages.every((page) => Math.abs(page.width - first.width) < 1.5 && Math.abs(page.height - first.height) < 1.5);
  const length = (points: number) => Math.round((points / POINTS) * MILLIMETRES);
  return { pages: pages.length, paper: same ? { width: length(first.width), height: length(first.height) } : undefined };
};

export default function LightboxPdf(props: LightboxPdfProps): JSX.Element {
  const report = (cause: unknown) => {
    const name = cause instanceof Error ? cause.name : "";
    props.onError(name === PDF_TOO_LARGE ? "too-large" : name === "PasswordException" ? "protected" : "failed");
  };
  const messages = usePdfMessages();
  const [doc, setDoc] = createSignal<Opened | null>(null);
  const pages = () => doc()?.handle.pages ?? [];
  const [images, setImages] = createSignal<ReadonlyMap<number, Drawn>>(new Map());
  const [near, setNear] = createSignal<ReadonlySet<number>>(new Set());
  const t = useLightboxMessages();
  const { tip, shift } = useKeyTips();
  const [searching, setSearching] = createSignal(false);
  const [query, setQuery] = createSignal("");
  /** The words the shown matches belong to; while a new search runs, the count waits instead of saying "none". */
  const [searched, setSearched] = createSignal("");
  const [matches, setMatches] = createSignal<Range[]>([]);
  const [hit, setHit] = createSignal(0);
  const [notice, setNotice] = createSignal("");
  let field: HTMLInputElement | undefined;
  /** The small pages, while the panel shows them. */
  let list: HTMLElement | undefined;
  /** The document of the last print. The browser may still read it, so it stays until the next print or the end. */
  let printed: Opened | undefined;
  let printing = false;
  const printNow = () => {
    const shown = doc();
    if (!shown?.print || printing) return;
    printing = true;
    if (printed !== shown) printed?.stop.abort();
    printed = shown;
    setNotice(t().printing);
    void shown
      .print()
      .then(
        () => setNotice(""),
        () => setNotice(t().printError),
      )
      .finally(() => {
        printing = false;
        // a newer state took its place meanwhile, and its print pages are drawn
        if (doc() !== shown) void shown.handle.close();
      });
  };
  /** Ends a document that a newer state replaced; a print that began with it still ends with it. */
  const retire = (opened: Opened) => {
    if (opened !== printed) opened.stop.abort();
    else if (!printing) void opened.handle.close();
  };
  const [current, setCurrent] = createSignal(0);
  createEffect(on(current, (index) => props.onPage(index)));
  const [ready, setReady] = createSignal(false);
  let area: HTMLDivElement | undefined;
  let stack: HTMLDivElement | undefined;
  let ground: ReturnType<typeof createGround> | undefined;
  /** The room around the pages; the stylesheet owns it. */
  const inset = () => ground?.inset() ?? 0;
  let nearPages: IntersectionObserver | undefined;
  let drawRun: AbortController | undefined;
  let drawTimer: ReturnType<typeof setTimeout> | undefined;
  let gone = false;
  /** The small pages in view and close to it; none while the panel shows something else. */
  const smallShown = new Set<number>();

  const rotated = () => props.angle % 180 !== 0;
  const scale = () => props.scale * PDF_POINT;
  /** The scale the pages are laid out and drawn for; while two fingers hold them, they only grow and shrink. */
  const settled = createMemo<number>((before) => (before && props.gesture.running() ? before : scale()));
  /** The page somebody went to and where the view stood then: a short page can lie above the middle of the view. */
  let went: { page: number; top: number } | undefined;
  const jump = (n: number) => {
    if (!area || !Number.isInteger(n) || n < 0 || n >= pages().length) return;
    const row = area.querySelector<HTMLElement>(`[data-pdf-page="${n}"]`);
    if (!row) return;
    ground?.reset();
    area.scrollTop += row.getBoundingClientRect().top - area.getBoundingClientRect().top - inset();
    went = { page: n, top: area.scrollTop };
    setCurrent(n);
  };
  /** The scale at which these pages fit the view; `n` is the page that counts where they differ. */
  const fitted = (mode: FitMode, list: readonly PdfPageSize[], n: number) => {
    const page = list[Math.min(n, list.length - 1)];
    const scroller = area;
    if (!page || !scroller?.clientWidth || !scroller.clientHeight) return;
    const start = mode === "start";
    const across = (entry: PdfPageSize) => (rotated() ? entry.height : entry.width);
    // a document opens with its widest page in view, never larger than it is; a caller's own fit may enlarge it
    const widest = start && !props.initialFit ? Math.max(...list.map(across)) : across(page);
    const height = (scroller.offsetHeight - 2 * inset()) / (rotated() ? page.width : page.height);
    const whole = mode === "page" || (start && props.initialFit === "page");
    return fitAcross(
      scroller,
      (room) => {
        const width = (room - 2 * inset()) / widest;
        const value = (whole ? Math.min(width, height) : width) / PDF_POINT;
        return clampZoom(start && !props.initialFit ? Math.min(1, value) : value);
      },
      (zoom) => heightOf(sizes(list, zoom), view(scroller)),
    );
  };
  const fit = (mode: FitMode) => {
    ground?.reset();
    const value = fitted(mode, pages(), current());
    if (value === undefined) return;
    props.place.start = mode === "start" ? value : undefined;
    props.onScale(value);
    if (mode === "page") jump(current());
  };
  const find = () => {
    if (searching()) return closeSearch();
    openSearch();
  };
  const openSearch = () => {
    setSearching(true);
    field?.focus();
    field?.select();
  };
  const closeSearch = () => {
    setSearching(false);
    setQuery("");
    area?.focus({ preventScroll: true });
  };
  const move = (by: number) => {
    if (!matches().length) return;
    const n = (hit() + by + matches().length) % matches().length;
    setHit(n);
    const range = matches()[n];
    if (!range || !area) return;
    ground?.reset();
    const rect = range.getBoundingClientRect(),
      box = area.getBoundingClientRect();
    area.scrollBy(rect.left - box.left - area.clientWidth / 2, rect.top - box.top - area.clientHeight / 2);
    // Where the browser cannot mark text by name, the match is selected.
    if (typeof Highlight === "undefined") {
      const selection = getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
  };
  createEffect(() => {
    if (typeof Highlight === "undefined") return;
    const shown = matches()[hit()];
    const [others, current] = [new Highlight(), new Highlight()];
    // one by one: a long document has more matches than a call takes arguments
    for (const range of matches()) (range === shown ? current : others).add(range);
    CSS.highlights.set(MATCHES, others);
    CSS.highlights.set(CURRENT_MATCH, current);
  });
  onCleanup(() => {
    if (typeof Highlight === "undefined") return;
    CSS.highlights.delete(MATCHES);
    CSS.highlights.delete(CURRENT_MATCH);
  });
  let timer: ReturnType<typeof setTimeout>;
  /** The places of the words in the text layers that stand on the pages. */
  const occurrences = () => {
    const needle = query().trim().toLowerCase();
    const found: Range[] = [];
    for (const layer of area?.querySelectorAll(".k2-lightbox-pdf-text") ?? []) {
      const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
      let text = "";
      const chunks: { node: Node; offset: number }[] = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        chunks.push({ node, offset: text.length });
        text += node.textContent ?? "";
      }
      const lower = text.toLowerCase();
      let k = 0;
      for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, at + needle.length)) {
        while (chunks[k + 1] && chunks[k + 1]!.offset <= at) k++;
        const start = chunks[k]!;
        const end = at + needle.length;
        while (chunks[k + 1] && chunks[k + 1]!.offset < end) k++;
        const last = chunks[k]!;
        if (end - last.offset > (last.node.textContent?.length ?? 0)) continue;
        const range = new Range();
        range.setStart(start.node, at - start.offset);
        range.setEnd(last.node, end - last.offset);
        found.push(range);
      }
    }
    return found;
  };
  const search = () => {
    clearTimeout(timer);
    if (!query().trim()) {
      setMatches([]);
      return;
    }
    timer = setTimeout(() => {
      if (!area) return;
      const found = occurrences();
      const first = matches().length === 0;
      setMatches(found);
      setSearched(query());
      if (first && found.length) {
        setHit(0);
        move(0);
      }
    }, 120);
  };
  createEffect(on(query, search));
  const key = (e: KeyboardEvent) => {
    if (e.altKey) return false;
    const command = e.ctrlKey || e.metaKey;
    if (command && e.key.toLowerCase() === "p" && props.print !== false) printNow();
    else if (command && e.key.toLowerCase() === "f") openSearch();
    else if (e.key === "Escape" && searching()) closeSearch();
    else if (command || e.target instanceof HTMLInputElement) return false;
    else if (e.key === "Home") jump(0);
    else if (e.key === "End") jump(pages().length - 1);
    else if (e.key === "PageUp" || e.key === "PageDown") jump(current() + (e.key === "PageUp" ? -1 : 1));
    else if (e.key === "ArrowUp" || e.key === "ArrowDown") area?.scrollBy(0, e.key === "ArrowUp" ? -48 : 48);
    else return false;
    e.preventDefault();
    return true;
  };
  // Pages with a text layer: near pages at once, the others one after another while the browser is idle.
  const [texted, setTexted] = createSignal<ReadonlySet<number>>(new Set());
  createEffect(on(near, (pagesNear) => setTexted((previous) => new Set([...previous, ...pagesNear])), { defer: true }));
  let idleText: (() => void) | undefined;
  const textNext = () => {
    if (idleText || !ready() || gone) return;
    const next = pages().findIndex((_, index) => !texted().has(index));
    if (next === -1) return;
    const add = () => {
      idleText = undefined;
      if (gone) return;
      if (texted().has(next)) return textNext();
      setTexted((previous) => new Set(previous).add(next));
    };
    if (typeof requestIdleCallback === "function") {
      const handle = requestIdleCallback(add, { timeout: IDLE_TEXT_MS });
      idleText = () => cancelIdleCallback(handle);
    } else {
      // Without idle callbacks (Safari), yielding one task lets input and drawing go first.
      const handle = setTimeout(add, 0);
      idleText = () => clearTimeout(handle);
    }
  };
  createEffect(on([ready, doc], () => textNext()));

  onCleanup(() => {
    gone = true;
    clearTimeout(timer);
    props.onPdf(undefined);
    idleText?.();
    clearTimeout(drawTimer);
    drawRun?.abort();
    nearPages?.disconnect();
    doc()?.stop.abort();
    printed?.stop.abort();
  });

  /**
   * Draws each near page whose image does not fit its shown size. A new zoom or scroll aborts and continues. A page that
   * fails keeps its old image; the first page without one reports the error.
   */
  const redraw = async () => {
    drawRun?.abort();
    const run = new AbortController();
    drawRun = run;
    const shown = doc();
    if (!shown) return;
    for (const index of [...near()].sort((a, b) => a - b)) {
      const page = pages()[index];
      if (!page) continue;
      const wanted = target(page, scale());
      const existing = images().get(index);
      // two fingers hold on to the page they touched, so it is drawn again once they let go
      if (fits(existing, wanted) || (existing && props.gesture.running())) continue;
      let image: Drawn | null;
      try {
        image = await sheetOf(shown.handle.draw, index, wanted, run.signal, shown.stop.signal);
      } catch (error) {
        if (run.signal.aborted || gone) return;
        if (existing) continue;
        // a newer state is on its way and will replace this page too
        if (props.data !== shown.data) return;
        return report(error);
      }
      if (!image || gone) return;
      if (existing && props.gesture.running()) {
        release(image.picture);
        continue;
      }
      if (existing) release(existing.picture);
      setImages((previous) => {
        const next = new Map(previous);
        next.set(index, image);
        // Memory stays bounded: drawn pages out of view go first, oldest first, past the limit.
        for (const [key, { picture }] of next) {
          if (next.size <= KEPT_IMAGES) break;
          if (near().has(key)) continue;
          release(picture);
          next.delete(key);
        }
        return next;
      });
      if (!ready()) {
        setReady(true);
        shown.start();
        props.onReady(factsOf(pages()));
      }
    }
  };
  const scheduleRedraw = (delay: number) => {
    clearTimeout(drawTimer);
    drawTimer = setTimeout(() => void redraw(), delay);
  };
  createEffect(
    on(
      () => [settled(), props.gesture.running()] as const,
      ([, running], before) => {
        if (running) return;
        if (before?.[1]) locate();
        scheduleRedraw(before?.[1] ? 0 : 200);
      },
      { defer: true },
    ),
  );
  createEffect(on(near, () => scheduleRedraw(0), { defer: true }));

  /*
   * The Lightbox's zoom keeps the reading place: what shows at the left edge of the view stays there, so a page's text,
   * which starts on the left, stays in view; the middle of the view stays at the same height.
   */
  let place: { x: number; y: number } | undefined;
  const remember = () => {
    if (!area || !ground) return;
    const { left, top, width, height } = ground.plain();
    if (width && height) place = { x: left / width, y: (top + area.clientHeight / 2) / height };
  };
  createEffect(
    on(
      () => [props.scale, props.angle],
      () => {
        if (!area || props.gesture.running()) return;
        ground?.reset();
        const at = place ?? { x: 0, y: area.clientHeight / 2 / Math.max(1, area.scrollHeight) };
        area.scrollLeft = at.x * area.scrollWidth;
        area.scrollTop = at.y * area.scrollHeight - area.clientHeight / 2;
      },
      { defer: true },
    ),
  );

  /** The pages as they stand in the view at a scale of the Lightbox. */
  const sizes = (list: readonly PdfPageSize[], zoom: number) =>
    list.map(({ width, height }) => {
      const [across, down] = rotated() ? [height, width] : [width, height];
      return { width: Math.floor(across * zoom * PDF_POINT), height: Math.floor(down * zoom * PDF_POINT) };
    });
  const view = (scroller: HTMLDivElement): PagesView => ({
    width: scroller.clientWidth,
    height: scroller.clientHeight,
    inset: inset(),
    gap: stack ? Number.parseFloat(getComputedStyle(stack).rowGap) || 0 : 0,
  });
  /** Keeps the page and the point of it at the upper edge of the free room, for a newer state and for coming back to the file. */
  const mark = () => {
    if (!area?.clientHeight || !ground || !doc()) return;
    const { left, top } = ground.plain();
    props.place.at = placeAt(sizes(pages(), props.scale), view(area), { left: left + inset(), top: top + inset() });
  };
  /** Takes the pages at one of their parts. The answer puts it at a place on the screen, also where no scrolling reaches. */
  const hold = (part: PagePlace) => {
    const put = ground?.measure();
    const gap = area ? view(area).gap : 0;
    return ({ x, y }: LightboxPoint) => {
      const { left, top, ...size } = partAt(sizes(pages(), props.scale), gap, part);
      put?.(size, { x: x - left, y: y - top });
      went = undefined;
      remember();
      mark();
    };
  };
  const grab: Grab = (at) => {
    if (!area || !ground) return () => {};
    const edge = area.getBoundingClientRect();
    const { left, top } = ground.plain();
    return hold(placeAt(sizes(pages(), props.scale), view(area), { left: left + at.x - edge.left, top: top + at.y - edge.top }));
  };
  const show = (scroller: HTMLDivElement, to: { left: number; top: number }) => {
    ground?.reset();
    // a scroll that is under way goes on where nothing has moved
    if (Math.abs(scroller.scrollTop - to.top) >= 1) scroller.scrollTop = to.top;
    if (Math.abs(scroller.scrollLeft - to.left) >= 1) scroller.scrollLeft = to.left;
    remember();
  };
  /** The page in the middle of the view is the current one, or the one somebody went to until the view moves on. */
  const locate = () => {
    if (!area?.clientHeight) return;
    mark();
    if (went && went.page < pages().length && Math.abs(area.scrollTop - went.top) < 1) return void setCurrent(went.page);
    went = undefined;
    const middle = area.getBoundingClientRect().top + area.clientHeight / 2;
    for (const page of area.querySelectorAll<HTMLElement>("[data-pdf-page]"))
      if (page.getBoundingClientRect().bottom >= middle) return void setCurrent(Number(page.dataset.pdfPage));
  };

  /** The first document: its pages show as soon as the first one is drawn, where the person left the file. */
  const begin = (scroller: HTMLDivElement, opened: Opened) => {
    setDoc(opened);
    preparePrint(scroller, opened);
    const tab = () => {
      const shown = doc();
      if (!shown) return;
      shown.tab = true;
      window.open(shown.address, "_blank", "noopener");
    };
    props.onPdf({ Pages, Search, searching, fit, jump, find, key, print: printNow, open: tab });
    if (props.place.zoom === undefined || followsStart(props.place, props.place.zoom)) fit("start");
    if (props.place.at) show(scroller, viewAt(sizes(pages(), props.scale), view(scroller), props.place.at));
    else if (props.initialPage) jump(props.initialPage - 1);
    remember();
    mark();
  };
  const preparePrint = (scroller: HTMLDivElement, opened: Opened) => {
    const { handle, later, stop, address } = opened;
    // while a print is being prepared, the paper is its document's
    // A file without print has no paper either; a print that began before still ends with its own.
    const turn = () => (printing ? printed === opened : doc() === opened && props.print !== false);
    opened.print = printDocument({ ...handle, draw: later }, scroller, stop.signal, address, t().printHint, turn);
  };

  /**
   * Makes everything of a newer state that will be in view: pages, their text and the small pages, and with an open search
   * the text of every page. The person goes on reading meanwhile, so each step looks again at what will be in view.
   */
  const prepare = async (scroller: HTMLDivElement, { handle, texts, small, stop: { signal } }: Opened) => {
    const drawn = new Map<number, Drawn>();
    const count = handle.pages.length;
    while (!signal.aborted) {
      // two fingers hold the shown pages
      if (props.gesture.running()) {
        await props.gesture.still();
        continue;
      }
      mark();
      // a scale the person never chose is fitted again, as at the opening
      const zoom = (followsStart(props.place, props.scale) && fitted("start", handle.pages, current())) || props.scale;
      const at = props.place.at ?? { page: 0, x: 0, y: 0 };
      // without the bars of the shown pages: the newer ones can lose them, and then more of them is in view
      const whole = { ...view(scroller), width: scroller.offsetWidth, height: scroller.offsetHeight };
      const landing = viewAt(sizes(handle.pages, zoom), whole, at);
      const wanted = (index: number) => target(handle.pages[index]!, zoom * PDF_POINT);
      const page = landing.shown.find((index) => !fits(drawn.get(index), wanted(index)));
      if (page !== undefined) {
        const image = await sheetOf(handle.draw, page, wanted(page), signal);
        if (image) drawn.set(page, image);
        continue;
      }
      const searched = query().trim() !== "";
      const text = searched
        ? Array.from({ length: count }, (_, index) => index).find((index) => !texts.has(index))
        : landing.shown.find((index) => !texts.has(index));
      if (text !== undefined) {
        const layer = textLayer();
        // as on the shown pages, a page whose text cannot be read stands without it
        await fillText(handle, text, layer, signal).catch(() => {});
        texts.set(text, layer);
        continue;
      }
      // the small pages scroll up by themselves when the last ones are gone
      const beyond = [...smallShown].some((index) => index >= count);
      const thumb = [...smallShown, ...(beyond ? handle.pages.keys() : [])].find(
        (index) => index < count && !small.has(index) && (smallShown.has(index) || index >= count - smallShown.size),
      );
      if (thumb !== undefined) {
        const image = await sheetOf(handle.draw, thumb, SMALL_WIDTH, signal);
        if (image) small.set(thumb, image.picture);
        continue;
      }
      return { drawn, zoom, at };
    }
  };
  /** Everything of the newer state takes the place of the shown one, before the browser paints again. */
  const replace = (scroller: HTMLDivElement, opened: Opened, before: Opened, made: NonNullable<Awaited<ReturnType<typeof prepare>>>) => {
    const count = opened.handle.pages.length;
    const held = scroller.parentElement?.contains(document.activeElement) || list?.contains(document.activeElement);
    drawRun?.abort();
    idleText?.();
    idleText = undefined;
    // the document before can stay a while for its print, its pages do not
    for (const { picture } of images().values()) release(picture);
    batch(() => {
      setDoc(opened);
      setImages(made.drawn);
      setNear((previous) => new Set([...previous].filter((index) => index < count)));
      setTexted(new Set(opened.texts.keys()));
      setCurrent((n) => Math.min(n, count - 1));
      if (made.zoom !== props.scale) {
        props.place.start = made.zoom;
        props.onScale(made.zoom);
      }
      props.onReady(factsOf(opened.handle.pages));
    });
    // the newer pages stand with their own scroll bars now
    const edge = scroller.getBoundingClientRect();
    if (ground?.moved() && made.at.page < count) hold(made.at)({ x: edge.left + inset(), y: edge.top + inset() });
    else show(scroller, viewAt(sizes(pages(), props.scale), view(scroller), made.at));
    locate();
    if (query().trim() && searched() === query()) {
      clearTimeout(timer);
      const found = occurrences();
      batch(() => {
        setMatches(found);
        setHit((n) => Math.max(0, Math.min(n, found.length - 1)));
      });
    } else search();
    // the button of a small page can be gone with its page
    if (held && document.activeElement === document.body) scroller.focus({ preventScroll: true });
    preparePrint(scroller, opened);
    opened.start();
    retire(before);
    scheduleRedraw(0);
  };
  createEffect(
    on(
      () => props.data,
      (data) => {
        if (!area || untrack(doc)?.data === data) return;
        const scroller = area;
        const stop = new AbortController();
        let shown = false;
        onCleanup(() => {
          if (!shown) stop.abort();
        });
        const load = async () => {
          const opened = await openPages(data, stop);
          if (!opened) return;
          // A document without pages has nothing to draw; the Lightbox shows its failure instead of waiting forever.
          if (opened.handle.pages.length === 0) throw new Error("The PDF has no pages");
          const before = doc();
          if (!before) {
            shown = true;
            return begin(scroller, opened);
          }
          const made = await prepare(scroller, opened);
          if (!made || stop.signal.aborted) return;
          shown = true;
          replace(scroller, opened, before, made);
        };
        load().catch((error: unknown) => {
          if (stop.signal.aborted) return;
          stop.abort();
          report(error);
        });
      },
    ),
  );

  onMount(() => {
    if (!area) return;
    const scroller = area;
    if (stack) ground = createGround(scroller, stack);
    props.onGrab(grab);
    // Expanded, restored, turned, or beside the panel: the pages keep the fit they opened with until the person chooses
    // a scale, and the page and the point of it at the upper edge stay there.
    const measure = () => {
      const { at } = props.place;
      if (!doc() || !scroller.clientHeight) return;
      if (followsStart(props.place, props.scale)) fit("start");
      if (at) show(scroller, viewAt(sizes(pages(), props.scale), view(scroller), at));
      if (went) went.top = scroller.scrollTop;
    };
    const resize = new ResizeObserver(measure);
    // with their border, a scroll bar that comes or goes changes nothing
    resize.observe(scroller, { box: "border-box" });
    // Pages near the view draw and get their text first. Without an IntersectionObserver every page counts as near.
    if (typeof IntersectionObserver === "undefined") createEffect(() => setNear(new Set(pages().map((_, index) => index))));
    else
      nearPages = new IntersectionObserver(
        (entries) =>
          setNear((previous) => {
            const next = new Set(previous);
            for (const entry of entries) {
              const index = Number(entry.target.getAttribute("data-pdf-page"));
              if (entry.isIntersecting) next.add(index);
              else next.delete(index);
            }
            return next;
          }),
        { root: scroller, rootMargin: NEAR_MARGIN },
      );
    let frame = 0;
    const track = () => {
      remember();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(locate);
    };
    // A selection does not jump across gaps while the layer knows a drag is selecting (its end marker then fills it).
    const selectEnd = () => {
      for (const layer of scroller.querySelectorAll(".k2-lightbox-pdf-text[data-selecting]")) layer.removeAttribute("data-selecting");
    };
    scroller.addEventListener("scroll", track, { passive: true });
    window.addEventListener("pointerup", selectEnd);
    onCleanup(() => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      scroller.removeEventListener("scroll", track);
      window.removeEventListener("pointerup", selectEnd);
    });
  });

  const Pages: PdfControls["Pages"] = (own) => (
    <Show when={doc()}>
      {(opened) => (
        <PdfPages
          document={opened()}
          current={current()}
          angle={props.angle}
          shown={smallShown}
          onList={(element) => {
            list = element;
          }}
          onJump={jump}
          onChosen={own.onChosen}
        />
      )}
    </Show>
  );

  const Search: PdfControls["Search"] = (own) => (
    <Show when={searching()}>
      <div class="k2-lightbox-search" classList={{ "k2-overlay-surface": own.floating }}>
        <input
          type="search"
          aria-label={t().search}
          placeholder={t().search}
          ref={field}
          onInput={(e) => {
            setHit(0);
            setMatches([]);
            setQuery(e.currentTarget.value);
          }}
          onKeyDown={(e) => {
            if (isComposingKey(e)) return;
            if (e.key === "Enter") move(e.shiftKey ? -1 : 1);
          }}
        />
        <span role="status">
          {matches().length ? `${hit() + 1} / ${matches().length}` : query().trim() && searched() === query() ? t().noHits : ""}
        </span>
        <Button variant="ghost" icon="chevron-up" label={t().back} tip={tip(t().back, shift("Enter"))} onClick={() => move(-1)} />
        <Button variant="ghost" icon="chevron-down" label={t().forward} tip={tip(t().forward, "Enter")} onClick={() => move(1)} />
        <Button variant="ghost" icon="x" label={t().searchClose} tip={tip(t().searchClose, "Esc")} onClick={closeSearch} />
      </div>
    </Show>
  );

  return (
    <div class="k2-lightbox-document">
      <Show when={notice()}>
        <span class="k2-lightbox-status" role="status">
          {notice()}
        </span>
      </Show>
      <div
        ref={area}
        class="k2-lightbox-pdf"
        data-drawn={ready() ? "" : undefined}
        inert={!ready()}
        tabIndex={0}
        role="document"
        aria-label={props.title}
      >
        <div ref={stack} class="k2-lightbox-pdf-stack">
          <Index each={pages()}>
            {(page, index) => {
              const picture = () => images().get(index)?.picture;
              createRenderEffect(() => {
                const shown = picture();
                if (shown) shown.alt = `${props.title}: ${messages().pdfPage({ number: index + 1, total: pages().length })}`;
              });
              const size = () => sizes([page()], props.scale)[0]!;
              /** The scale its text is laid out for: a page far from the view takes a new one as it comes near. */
              const laid = createMemo<number>((before) => (before && !near().has(index) ? before : settled()));
              return (
                <div
                  ref={(element) => {
                    nearPages?.observe(element);
                    onCleanup(() => nearPages?.unobserve(element));
                  }}
                  class="k2-lightbox-pdf-page k2-lightbox-sheet"
                  data-pdf-page={index}
                  style={{
                    width: `${size().width}px`,
                    height: `${size().height}px`,
                    "aspect-ratio": `${page().width} / ${page().height}`,
                    "--total-scale-factor": String(laid()),
                  }}
                >
                  <div
                    class="k2-lightbox-pdf-turn"
                    style={{
                      width: `${page().width * laid()}px`,
                      height: `${page().height * laid()}px`,
                      transform: `translate(-50%, -50%) rotate(${props.angle}deg) scale(${scale() / laid()})`,
                    }}
                  >
                    {picture()}
                    <Show when={texted().has(index) && doc()} keyed>
                      {(shown) => (
                        <TextLayer
                          document={shown}
                          index={index}
                          onSettled={() => {
                            textNext();
                            if (query()) search();
                          }}
                        />
                      )}
                    </Show>
                  </div>
                </div>
              );
            }}
          </Index>
        </div>
      </div>
    </div>
  );
}

/** The layer of one page's text; pdf.js fills it once, and zoom changes only `--total-scale-factor` on the page. */
const textLayer = () => {
  const layer = document.createElement("div");
  layer.className = "k2-lightbox-pdf-text";
  layer.addEventListener("pointerdown", () => layer.setAttribute("data-selecting", ""));
  return layer;
};
const fillText = async (handle: PdfDocumentHandle, index: number, layer: HTMLDivElement, signal: AbortSignal) => {
  await handle.textLayer(index, layer, signal);
  if (signal.aborted) return;
  const end = document.createElement("div");
  end.className = "k2-lightbox-pdf-text-end";
  layer.append(end);
};
function TextLayer(props: { document: Opened; index: number; onSettled: () => void }): JSX.Element {
  const { handle, texts } = props.document;
  const made = texts.get(props.index);
  if (made) return made;
  const layer = textLayer();
  onMount(() => {
    const abort = new AbortController();
    onCleanup(() => abort.abort());
    const settled = () => {
      if (!abort.signal.aborted) props.onSettled();
    };
    void fillText(handle, props.index, layer, abort.signal).then(settled, settled);
  });
  return layer;
}
