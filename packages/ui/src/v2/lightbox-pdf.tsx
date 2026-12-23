import { isComposingKey } from "@k2b/stdlib/browser";
import { createEffect, createSignal, For, type JSX, on, onCleanup, onMount, Show } from "solid-js";
import { openPdfDocument } from "../content/pdf-document";
import { PDF_POINT, PDF_TOO_LARGE, type PdfDocumentHandle, type PdfPageImage, pageImageWidth } from "../content/pdf-limits";
import { usePdfMessages } from "../content/pdf-messages";
import { Button } from "./button";
import { useLightboxMessages } from "./lightbox-frame-messages";
import { printDocument } from "./lightbox-print";
import { clampZoom, type FitMode, followsStart, type ReadingPlace } from "./lightbox-zoom";

/** Why a PDF is not drawn: too large for the page, protected with a password, or broken. */
export type PdfFailure = "too-large" | "protected" | "failed";
export type PdfControls = {
  sidebar: () => boolean;
  toggle: () => void;
  fit: (mode: "width" | "page") => void;
  jump: (page: number) => void;
  find: () => void;
  key: (event: KeyboardEvent) => boolean;
  print: () => void;
  open: () => void;
};

export type LightboxPdfProps = {
  onPdf: (tools: PdfControls | undefined) => void;
  onScale: (value: number) => void;
  angle: number;
  place: ReadingPlace;
  initialPages: "closed" | "open" | "auto";
  initialFit?: "width" | "page";
  /** The page it opens on, from 1; a place this viewer already remembers comes first. */
  initialPage?: number;
  /** The PDF; the Lightbox mounts the pages again for another file. */
  data: Blob;
  /** The file's name, for the scroll area and the page images. */
  title: string;
  /** The Lightbox's zoom, relative to 96 CSS pixels per inch. */
  scale: number;
  /** The first page is drawn; `pages` counts the document's pages. */
  onReady: (document: { pages: number }) => void;
  /** The page in the middle of the view changed (zero-based). */
  onPage: (index: number) => void;
  /** The document could not be opened, or a page could not be drawn. */
  onError: (reason: PdfFailure) => void;
};

/** Up to this width of the viewer the page column lies over the pages; `auto` opens it beside them from `ROOMY` on. */
const NARROW = 880;
const ROOMY = 1120;
/** The names under which the browser marks the search's matches (`::highlight()` in v2.css). */
const MATCHES = "k2-lightbox-match";
const CURRENT_MATCH = "k2-lightbox-current-match";
/** The size of a small page in the column (`.k2-lightbox-pages`). */
const THUMB = { width: 112, height: 150 };
/** Pages within this distance of the view draw; farther ones keep only their box. */
const NEAR_MARGIN = "150% 0px";
/** At most this many drawn pages stay in memory; the ones out of view are released first. */
const KEPT_IMAGES = 24;
/** The longest a page waits for an idle moment before its text layer is built anyway. */
const IDLE_TEXT_MS = 200;

