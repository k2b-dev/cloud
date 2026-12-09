import { createEffect, createMemo, createSignal, For, type JSX, on, onCleanup, onMount, Show } from "solid-js";
import { openPdfDocument } from "../content/pdf-document";
import { commonPageWidth, PDF_POINT, type PdfDocumentHandle, type PdfPageImage, pageImageWidth } from "../content/pdf-limits";
import { usePdfMessages } from "../content/pdf-messages";

/*
 * The pages of a PDF in the v2 Lightbox, loaded by its frame when a PDF or a document's preview PDF opens (#6153). The
 * same drawing as the pages of `PdfViewer` in @k2b/ui with the Lightbox's zoom: every page as wide as the stage, times
 * the Lightbox's `scale`, at most at 100 % of its own size before that; pages near the view are drawn, the others keep
 * their box; every page gets its invisible text, near pages first, so selecting and the browser's find reach the whole
 * document. The rules stand in v2.css under `.k2-lightbox-pdf`.
 */

export type LightboxPdfProps = {
  /** The PDF; the Lightbox mounts the pages again for another file. */
  data: Blob;
  /** The file's name, for the scroll area and the page images. */
  title: string;
  /** The Lightbox's zoom, a factor of the fitted width. */
  scale: number;
  /** The first page is drawn; `pages` counts the document's pages. */
  onReady: (document: { pages: number }) => void;
  /** The page in the middle of the view changed (zero-based). */
  onPage: (index: number) => void;
  /** The document could not be opened, or its first page could not be drawn. */
  onError: (error: unknown) => void;
};

/** The stack's padding beside the pages, both sides together (`.k2-lightbox-pdf-stack`). */
const INSET = 24;
/** Pages within this distance of the view draw; farther ones keep only their box. */
const NEAR_MARGIN = "150% 0px";
/** At most this many drawn pages stay in memory; the ones out of view are released first. */
const KEPT_IMAGES = 24;
/** The longest a page waits for an idle moment before its text layer is built anyway. */
const IDLE_TEXT_MS = 200;

export default function LightboxPdf(props: LightboxPdfProps): JSX.Element {
  const messages = usePdfMessages();
  const [doc, setDoc] = createSignal<PdfDocumentHandle | null>(null);
  const pages = () => doc()?.pages ?? [];
  const [images, setImages] = createSignal<ReadonlyMap<number, PdfPageImage>>(new Map());
  const [near, setNear] = createSignal<ReadonlySet<number>>(new Set());
  const [inner, setInner] = createSignal(0);
  const [current, setCurrent] = createSignal(0);
  createEffect(on(current, (index) => props.onPage(index)));
  const [ready, setReady] = createSignal(false);
  let area: HTMLDivElement | undefined;
  let nearPages: IntersectionObserver | undefined;
  let drawRun: AbortController | undefined;
  let drawTimer: ReturnType<typeof setTimeout> | undefined;
  let gone = false;

  // Every page is as wide as the width most pages share fits the stage, so a landscape page among portrait ones never
  // scrolls sideways; never past 100 % before the Lightbox's zoom.
  const fitted = createMemo(() => {
    const common = commonPageWidth(pages());
    return Math.max(1, Math.floor(Math.min(Math.max(120, inner()), common * PDF_POINT)));
  });
  const pageWidth = () => Math.max(1, Math.floor(fitted() * props.scale));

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
      const target = pageImageWidth(pageWidth(), window.devicePixelRatio, page.height / page.width);
      const existing = images().get(index);
      if (existing && target <= existing.width * 1.15 && target >= existing.width * 0.5) continue;
      const image = await handle.draw(index, target, run.signal).catch(() => "failed" as const);
      if (run.signal.aborted || gone) {
        if (image && image !== "failed") URL.revokeObjectURL(image.url);
        return;
      }
      if (image === "failed" || !image) {
        if (existing || ready()) continue;
        props.onError(new Error(`Page ${index + 1} could not be drawn`));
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
        props.onReady({ pages: pages().length });
      }
    }
  };
  const scheduleRedraw = (delay: number) => {
    clearTimeout(drawTimer);
    drawTimer = setTimeout(() => void redraw(), delay);
  };
  createEffect(on(pageWidth, () => scheduleRedraw(200), { defer: true }));
  createEffect(on(near, () => scheduleRedraw(0), { defer: true }));

  /*
   * The Lightbox's zoom keeps the reading place: what shows at the left edge of the view stays there, so a page's text,
   * which starts on the left, stays in view; the middle of the view stays at the same height.
   */
  let place: { x: number; y: number } | undefined;
  const remember = () => {
    if (!area?.scrollWidth || !area.scrollHeight) return;
    place = { x: area.scrollLeft / area.scrollWidth, y: (area.scrollTop + area.clientHeight / 2) / area.scrollHeight };
  };
  createEffect(
    on(
      () => props.scale,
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
          return props.onError(new Error("The PDF has no pages"));
        }
        setDoc(handle);
      },
      (error: unknown) => {
        if (!opening.signal.aborted) props.onError(error);
      },
    );
    const measure = () => setInner(scroller.clientWidth - INSET);
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(scroller);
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
    // out of keyboard reach until the first page is drawn, so focus never lands on pages still being prepared
    <div
      ref={area}
      class="k2-lightbox-pdf"
      data-drawn={ready() ? "" : undefined}
      data-fit={props.scale <= 1 ? "" : undefined}
      inert={!ready()}
      tabIndex={0}
      role="document"
      aria-label={props.title}
    >
      <div class="k2-lightbox-pdf-stack">
        <For each={pages()}>
          {(page, index) => {
            const image = () => images().get(index());
            return (
              <div
                ref={(element) => {
                  nearPages?.observe(element);
                  onCleanup(() => nearPages?.unobserve(element));
                }}
                class="k2-lightbox-pdf-page"
                data-pdf-page={index()}
                style={{
                  width: `${pageWidth()}px`,
                  "aspect-ratio": `${page.width} / ${page.height}`,
                  "--total-scale-factor": String(pageWidth() / page.width),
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
                  {(handle) => <TextLayer document={handle} index={index()} onSettled={textNext} />}
                </Show>
              </div>
            );
          }}
        </For>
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
