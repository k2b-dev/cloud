import { mutation } from "@k2b/stdlib/solid";
import { announce, Button, Canvas, Dialog, Disclosure, Field, Input, Notice, Select, Text, useLocale } from "@k2b/ui/v2";
import { createSignal, For, type JSX, onCleanup, onMount, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { notePdfOmissionText } from "@/lib/book-renderer-messages";
import { decodeNotePdfOmissions, NOTE_PDF_OMISSIONS_HEADER, type NotePdfOmissionReport } from "@/lib/pdf-omissions";
import { parseNotebookMapBlocks } from "../../../../lib/map-blocks";
import { notebookMapMessages } from "../../../../lib/map-messages";
import { captureNotebookMaps, decodeNotebookPrintImages, NotebookMapCaptureError } from "../../../lib/notebook-map-snapshots";
import { openV2Dialog } from "../../../lib/open-v2-dialog";
import { notebookWorkspaceMessages } from "../../messages";
import type { PrintedValues } from "../head/note-head";

type NotePdfTemplateId = "document" | "report" | "compact" | "custom";

type NotePdfDialogProps = {
  notebookId: string;
  noteId: string;
  noteTitle: string;
  markdown: string;
  /** What the text does not say about the note's properties, for the browser's own print. */
  printedValues?: () => PrintedValues;
};

/** A report of one left-out map: it only holds the room a real report takes, before one came. */
const RESERVED_REPORT: NotePdfOmissionReport = { items: [{ code: "not_rendered", kind: "map", label: "" }], more: 0 };

const MAX_MARKDOWN_BYTES = 256 * 1024;
const MAX_CUSTOM_CSS_BYTES = 32 * 1024;
const byteLength = (value: string): number => new TextEncoder().encode(value).byteLength;

export const MINIMAL_NOTE_PDF_CSS = `@page { size: A4; margin: 20mm; }

:root { color: #1f2937; font: 11pt/1.5 system-ui, sans-serif; }

body { margin: 0; }
.markdown-document { overflow-wrap: anywhere; }`;

const pdfFilename = (title: string): string => {
  const clean =
    title
      .replace(/[\r\n/:*?"<>|\\]/gu, "-")
      .replace(/\s+/gu, " ")
      .trim() || "note";
  return `${clean.slice(0, 251)}.pdf`;
};

const responseError = async (response: Pick<Response, "json" | "status">, rateLimited: string, fallback: string): Promise<string> => {
  if (response.status === 429) return rateLimited;
  const data: unknown = await response.json().catch(() => null);
  if (data && typeof data === "object" && "message" in data && typeof data.message === "string") return data.message;
  return fallback;
};

const downloadBlob = (blob: Blob, filename: string): void => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
};

/** The nearest ancestor that scrolls: the dialog's content, which lazy maps scroll while they are captured. */
const scrollingParent = (element: HTMLElement): HTMLElement | null => {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === "auto" || overflow === "scroll") return node;
  }
  return null;
};