export default function LightboxPdf(props: LightboxPdfProps): JSX.Element {
  const report = (cause: unknown) => {
    const name = cause instanceof Error ? cause.name : "";
    props.onError(name === PDF_TOO_LARGE ? "too-large" : name === "PasswordException" ? "protected" : "failed");
  };
  const messages = usePdfMessages();
  const [doc, setDoc] = createSignal<PdfDocumentHandle | null>(null);
  const pages = () => doc()?.pages ?? [];
  const [images, setImages] = createSignal<ReadonlyMap<number, PdfPageImage>>(new Map());
  const [near, setNear] = createSignal<ReadonlySet<number>>(new Set());
  const t = useLightboxMessages();
  const [sidebar, setSidebar] = createSignal(false);
  const [narrow, setNarrow] = createSignal(false);
  const [searching, setSearching] = createSignal(false);
  const [query, setQuery] = createSignal("");
  /** The words the shown matches belong to; while a new search runs, the count waits instead of saying "none". */
  const [searched, setSearched] = createSignal("");
  const [matches, setMatches] = createSignal<Range[]>([]);
  const [hit, setHit] = createSignal(0);
  const [notice, setNotice] = createSignal("");
  let field: HTMLInputElement | undefined;
  let rail: HTMLElement | undefined;
  let print: (() => Promise<void>) | undefined;
  let printing = false;
  const printNow = () => {
    if (!print || printing) return;
    printing = true;
    setNotice(t().printing);
    void print()
      .then(
        () => setNotice(""),
        () => setNotice(t().printError),
      )
      .finally(() => {
        printing = false;
      });
  };
  const [current, setCurrent] = createSignal(0);
  createEffect(on(current, (index) => props.onPage(index)));
  const [ready, setReady] = createSignal(false);
  let area: HTMLDivElement | undefined;
  let stack: HTMLDivElement | undefined;
  /** The room around the pages; the stylesheet owns it. */
  const inset = () => (stack ? Number.parseFloat(getComputedStyle(stack).paddingInlineStart) : 0);
  let nearPages: IntersectionObserver | undefined;
  let drawRun: AbortController | undefined;
  let drawTimer: ReturnType<typeof setTimeout> | undefined;
  let gone = false;

  // A thumbnail can decode the same 600 dpi scan as a full page. Give the first visible page the worker first,
  // then prepare one print page or thumbnail at a time. Scrolling and zooming never wait on this queue.
  let startBackground!: () => void;
  let background: Promise<unknown> = new Promise<void>((resolve) => {
    startBackground = resolve;
  });
  const drawLater: PdfDocumentHandle["draw"] = (index, width, signal, intent) => {
    const image = background.then(() => {
      const handle = doc();
      return gone || signal.aborted || !handle ? null : handle.draw(index, width, signal, intent);
    });
    // The caller handles this page's failure. Other pages can still run.
    background = image.catch(() => null);
    return image;
  };

  const rotated = () => props.angle % 180 !== 0;
  const scale = () => props.scale * PDF_POINT;
  const toggle = () => setSidebar((value) => !value);
  const jump = (n: number) => {
    if (!area || !Number.isInteger(n) || n < 0 || n >= pages().length) return;
    const row = area.querySelector<HTMLElement>(`[data-pdf-page="${n}"]`);
    if (!row) return;
    if (narrow()) setSidebar(false);
    area.scrollTop += row.getBoundingClientRect().top - area.getBoundingClientRect().top - inset();
    setCurrent(n);
  };
  const fit = (mode: FitMode) => {
    const page = pages()[current()];
    if (!page || !area?.clientWidth || !area.clientHeight) return;
    const start = mode === "start";
    const across = (entry: { width: number; height: number }) => (rotated() ? entry.height : entry.width);
    // a document opens with its widest page in view, never larger than it is; a caller's own fit may enlarge it
    const widest = start && !props.initialFit ? Math.max(...pages().map(across)) : across(page);
    const width = (area.clientWidth - 2 * inset()) / widest;
    const height = (area.clientHeight - 2 * inset()) / (rotated() ? page.width : page.height);
    const whole = mode === "page" || (start && props.initialFit === "page");
    const fitted = (whole ? Math.min(width, height) : width) / PDF_POINT;
    const value = clampZoom(start && !props.initialFit ? Math.min(1, fitted) : fitted);
    props.place.start = start ? value : undefined;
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
  const search = () => {
    clearTimeout(timer);
    const needle = query().trim().toLowerCase();
    if (!needle) {
      setMatches([]);
      return;
    }
    timer = setTimeout(() => {
      if (!area) return;
      const found: Range[] = [];
      for (const layer of area.querySelectorAll(".k2-lightbox-pdf-text")) {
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
    if (command && e.key.toLowerCase() === "p") printNow();
    else if (command && e.key.toLowerCase() === "f") openSearch();
    else if (e.key === "Escape" && searching()) closeSearch();
    else if (e.key === "Escape" && sidebar() && narrow()) setSidebar(false);
    else if (command || e.target instanceof HTMLInputElement) return false;
    else if (e.key === "Home") jump(0);
    else if (e.key === "End") jump(pages().length - 1);
    else if (e.key === "PageUp" || e.key === "PageDown") jump(current() + (e.key === "PageUp" ? -1 : 1));
    else if (e.key === "ArrowUp" || e.key === "ArrowDown") area?.scrollBy(0, e.key === "ArrowUp" ? -48 : 48);
    else return false;
    e.preventDefault();
    return true;
  };
  createEffect(() => {
    const n = current();
    if (sidebar() && rail) {
      const thumb = rail.querySelector<HTMLElement>(`[data-page="${n}"]`);
      if (thumb) {
        const edge = rail.getBoundingClientRect(),
          box = thumb.getBoundingClientRect();
        if (box.top < edge.top) rail.scrollTop += box.top - edge.top;
        else if (box.bottom > edge.bottom) rail.scrollTop += box.bottom - edge.bottom;
      }
    }
  });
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
  createEffect(on(ready, () => textNext()));

  const release = (map: ReadonlyMap<number, PdfPageImage>) => {
    for (const image of map.values()) URL.revokeObjectURL(image.url);
  };
  onCleanup(() => {
    gone = true;
    startBackground();
    clearTimeout(timer);
    props.onPdf(undefined);
    idleText?.();
    clearTimeout(drawTimer);
    drawRun?.abort();
    nearPages?.disconnect();
    release(images());
    void doc()?.close();
  });

  /**
   * Draws each near page whose image is too small (blurred) or far too large (memory) for its shown size. A new zoom or
   * scroll aborts and continues. A page that fails keeps its old image; the first page without one reports the error.
   */
  const redraw = async () => {
    drawRun?.abort();
    const run = new AbortController();
    drawRun = run;
    const handle = doc();
    if (!handle) return;
    for (const index of [...near()].sort((a, b) => a - b)) {
      const page = pages()[index];
      if (!page) continue;
      const target = pageImageWidth(page.width * scale(), window.devicePixelRatio, page.height / page.width);
      const existing = images().get(index);
      if (existing && target <= existing.width * 1.15 && target >= existing.width * 0.5) continue;
      let image: PdfPageImage | null;
      try {
        image = await handle.draw(index, target, run.signal);
      } catch (error) {
        if (run.signal.aborted || gone) return;
        if (existing) continue;
        return report(error);
      }
      if (!image) return;
      if (run.signal.aborted || gone) {
        URL.revokeObjectURL(image.url);
        return;
      }
      setImages((previous) => {
        const next = new Map(previous);
        next.set(index, image);
        // Memory stays bounded: drawn pages out of view go first, oldest first, past the limit.
        for (const key of next.keys()) {
          if (next.size <= KEPT_IMAGES) break;
          if (near().has(key)) continue;
          const released = next.get(key);
          if (released) URL.revokeObjectURL(released.url);
          next.delete(key);
        }
        return next;
      });
      if (existing) URL.revokeObjectURL(existing.url);
      if (!ready()) {
        setReady(true);
        startBackground();
        props.onReady({ pages: pages().length });
      }
    }
  };
  const scheduleRedraw = (delay: number) => {
    clearTimeout(drawTimer);
    drawTimer = setTimeout(() => void redraw(), delay);
  };
  createEffect(on(scale, () => scheduleRedraw(200), { defer: true }));
  createEffect(on(near, () => scheduleRedraw(0), { defer: true }));

  /*
   * The Lightbox's zoom keeps the reading place: what shows at the left edge of the view stays there, so a page's text,
   * which starts on the left, stays in view; the middle of the view stays at the same height.
   */
  let place: { x: number; y: number } | undefined;
  const remember = () => {
    if (!area?.scrollWidth || !area.scrollHeight) return;
    props.place.top = area.scrollTop;
    props.place.left = area.scrollLeft;
    place = { x: area.scrollLeft / area.scrollWidth, y: (area.scrollTop + area.clientHeight / 2) / area.scrollHeight };
  };
  createEffect(
    on(
      () => [props.scale, props.angle],
      () => {
        if (!area) return;
        const at = place ?? { x: 0, y: area.clientHeight / 2 / Math.max(1, area.scrollHeight) };
        area.scrollLeft = at.x * area.scrollWidth;
        area.scrollTop = at.y * area.scrollHeight - area.clientHeight / 2;
      },
      { defer: true },
    ),
  );

  onMount(() => {
    if (!area) return;
    const scroller = area;
    const opening = new AbortController();
    onCleanup(() => opening.abort());
    void openPdfDocument(props.data, opening.signal).then(
      (handle) => {
        if (!handle || opening.signal.aborted) return void handle?.close();
        // A document without pages has nothing to draw; the Lightbox shows its failure instead of waiting forever.
        if (handle.pages.length === 0) {
          void handle.close();
          return props.onError("failed");
        }
        const roomy = (scroller.parentElement?.clientWidth ?? 0) > ROOMY;
        setSidebar(props.place.sidebar ?? (props.initialPages === "open" || (props.initialPages === "auto" && roomy)));
        setDoc(handle);
        const original = URL.createObjectURL(new Blob([props.data], { type: "application/pdf" }));
        opening.signal.addEventListener("abort", () => URL.revokeObjectURL(original), { once: true });
        print = printDocument({ ...handle, draw: drawLater }, scroller, opening.signal, original, t().printHint);
        props.onPdf({ sidebar, toggle, fit, jump, find, key, print: printNow, open: () => window.open(original, "_blank", "noopener") });
        if (props.place.zoom === undefined || followsStart(props.place, props.place.zoom)) fit("start");
        scroller.scrollTop = props.place.top ?? 0;
        scroller.scrollLeft = props.place.left ?? 0;
        if (props.place.top === undefined && props.initialPage) jump(props.initialPage - 1);
        remember();
      },
      (error: unknown) => {
        if (!opening.signal.aborted) report(error);
      },
    );
    const measure = () => {
      const width = scroller.parentElement?.clientWidth ?? 0;
      setNarrow(width > 0 && width <= NARROW);
      // expanded, restored or turned: the pages keep the fit they opened with until the person chooses a scale
      if (doc() && followsStart(props.place, props.scale)) fit("start");
    };
    onCleanup(() => {
      props.place.sidebar = sidebar();
    });
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(scroller.parentElement ?? scroller);
    // the page column takes its width from the pages; with their border, a scroll bar that comes or goes changes nothing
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
    // The page in the middle of the view is the current one.
    let frame = 0;
    const track = () => {
      remember();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const middle = scroller.getBoundingClientRect().top + scroller.clientHeight / 2;
        for (const page of scroller.querySelectorAll<HTMLElement>("[data-pdf-page]"))
          if (page.getBoundingClientRect().bottom >= middle) return void setCurrent(Number(page.dataset.pdfPage));
      });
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

  return (
    <div class="k2-lightbox-document">
      <Show when={sidebar() && doc()}>
        <aside class="k2-lightbox-pages" ref={rail} aria-label={t().pages}>
          <For each={pages()}>
            {(page, index) => (
              <button
                type="button"
                aria-label={t().page({ number: index() + 1, total: pages().length })}
                data-page={index()}
                aria-current={current() === index() ? "page" : undefined}
                onClick={() => jump(index())}
              >
                <Thumbnail draw={drawLater} index={index()} ratio={page.width / page.height} angle={props.angle} />
                {index() + 1}
              </button>
            )}
          </For>
        </aside>
      </Show>
      <Show when={searching()}>
        <div class="k2-lightbox-search">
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
          <Button variant="ghost" icon="chevron-up" label={t().back} onClick={() => move(-1)} />
          <Button variant="ghost" icon="chevron-down" label={t().forward} onClick={() => move(1)} />
          <Button variant="ghost" icon="x" label={t().searchClose} onClick={closeSearch} />
        </div>
      </Show>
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
        onMouseDown={(event) => {
          // over the pages the column goes with the first press beside it, which then closes nothing else
          if (!narrow() || !sidebar()) return;
          event.stopPropagation();
          setSidebar(false);
        }}
      >
        <div ref={stack} class="k2-lightbox-pdf-stack">
          <For each={pages()}>
            {(page, index) => {
              const image = () => images().get(index());
              return (
                <div
                  ref={(element) => {
                    nearPages?.observe(element);
                    onCleanup(() => nearPages?.unobserve(element));
                  }}
                  class="k2-lightbox-pdf-page k2-lightbox-sheet"
                  data-pdf-page={index()}
                  style={{
                    width: `${Math.floor((rotated() ? page.height : page.width) * scale())}px`,
                    height: `${Math.floor((rotated() ? page.width : page.height) * scale())}px`,
                    "aspect-ratio": `${page.width} / ${page.height}`,
                    "--total-scale-factor": String(scale()),
                  }}
                >
                  <div
                    class="k2-lightbox-pdf-turn"
                    style={{
                      width: `${page.width * scale()}px`,
                      height: `${page.height * scale()}px`,
                      transform: `translate(-50%, -50%) rotate(${props.angle}deg)`,
                    }}
                  >
                    <Show when={image()}>
                      {(drawn) => (
                        <img
                          src={drawn().url}
                          width={drawn().width}
                          height={drawn().height}
                          draggable={false}
                          alt={`${props.title}: ${messages().pdfPage({ number: index() + 1, total: pages().length })}`}
                        />
                      )}
                    </Show>
                    <Show when={texted().has(index()) && doc()} keyed>
                      {(handle) => (
                        <TextLayer
                          document={handle}
                          index={index()}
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
          </For>
        </div>
      </div>
    </div>
  );
}

/** One page's text layer; pdf.js builds it once, and zoom changes only `--total-scale-factor` on the page. */
function TextLayer(props: { document: PdfDocumentHandle; index: number; onSettled: () => void }): JSX.Element {
  let layer: HTMLDivElement | undefined;
  onMount(() => {
    if (!layer) return;
    const container = layer;
    const abort = new AbortController();
    onCleanup(() => abort.abort());
    void props.document.textLayer(props.index, container, abort.signal).then(
      () => {
        if (abort.signal.aborted) return;
        const end = document.createElement("div");
        end.className = "k2-lightbox-pdf-text-end";
        container.append(end);
        props.onSettled();
      },
      () => {
        if (!abort.signal.aborted) props.onSettled();
      },
    );
  });
  return <div ref={layer} class="k2-lightbox-pdf-text" onPointerDown={() => layer?.setAttribute("data-selecting", "")} />;
}

function Thumbnail(props: { draw: PdfDocumentHandle["draw"]; index: number; ratio: number; angle: number }) {
  const [src, setSrc] = createSignal("");
  let image!: HTMLSpanElement;
  onMount(() => {
    let run: AbortController | undefined;
    const clear = () => {
      run?.abort();
      if (src()) URL.revokeObjectURL(src());
      setSrc("");
    };
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return clear();
        const controller = new AbortController();
        run = controller;
        void props.draw(props.index, 2 * THUMB.width, controller.signal).then(
          (result) => {
            if (!result) return;
            if (controller.signal.aborted) URL.revokeObjectURL(result.url);
            else setSrc(result.url);
          },
          () => {
            /* The page number still opens the full page. */
          },
        );
      },
      { rootMargin: "180px" },
    );
    observer.observe(image);
    onCleanup(() => {
      observer.disconnect();
      clear();
    });
  });
  return (
    <span ref={image} style={{ "aspect-ratio": String(props.ratio), width: `${Math.min(THUMB.width, THUMB.height * props.ratio)}px` }}>
      <Show when={src()}>
        {(url) => (
          <img
            alt=""
            src={url()}
            style={{ transform: `rotate(${props.angle}deg) scale(${props.angle % 180 ? Math.min(props.ratio, 1 / props.ratio) : 1})` }}
          />
        )}
      </Show>
    </span>
  );
}
