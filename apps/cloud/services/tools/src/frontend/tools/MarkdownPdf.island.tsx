import { createSmallViewer } from "@k2b/cloud/browser/files";
import { mutation } from "@k2b/stdlib/solid";
import { AutocompleteEditor, MarkdownEditor, useLocale } from "@k2b/ui";
import {
  Band,
  Bar,
  Button,
  Canvas,
  Empty,
  Field,
  Illustration,
  Inline,
  Input,
  type LightboxItem,
  Loading,
  Menu,
  Notice,
  Pane,
  Section,
  Text,
} from "@k2b/ui/v2";
import { createMemo, createSignal, onCleanup, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { type MarkdownPdfMessages, markdownPdfMessages } from "@/api/markdown-pdf-messages";
import ToolsScreen from "../ToolsScreen";

const TEMPLATE_IDS = ["document", "report", "compact", "custom"] as const;
export type MarkdownPdfTemplateId = (typeof TEMPLATE_IDS)[number];

type MarkdownPdfViewProps = {
  initialMarkdown?: string;
  initialTemplateId?: MarkdownPdfTemplateId;
  initialCustomCss?: string;
  initialFilename?: string;
  initialError?: string;
  initialPreviewUrl?: string;
};

const templateOptions = (t: MarkdownPdfMessages) => [
  { id: "document", label: t.templateDocument, description: t.templateDocumentDescription },
  { id: "report", label: t.templateReport, description: t.templateReportDescription },
  { id: "compact", label: t.templateCompact },
  { id: "custom", label: t.templateCustom, description: t.templateCustomDescription },
];

export const MINIMAL_CUSTOM_CSS = `@page { size: A4; margin: 20mm; }

:root { color: #1f2937; font: 11pt/1.5 system-ui, sans-serif; }

body { margin: 0; }
.markdown-document { overflow-wrap: anywhere; }`;

const MAX_MARKDOWN_BYTES = 256 * 1024;
const MAX_CUSTOM_CSS_BYTES = 32 * 1024;
const byteLength = (value: string): number => new TextEncoder().encode(value).byteLength;

export const markdownPdfFilename = (value: string): string => {
  const basename = value.split(/[\\/]/u).at(-1)?.trim() || "document";
  const clean = basename.replace(/[\r\n/:*?"<>|\\]/gu, "-").trim() || "document";
  if (clean.toLowerCase() === ".pdf") return "document.pdf";
  return clean.toLowerCase().endsWith(".pdf") ? clean.slice(0, 255) : `${clean.slice(0, 251)}.pdf`;
};

export const validateMarkdownPdfInput = (
  markdown: string,
  templateId: MarkdownPdfTemplateId,
  customCss: string,
  filename: string,
  t: MarkdownPdfMessages,
): string | null => {
  if (!markdown.trim()) return t.enterMarkdown;
  if (byteLength(markdown) > MAX_MARKDOWN_BYTES) return t.markdownTooLarge;
  if (templateId === "custom" && !customCss.trim()) return t.enterCss;
  if (templateId === "custom" && byteLength(customCss) > MAX_CUSTOM_CSS_BYTES) return t.cssTooLarge;
  if (!filename.trim()) return t.enterFilename;
  if (filename.length > 255) return t.filenameTooLong;
  return null;
};

const responseError = async (response: Pick<Response, "json" | "status">, t: MarkdownPdfMessages): Promise<string> => {
  if (response.status === 401) return t.signInToGenerate;
  if (response.status === 429) return t.tooManyRenders;
  const data: unknown = await response.json().catch(() => null);
  if (data && typeof data === "object" && "message" in data && typeof data.message === "string") return data.message;
  return t.pdfFailed;
};

const downloadBlob = (blob: Blob, filename: string): void => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = markdownPdfFilename(filename);
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
};

export function MarkdownPdfView(props: MarkdownPdfViewProps = {}) {
  const locale = useLocale();
  const t = () => markdownPdfMessages.resolve([locale()]).t;
  const [markdown, setMarkdown] = createSignal(props.initialMarkdown ?? "");
  const [templateId, setTemplateId] = createSignal<MarkdownPdfTemplateId>(props.initialTemplateId ?? "document");
  const [customCss, setCustomCss] = createSignal(
    props.initialCustomCss ?? (props.initialTemplateId === "custom" ? MINIMAL_CUSTOM_CSS : ""),
  );
  const [filename, setFilename] = createSignal(props.initialFilename ?? "document.pdf");
  /** The PDF that was made last; it stays when a newer one is cancelled. */
  const [pdf, setPdf] = createSignal<Blob>();
  // The tool holds one document (`stateOf`); each PDF it makes is a newer state of it.
  const document_ = "markdown-pdf";
  const address = props.initialPreviewUrl;
  /** The state that was made last. */
  let made: LightboxItem | undefined = address
    ? {
        stateOf: document_,
        get name() {
          return markdownPdfFilename(filename());
        },
        src: address,
        downloadUrl: address,
      }
    : undefined;
  /** What the viewer has: the state that was made last, or a newer one that is being made or failed. */
  const [item, setItem] = createSignal(made);
  const previewed = () => Boolean(item());
  const [renderedInput, setRenderedInput] = createSignal("");
  const [error, setError] = createSignal(props.initialError ?? "");
  const busy = () => rendering.loading();
  /** The viewer says that the newer PDF could not be made; there is none to save. */
  const failed = () => previewed() && rendering.status() === "error";

  const currentInput = () => JSON.stringify([markdown(), templateId(), templateId() === "custom" ? customCss() : ""]);
  const stale = createMemo(() => Boolean(previewed() && renderedInput() && renderedInput() !== currentInput()));

  const rendering = mutation.create({
    mutation: async (
      intent: { markdown: string; templateId: MarkdownPdfTemplateId; customCss: string; filename: string; snapshot: string },
      { abortSignal },
    ) => {
      try {
        const response = await apiClient.markdown.pdf.$post(
          {
            json: {
              markdown: intent.markdown,
              templateId: intent.templateId === "custom" ? undefined : intent.templateId,
              customCss: intent.templateId === "custom" ? intent.customCss : undefined,
              filename: markdownPdfFilename(intent.filename),
            },
          },
          { init: { signal: abortSignal } },
        );
        if (!response.ok) throw new Error(await responseError(response, t()));
        const blob = await response.blob();
        if (blob.type !== "application/pdf") throw new Error(t().unexpectedFileType);
        return { blob, snapshot: intent.snapshot };
      } catch (cause) {
        throw cause instanceof Error ? cause : new Error(t().pdfFailed);
      }
    },
    onSuccess: ({ blob, snapshot }) => {
      setPdf(blob);
      setRenderedInput(snapshot);
    },
    onError: (cause) => setError(cause.message),
    // the PDF before is the current one again
    onAbort: () => setItem(made),
  });
  const cancel = () => rendering.abort();
  // PDF rendering already stopped on unmount before the mutation migration.
  onCleanup(cancel);

  /** The state that `making` brings. The viewer has it from the start, so it shows the wait and a failure. */
  const newer = (making: Promise<Blob>): LightboxItem => {
    const [blob, setBlob] = createSignal<Blob>();
    let broken = false;
    making.then(setBlob, () => {
      broken = true;
    });
    return {
      stateOf: document_,
      get name() {
        return markdownPdfFilename(filename());
      },
      // the viewer ends the signal once it no longer shows this PDF
      src: async (signal) => {
        // "Try again" makes the PDF anew, as a newer state that takes the place of this one
        if (broken) generate();
        const url = URL.createObjectURL(await making);
        if (signal.aborted) URL.revokeObjectURL(url);
        else signal.addEventListener("abort", () => URL.revokeObjectURL(url), { once: true });
        return url;
      },
      get onDownload() {
        const value = blob();
        return value && (() => downloadBlob(value, filename()));
      },
    };
  };

  const generate = () => {
    cancel();
    const validation = validateMarkdownPdfInput(markdown(), templateId(), customCss(), filename(), t());
    if (validation) {
      setError(validation);
      return;
    }
    setError("");
    const making = rendering
      .mutate({
        markdown: markdown(),
        templateId: templateId(),
        customCss: customCss(),
        filename: filename(),
        snapshot: currentInput(),
      })
      .then((outcome) => {
        const result = rendering.data();
        if (outcome !== "success" || !result) throw new Error(t().pdfFailed);
        return result.blob;
      });
    const next = newer(making);
    // before the first PDF the empty column says how it goes
    if (previewed()) setItem(next);
    making.then(
      () => {
        made = next;
        setItem(next);
      },
      () => {},
    );
  };

  const download = () => {
    const value = pdf();
    if (value) downloadBlob(value, filename());
  };

  const viewer = createSmallViewer(item);

  const selectTemplate = (value: string | null) => {
    const next = TEMPLATE_IDS.find((id) => id === value);
    if (!next) return;
    setTemplateId(next);
    if (next === "custom" && !customCss().trim()) setCustomCss(MINIMAL_CUSTOM_CSS);
  };

  /** The preview's state; a failed conversion is explained once in its Notice. */
  const lead = () => (busy() ? t().generatingPdf : stale() || failed() ? t().previewTitle : t().generationComplete);
  const template = () => templateOptions(t()).find((option) => option.id === templateId());
  const sizeOf = (bytes: number) =>
    new Intl.NumberFormat(locale(), {
      style: "unit",
      unit: bytes < 1024 * 1024 ? "kilobyte" : "megabyte",
      maximumFractionDigits: 1,
    }).format(bytes < 1024 * 1024 ? Math.max(1, bytes / 1024) : bytes / (1024 * 1024));
  /** The quiet second word of the preview head: the size of the made PDF; before one the empty page says the rest. */
  const leadFact = () => {
    const value = pdf();
    return value && !busy() && !failed() ? sizeOf(value.size) : undefined;
  };

  return (
    <ToolsScreen
      tool="markdown-pdf"
      end={
        <>
          {/* the template is the one choice that changes the print, so it stands beside the deed that prints */}
          <Menu
            variant="secondary"
            items={[
              {
                title: t().templateLabel,
                items: templateOptions(t()).map((option) => ({ label: option.label, value: option.id })),
                choice: templateId(),
                onChoose: selectTemplate,
              },
            ]}
          >
            {t().templateChosen({ template: template()?.label ?? "" })}
          </Menu>
          <Button variant="primary" icon="file-type-pdf" mutation={rendering} failed={false} action={generate}>
            {t().generatePdf}
          </Button>
        </>
      }
    >
      <Pane.Split>
        <Pane label={t().markdownLabel} scrollKey="tools-markdown-pdf">
          <Show when={error()}>
            {(message) => (
              <Notice tone="bad" title={t().generationFailedTitle}>
                {message()}
              </Notice>
            )}
          </Show>
          {/* The Markdown editor keeps its own behaviour (toolbar, shortcuts, counts); v2 has none of its own yet. */}
          <Canvas label={t().markdownLabel} height="fill">
            {/* the editor keeps the pane's 20 px edge; its toolbar is the column's first row, as the mockup has it */}
            <div style={{ height: "100%", padding: "0 20px", "box-sizing": "border-box" }}>
              <MarkdownEditor
                aria-label={t().markdownLabel}
                value={markdown}
                onValueChange={setMarkdown}
                placeholder={t().markdownPlaceholder}
                lines={18}
                variant="embedded"
                fill
                showStats
              />
            </div>
          </Canvas>
          <Show when={templateId() === "custom"}>
            <Section icon="brand-css3" title={t().customCssLabel} summary={t().customCssDescription}>
              <Canvas label={t().customCssLabel} height={220}>
                <AutocompleteEditor
                  label={t().customCssLabel}
                  value={customCss}
                  onValueChange={setCustomCss}
                  placeholder={MINIMAL_CUSTOM_CSS}
                  lines={8}
                  variant="embedded"
                  spellcheck={false}
                />
              </Canvas>
            </Section>
          </Show>
        </Pane>
        {/* the preview column stands from the start, so the page has its second column before the first PDF */}
        <Pane
          label={t().previewTitle}
          width={{ min: 320, default: 520 }}
          head={
            (previewed() || busy()) && (
              <Bar
                start={
                  <Inline>
                    <Text type="row" weight="strong">
                      {lead()}
                    </Text>
                    <Show when={leadFact()}>
                      {(fact) => (
                        <Text type="meta" muted>
                          {fact()}
                        </Text>
                      )}
                    </Show>
                  </Inline>
                }
                end={
                  <>
                    {/* The shown PDF stays while a newer one is made, and so does its way to the large view. After a
                        failure there is no page to enlarge, only "Try again" in the preview. The button keeps its
                        place, because the large view gives the focus back to it. */}
                    <viewer.Expand reason={failed() ? t().pdfFailed : undefined} />
                    <Show
                      when={busy()}
                      fallback={
                        <Show when={previewed()}>
                          <Button disabled={!pdf() || failed()} onClick={download}>
                            {t().downloadPdf}
                          </Button>
                        </Show>
                      }
                    >
                      <Button variant="ghost" icon="x" onClick={cancel}>
                        {t().cancel}
                      </Button>
                    </Show>
                  </>
                }
              />
            )
          }
        >
          {/* what the PDF is called, what its template does and where the text goes, above the page it becomes */}
          <Band>
            <Field label={t().filenameLabel} hint={template()?.description}>
              <Input value={filename()} onInput={setFilename} maxLength={255} spellcheck={false} />
            </Field>
            <Text type="meta" muted>
              {t().serverNotice}
            </Text>
          </Band>
          <Show when={stale() && !failed()}>
            <Notice tone="warn" title={t().staleTitle}>
              {t().staleBody}
            </Notice>
          </Show>
          <Show
            when={previewed()}
            fallback={
              <Canvas label={t().previewTitle} height="fill">
                <Show
                  when={busy()}
                  fallback={
                    // the head's "PDF erstellen" makes it; the empty column only says where it will stand
                    <Empty fill illustration={<Illustration name="preview" />} text={t().previewEmpty} />
                  }
                >
                  <Loading />
                </Show>
              </Canvas>
            }
          >
            <Canvas label={t().iframeTitle} height="fill">
              <viewer.Preview />
            </Canvas>
          </Show>
        </Pane>
      </Pane.Split>
    </ToolsScreen>
  );
}

export default function MarkdownPdf() {
  return <MarkdownPdfView />;
}