function NotePdfDialog(props: NotePdfDialogProps & { close: () => void }) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const mt = () => notebookMapMessages.resolve([locale()]).t;
  const hasMaps = () => parseNotebookMapBlocks(props.markdown).blocks.length > 0;
  const [open, setOpen] = createSignal(true);
  const [mapFailure, setMapFailure] = createSignal(false);
  const [mapReason, setMapReason] = createSignal("");
  const [mapWaiting, setMapWaiting] = createSignal(false);
  let mapHost!: HTMLDivElement;
  const templateOptions = () => [
    { value: "document", label: t().pdfDocument, description: t().pdfDocumentDescription },
    { value: "report", label: t().pdfReport, description: t().pdfReportDescription },
    { value: "compact", label: t().pdfCompact, description: t().pdfCompactDescription },
    { value: "custom", label: t().pdfCustom, description: t().pdfCustomDescription },
  ];
  const [templateId, setTemplateId] = createSignal<NotePdfTemplateId>("document");
  const [customCss, setCustomCss] = createSignal("");
  const [error, setError] = createSignal("");
  // What the last downloaded PDF left out. It stays until the next answer replaces it, so nothing blinks while loading.
  const [report, setReport] = createSignal<NotePdfOmissionReport | null>(null);
  const [detailsOpen, setDetailsOpen] = createSignal(false);
  const omissionSummary = () => t().pdfOmissionsTitle({ count: (report()?.items.length ?? 0) + (report()?.more ?? 0) });
  /** The map preparation that runs on its own: on opening and on "Retry". An export or print runs as `exportPdf`. */
  let mapRequest: AbortController | null = null;
  let cachedMaps: Awaited<ReturnType<typeof captureNotebookMaps>> | undefined;
  const [mapsReady, setMapsReady] = createSignal(false);

  const finish = () => {
    setOpen(false);
    props.close();
  };
  const close = () => {
    mapRequest?.abort();
    exportPdf.abort();
    finish();
  };
  onCleanup(() => {
    mapRequest?.abort();
    exportPdf.abort();
    cachedMaps?.release();
  });
  const prepareMaps = async (signal: AbortSignal) => {
    cachedMaps?.release();
    cachedMaps = undefined;
    setMapsReady(false);
    setMapWaiting(true);
    setMapFailure(false);
    announce(mt().printWaiting);
    try {
      if (byteLength(props.markdown) > MAX_MARKDOWN_BYTES) throw new NotebookMapCaptureError(t().pdfTooLarge);
      cachedMaps = await captureNotebookMaps(props.markdown, mapHost, locale(), signal, props.notebookId, props.noteId);
      signal.throwIfAborted();
      setMapsReady(true);
      announce(mt().printReady);
    } catch (cause) {
      cachedMaps?.release();
      cachedMaps = undefined;
      if (!signal.aborted) {
        setMapFailure(true);
        setMapReason(cause instanceof NotebookMapCaptureError ? cause.message : mt().printFailed);
        announce(mt().printFailed);
        const { renderNotebookBook } = await import("../../../../lib/book-renderer");
        signal.throwIfAborted();
        mapHost.innerHTML = renderNotebookBook({
          markdown: props.markdown,
          locale: locale(),
          notebookId: props.notebookId,
          noteId: props.noteId,
          print: true,
          browserImages: true,
          querySource: true,
        }).html;
      }
      throw cause;
    } finally {
      // Lazy maps must enter the scrollport for capture; return to the guidance at the top afterwards.
      const body = scrollingParent(mapHost);
      if (body && !signal.aborted) body.scrollTop = 0;
      setMapWaiting(false);
    }
  };
  const retryMaps = async () => {
    mapRequest?.abort();
    const controller = new AbortController();
    mapRequest = controller;
    setError("");
    try {
      await prepareMaps(controller.signal);
    } catch {
      if (!controller.signal.aborted) setError("");
    } finally {
      if (mapRequest === controller) mapRequest = null;
    }
  };
  onMount(() => {
    if (hasMaps()) void retryMaps();
  });

  const selectTemplate = (value: string) => {
    const next = value as NotePdfTemplateId;
    setTemplateId(next);
    if (next === "custom" && !customCss().trim()) setCustomCss(MINIMAL_NOTE_PDF_CSS);
  };

  // One export or print at a time; it reports its own failure in place, so the bound button shows no toast for it.
  const exportPdf = mutation.create({
    mutation: async (intent: { fallback: boolean; print: boolean }, { abortSignal }) => {
      await run(intent.fallback, intent.print, abortSignal);
    },
  });
  const busy = () => exportPdf.loading();

  const generate = (fallback = false, print = false) => {
    if (!props.markdown.trim()) {
      setError(t().pdfNoContent);
      return;
    }
    if (byteLength(props.markdown) > MAX_MARKDOWN_BYTES) {
      setError(t().pdfTooLarge);
      return;
    }
    if (!print && templateId() === "custom" && !customCss().trim()) {
      setError(t().pdfCssRequired);
      return;
    }
    if (!print && templateId() === "custom" && byteLength(customCss()) > MAX_CUSTOM_CSS_BYTES) {
      setError(t().pdfCssTooLarge);
      return;
    }

    // An export prepares the maps itself when they are not ready; a preparation still running gives way to it.
    mapRequest?.abort();
    setError("");
    void exportPdf.mutate({ fallback, print });
  };

  const run = async (fallback: boolean, print: boolean, signal: AbortSignal) => {
    const selectedTemplate = templateId();
    let captured: Awaited<ReturnType<typeof captureNotebookMaps>> | undefined;
    try {
      if (hasMaps() && !fallback) {
        if (!cachedMaps) await prepareMaps(signal);
        captured = cachedMaps;
      }
      if (print) {
        const properties = await apiClient[":id"].properties.$get({ param: { id: props.notebookId } }, { init: { signal } });
        if (!properties.ok) throw new Error(await responseError(properties, t().pdfRateLimited, t().pdfFailed));
        const { renderNotebookBook } = await import("../../../../lib/book-renderer");
        const article = document.createElement("article");
        article.className = "notebook-map-print-document notebook-book-content";
        article.setAttribute("data-print-region", "");
        article.innerHTML = renderNotebookBook({
          markdown: props.markdown,
          locale: locale(),
          notebookId: props.notebookId,
          noteId: props.noteId,
          print: true,
          browserImages: true,
          mapImages: captured?.images,
          querySource: true,
          properties: await properties.json(),
          ...props.printedValues?.(),
        }).html;
        document.body.append(article);
        document.documentElement.classList.add("notebook-map-printing");
        try {
          await decodeNotebookPrintImages(article, signal);
          signal.throwIfAborted();
          window.print();
        } finally {
          for (const image of article.querySelectorAll("img")) {
            image.removeAttribute("src");
            image.removeAttribute("srcset");
          }
          article.remove();
          document.documentElement.classList.remove("notebook-map-printing");
        }
        return;
      }
      const input = {
        markdown: props.markdown,
        templateId: selectedTemplate === "custom" ? undefined : selectedTemplate,
        customCss: selectedTemplate === "custom" ? customCss() : undefined,
      };
      captured?.form.set("input", JSON.stringify(input));
      const response = captured
        ? await fetch(`/api/notebooks/${encodeURIComponent(props.notebookId)}/notes/${encodeURIComponent(props.noteId)}/pdf/maps`, {
            method: "POST",
            body: captured.form,
            signal,
            credentials: "same-origin",
            headers: { "Accept-Language": locale() },
          })
        : await apiClient[":id"].notes[":noteId"].pdf.$post(
            {
              param: { id: props.notebookId, noteId: props.noteId },
              json: {
                markdown: props.markdown,
                templateId: selectedTemplate === "custom" ? undefined : selectedTemplate,
                customCss: selectedTemplate === "custom" ? customCss() : undefined,
              },
            },
            { init: { signal } },
          );
      if (!response.ok) throw new Error(await responseError(response, t().pdfRateLimited, t().pdfFailed));
      const blob = await response.blob();
      if (blob.type !== "application/pdf") throw new Error(t().pdfUnexpectedType);
      if (signal.aborted) return;
      downloadBlob(blob, pdfFilename(props.noteTitle));
      // A complete PDF closes the dialog as before; otherwise the dialog stays and says what the PDF left out.
      const omissions = decodeNotePdfOmissions(response.headers.get(NOTE_PDF_OMISSIONS_HEADER));
      if (!omissions || omissions.items.length + omissions.more === 0) {
        finish();
        return;
      }
      setReport(omissions);
      announce(omissionSummary());
    } catch (cause) {
      if (!signal.aborted) {
        setReport(null);
        setError(mapFailure() ? "" : cause instanceof Error ? cause.message : t().pdfFailed);
      }
    }
  };

  const templateField = () => (
    <>
      <Field label={t().template} hint={templateOptions().find((option) => option.value === templateId())?.description}>
        <Select options={templateOptions()} value={templateId()} onChange={selectTemplate} />
      </Field>
      <Show when={templateId() === "custom"}>
        {/* k2b-ui gap: no code field; a multiline Input without spelling and capitals stands in for a CSS editor */}
        <Field label={t().customCss} hint={t().customCssDescription}>
          <Input
            multiline
            rows={9}
            value={customCss()}
            onInput={setCustomCss}
            placeholder={MINIMAL_NOTE_PDF_CSS}
            spellcheck={false}
            autocapitalize="off"
            autocomplete="off"
          />
        </Field>
      </Show>
    </>
  );
  // What the last PDF left out: the summary in place of the data notice, its list behind "Details".
  const omissions = (current: NotePdfOmissionReport, shown: boolean) => (
    <div data-pdf-omissions={shown ? "" : undefined}>
      <Notice tone="warn">{omissionSummary()}</Notice>
      <Disclosure title={t().pdfOmissionsDetails} open={shown && detailsOpen()} onOpenChange={setDetailsOpen}>
        <ul data-pdf-omission-list={shown ? "" : undefined}>
          <For each={current.items}>
            {(item) => {
              const text = () => notePdfOmissionText(item, locale());
              return (
                <li>
                  <Text weight="medium">{item.label ? `${text().kind}: ${item.label}` : text().kind}</Text> {text().reason} {text().hint}
                </li>
              );
            }}
          </For>
          <li>
            <Text muted>{current.more > 0 ? t().pdfOmissionsMore({ count: current.more }) : t().pdfOmissionsMarked}</Text>
          </li>
        </ul>
      </Disclosure>
    </div>
  );
  /**
   * What the dialog says about the PDF, in one place that keeps the room of its largest state from the start: the quiet
   * line, the report of what the PDF left out (its list opens under it when asked) or a failure. So the buttons under it
   * stay where they are when an answer comes.
   */
  const feedback = (line: () => JSX.Element) => {
    const state = () => (error() ? "error" : report() ? "report" : "line");
    return (
      <>
        <div data-layer="" data-shown={state() === "line" ? "" : undefined}>
          {line()}
        </div>
        <div data-layer="" data-shown={state() === "report" ? "" : undefined}>
          {omissions(report() ?? RESERVED_REPORT, state() === "report")}
        </div>
        <div data-layer="" data-shown={state() === "error" ? "" : undefined}>
          <Notice tone="bad" title={t().pdfGenerationFailed}>
            {error() || t().pdfFailed}
          </Notice>
        </div>
      </>
    );
  };

  return (
    <Dialog
      title={hasMaps() ? mt().pdfPreview : t().downloadPdf}
      mark={{ icon: "file-type-pdf" }}
      meta={props.noteTitle || t().thisNote}
      wide={hasMaps()}
      open={open()}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      foot={
        <>
          <Button onClick={close}>{report() && !busy() ? t().close : t().cancel}</Button>
          <Show when={hasMaps()}>
            {/* Without map images the print is the one with source lists, as the notice above says. */}
            <Button
              icon="printer"
              disabled={busy() || mapWaiting() || (!mapsReady() && !mapFailure())}
              onClick={() => generate(mapFailure(), true)}
            >
              {mt().print}
            </Button>
          </Show>
          <Button
            variant="primary"
            icon="download"
            disabled={mapWaiting() || (hasMaps() && !mapsReady())}
            mutation={exportPdf}
            failed={false}
            action={() => generate()}
          >
            {hasMaps() ? mt().pdfDownload : t().downloadPdf}
          </Button>
        </>
      }
    >
      <Show
        when={hasMaps()}
        fallback={
          <>
            {templateField()}
            <Canvas label={t().pdfStatus}>
              <div class="notebook-pdf-feedback">
                {feedback(() => (
                  <Text type="meta">{t().pdfDataNotice}</Text>
                ))}
              </div>
            </Canvas>
          </>
        }
      >
        <Show when={mapFailure()}>
          <Notice
            tone="warn"
            title={mt().printFailed}
            actions={[{ label: mt().retry, disabled: busy() || mapWaiting(), onClick: () => void retryMaps() }]}
            primary={{ label: mt().printFallback, disabled: busy() || mapWaiting(), onClick: () => void generate(true) }}
          >
            {mapReason()}
          </Notice>
        </Show>
        <Canvas label={t().pdfStatus}>
          <div class="notebook-pdf-feedback">
            {feedback(() => (
              <Show when={!mapFailure()}>
                <Text type="meta">{mapWaiting() ? mt().printWaiting : mt().printReady}</Text>
              </Show>
            ))}
          </div>
        </Canvas>
        <Canvas label={mt().pdfPreview}>
          {/* The page as it prints: the note's own markup, drawn on a white sheet by the notebook's CSS. */}
          <div class="notebook-map-export" data-map-document="">
            <div ref={mapHost} class="notebook-map-export__preview notebook-book-content" />
          </div>
        </Canvas>
        <Disclosure title={mt().pdfStyle}>
          {templateField()}
          <Text type="meta">
            {mt().printStyleHint} {t().pdfDataNotice}
          </Text>
        </Disclosure>
      </Show>
    </Dialog>
  );
}

/** The PDF of a note: a v2 dialog with its template, or with a print preview of its maps; resolves when it closes. */
export const openNotePdfDialog = (props: NotePdfDialogProps): Promise<void> =>
  openV2Dialog<void>((close) => <NotePdfDialog {...props} close={() => close()} />);
