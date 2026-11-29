import { showFileDialog } from "@k2b/stdlib/browser";
import { useLocale } from "@k2b/ui";
import { Band, Button, Canvas, Empty, Icon, Notice, Pane, Prose, Text, useToast } from "@k2b/ui/v2";
import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { type DocumentMarkdownMessages, documentMarkdownMessages } from "@/api/document-markdown-messages";
import ToolsScreen from "../ToolsScreen";
import { useLiveStatus } from "../tools-status";

export type DocumentMarkdownResult = {
  filename: string;
  format: string;
  markdown: string;
  inputBytes: number;
  outputBytes: number;
  truncated: boolean;
};

type DocumentMarkdownViewProps = {
  initialResult?: DocumentMarkdownResult | null;
  initialError?: string | null;
  initialBusy?: boolean;
  initialFilename?: string;
};

export const ACCEPTED_DOCUMENTS = ".pdf,.doc,.docx,.odt,.rtf,.ppt,.pptx,.odp,.xlsx,.ods,.csv,.epub";

/** A dropped file is converted only with one of the accepted endings, as the file dialog's choice is. */
export const acceptsDocument = (file: { name: string }) =>
  ACCEPTED_DOCUMENTS.split(",").some((ending) => file.name.toLowerCase().endsWith(ending));
const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;
const MAX_FILENAME_CHARACTERS = 255;

export const validateDocumentMarkdownFile = (file: Pick<File, "name" | "size">, t: DocumentMarkdownMessages): string | null => {
  if (file.name.length > MAX_FILENAME_CHARACTERS) return t.filenameTooLong;
  if (file.size > MAX_DOCUMENT_BYTES) return t.documentTooLarge;
  return null;
};

/** The sign of a converted document in its kind's colour: Word blue, PDF red, slides orange, sheets green. */
const markOf = (format: string) => {
  const kind = format.toLowerCase();
  if (["doc", "docx", "odt", "rtf"].includes(kind)) return { icon: "file-type-docx", color: "#2563eb" };
  if (kind === "pdf") return { icon: "file-type-pdf", color: "#dc2626" };
  if (["ppt", "pptx", "odp"].includes(kind)) return { icon: "file-type-ppt", color: "#c2410c" };
  if (["xlsx", "ods", "csv"].includes(kind)) return { icon: "file-type-xls", color: "#15803d" };
  return { icon: "file-text", color: "#52525b" };
};

/** The name a person knows a document's kind by, such as "Word" for .docx. */
const formatName = (format: string) => {
  const kind = format.toLowerCase();
  if (["doc", "docx"].includes(kind)) return "Word";
  if (["ppt", "pptx"].includes(kind)) return "PowerPoint";
  if (kind === "xlsx") return "Excel";
  if (["odt", "ods", "odp"].includes(kind)) return "OpenDocument";
  return kind.toUpperCase();
};

export const markdownDownloadName = (filename: string): string => {
  const clean = filename.split(/[\\/]/u).at(-1)?.trim() || "document";
  const stem = clean.replace(/\.[^.]+$/u, "").trim() || "document";
  return `${stem}.md`;
};

const errorMessage = async (response: Pick<Response, "json" | "status">, t: DocumentMarkdownMessages): Promise<string> => {
  if (response.status === 401) return t.signInToConvert;
  if (response.status === 429) return t.tooManyConversions;
  const body: unknown = await response.json().catch(() => null);
  if (body && typeof body === "object" && "message" in body && typeof body.message === "string") return body.message;
  return t.conversionFailed;
};

const isResult = (value: unknown): value is DocumentMarkdownResult =>
  Boolean(
    value &&
      typeof value === "object" &&
      "filename" in value &&
      typeof value.filename === "string" &&
      "markdown" in value &&
      typeof value.markdown === "string" &&
      "format" in value &&
      typeof value.format === "string" &&
      "inputBytes" in value &&
      typeof value.inputBytes === "number" &&
      "outputBytes" in value &&
      typeof value.outputBytes === "number" &&
      "truncated" in value &&
      typeof value.truncated === "boolean",
  );

const formatBytes = (value: number): string => {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
};

const downloadMarkdown = (result: DocumentMarkdownResult): void => {
  const url = URL.createObjectURL(new Blob([result.markdown], { type: "text/markdown;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = markdownDownloadName(result.filename);
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
};

/**
 * Document to Markdown on v2: one column. The status row says what happens (waiting for a document, converting it,
 * done, or why it failed); "Dokument wählen" is the one deed, and a document dropped anywhere on the page converts
 * as well. The result is a section with the file's name and sizes, its two deeds, and the plain Markdown to read.
 */
export function DocumentMarkdownView(props: DocumentMarkdownViewProps = {}) {
  const locale = useLocale();
  const t = () => documentMarkdownMessages.resolve([locale()]).t;
  const toast = useToast();
  const [selectedFilename, setSelectedFilename] = createSignal(props.initialResult?.filename ?? props.initialFilename ?? "");
  const [result, setResult] = createSignal<DocumentMarkdownResult | null>(props.initialResult ?? null);
  const [error, setError] = createSignal(props.initialError ?? "");
  const [busy, setBusy] = createSignal(props.initialBusy ?? false);
  // a drop that is not converted says so: one while another runs, or the others of several at once
  const [refusal, setRefusal] = createSignal<{ title: string; text: string } | null>(null);
  let activeRequest: AbortController | null = null;
  let requestRevision = 0;

  const cancel = () => {
    requestRevision += 1;
    activeRequest?.abort();
    activeRequest = null;
    setBusy(false);
  };
  onCleanup(() => {
    requestRevision += 1;
    activeRequest?.abort();
    activeRequest = null;
  });

  const convert = async (files: File[]) => {
    const file = files[0];
    if (!file) return;

    cancel();
    setRefusal(
      files.length > 1 ? { title: t().onlyFirstTitle({ filename: file.name }), text: t().onlyFirst({ count: files.length - 1 }) } : null,
    );
    setSelectedFilename(file.name);
    setResult(null);
    const validationError = validateDocumentMarkdownFile(file, t());
    if (validationError) {
      setError(validationError);
      return;
    }
    const revision = ++requestRevision;
    const controller = new AbortController();
    activeRequest = controller;
    setError("");
    setBusy(true);

    try {
      const response = await apiClient.documents.markdown.$post({ form: { file } }, { init: { signal: controller.signal } });
      if (!response.ok) throw new Error(await errorMessage(response, t()));
      const value: unknown = await response.json();
      if (!isResult(value)) throw new Error(t().unexpectedResult);
      if (revision === requestRevision) setResult(value);
    } catch (cause) {
      if (controller.signal.aborted || revision !== requestRevision) return;
      setError(cause instanceof Error ? cause.message : t().conversionFailed);
    } finally {
      if (revision === requestRevision) {
        activeRequest = null;
        setBusy(false);
      }
    }
  };
  const choose = () =>
    void showFileDialog({ accept: ACCEPTED_DOCUMENTS }).then(
      (file) => convert([file]),
      () => undefined,
    );
  // k2b-ui gap: v2 has no file drop target; the page takes a dropped document itself and the status row says so.
  const [dragging, setDragging] = createSignal(false);
  onMount(() => {
    let depth = 0;
    const carriesFiles = (event: DragEvent) => Boolean(event.dataTransfer?.types.includes("Files"));
    const enter = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      depth += 1;
      setDragging(true);
    };
    const leave = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const over = (event: DragEvent) => {
      if (carriesFiles(event)) event.preventDefault();
    };
    const dropped = (event: DragEvent) => {
      const files = [...(event.dataTransfer?.files ?? [])];
      if (files.length === 0) return;
      event.preventDefault();
      depth = 0;
      setDragging(false);
      const documents = files.filter(acceptsDocument);
      if (busy()) setRefusal({ title: t().busyDropTitle({ filename: files[0]!.name }), text: t().busyDrop });
      else if (documents.length === 0) setRefusal({ title: t().busyDropTitle({ filename: files[0]!.name }), text: t().unsupportedDrop });
      else void convert(documents);
    };
    document.addEventListener("dragenter", enter);
    document.addEventListener("dragleave", leave);
    document.addEventListener("dragover", over);
    document.addEventListener("drop", dropped);
    onCleanup(() => {
      document.removeEventListener("dragenter", enter);
      document.removeEventListener("dragleave", leave);
      document.removeEventListener("dragover", over);
      document.removeEventListener("drop", dropped);
    });
  });
  const copy = (markdown: string) =>
    void navigator.clipboard.writeText(markdown).then(
      () => toast(t().copied, { status: "ok" }),
      () => toast(t().copyFailed, { status: "bad" }),
    );
  /** What the live region says: converting, converted, or that it failed (the notice says why). */
  const announcement = () =>
    busy()
      ? t().convertingFile({ filename: selectedFilename() })
      : error()
        ? t().conversionFailedTitle
        : result()
          ? t().converted({ filename: result()!.filename })
          : undefined;
  // what happens, said through the page's one live region
  useLiveStatus(announcement);

  /** What the place of the result says while there is none: converting, a drop on its way, or how to start. */
  const waiting = () =>
    busy() ? t().convertingFile({ filename: selectedFilename() }) : dragging() ? t().dropToConvert : t().previewDescription;

  return (
    <ToolsScreen
      tool="document-markdown"
      // the converted file names itself in the head below; the path names it only while it converts
      item={!result() && busy() ? selectedFilename() : undefined}
      primary={{ label: t().chooseDocument, icon: "file-upload", onClick: choose, disabled: busy() }}
      end={
        <>
          <Show when={busy()}>
            <Button variant="ghost" icon="x" onClick={cancel}>
              {t().cancel}
            </Button>
          </Show>
          <Button variant="primary" floats icon="file-upload" busy={busy()} onClick={choose}>
            {t().chooseDocument}
          </Button>
        </>
      }
    >
      <Pane label={t().previewTitle} scrollKey="tools-document-markdown">
        <Show when={refusal()}>
          {(refused) => (
            <Notice tone="warn" title={refused().title} actions={[{ label: t().hide, onClick: () => setRefusal(null) }]}>
              {refused().text}
            </Notice>
          )}
        </Show>
        <Show when={error()}>
          {(message) => (
            <Notice tone="bad" title={t().conversionFailedTitle}>
              {message()}
            </Notice>
          )}
        </Show>
        <Show
          when={result()}
          fallback={
            <Show when={!error()}>
              <Empty icon="markdown" text={waiting()} />
            </Show>
          }
        >
          {(resolved) => (
            <>
              <Show when={resolved().truncated}>
                <Notice tone="warn" title={t().truncatedTitle}>
                  {t().truncatedBody}
                </Notice>
              </Show>
              {/* MOCKUP PORT (cloud-dev/u2-tools-mockup v1, screen document-markdown; styles/document-markdown.port.css):
                  the file's tinted head over the Markdown as written and how it reads, nearly 1:1. @k2b/ui gives the
                  frame, the buttons, the icons and the reading text (Prose); the drawing is the mockup's. */}
              <Canvas label={t().previewTitle} height="fill">
                <div class="dm">
                  <header class="dm-head">
                    <span class="dm-mark" style={{ "--c": markOf(resolved().format).color }}>
                      <Icon name={markOf(resolved().format).icon} />
                    </span>
                    <div class="dm-title">
                      <h1>{resolved().filename}</h1>
                      <p class="dm-meta">
                        {t().resultFacts({
                          format: formatName(resolved().format),
                          input: formatBytes(resolved().inputBytes),
                          output: formatBytes(resolved().outputBytes),
                        })}
                      </p>
                    </div>
                    <div class="dm-deeds">
                      <span class="dm-copy">
                        <Button icon="copy" onClick={() => copy(resolved().markdown)}>
                          {t().copyMarkdown}
                        </Button>
                      </span>
                      <Button icon="download" onClick={() => downloadMarkdown(resolved())}>
                        {t().downloadMd}
                      </Button>
                    </div>
                  </header>
                  <div class="dm-split">
                    <section class="dm-col" aria-label={t().sourceTitle}>
                      <div class="dm-colhead">
                        <b>{t().sourceTitle}</b>
                        <span>{t().lines({ count: resolved().markdown.split("\n").length })}</span>
                      </div>
                      {/* the Markdown as written scrolls by keyboard too: a named region; its headings stand out, a quote is quiet */}
                      <div
                        class="dm-scroll"
                        role="region"
                        tabIndex={0}
                        aria-label={t().extractedFromAria({ filename: resolved().filename })}
                      >
                        <pre class="dm-src">
                          <For each={resolved().markdown.split("\n")}>
                            {(line) => (
                              <>
                                <Show
                                  when={/^#{1,6}\s/.test(line)}
                                  fallback={
                                    <Show when={line.startsWith(">")} fallback={line}>
                                      <span class="dm-q">{line}</span>
                                    </Show>
                                  }
                                >
                                  <span class="dm-h">{line}</span>
                                </Show>
                                {"\n"}
                              </>
                            )}
                          </For>
                        </pre>
                      </div>
                    </section>
                    <section class="dm-col" aria-label={t().renderedTitle}>
                      <div class="dm-colhead">
                        <b>{t().renderedTitle}</b>
                      </div>
                      <div class="dm-scroll">
                        <div class="dm-read">
                          <Prose markdown={resolved().markdown} />
                        </div>
                      </div>
                    </section>
                  </div>
                </div>
              </Canvas>
            </>
          )}
        </Show>
        {/* what the tool takes and keeps, said once before the first document */}
        <Show when={!result()}>
          <Band>
            <Text type="meta" muted>
              {t().aboutDocuments}
            </Text>
          </Band>
        </Show>
      </Pane>
    </ToolsScreen>
  );
}

export default function DocumentMarkdown() {
  return <DocumentMarkdownView />;
}
