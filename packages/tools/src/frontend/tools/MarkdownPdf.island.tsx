import { mutation } from "@k2b/stdlib/solid";
import { AutocompleteEditor, MarkdownEditor, useLocale } from "@k2b/ui";
import { Band, Bar, Button, Canvas, Empty, Field, Inline, Input, Loading, Menu, Notice, Pane, Section, Text } from "@k2b/ui/v2";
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
  { id: "compact", label: t.templateCompact, description: t.templateCompactDescription },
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
  const [previewUrl, setPreviewUrl] = createSignal<string | null>(props.initialPreviewUrl ?? null);
  const [pdf, setPdf] = createSignal<Blob | null>(null);
  const [renderedInput, setRenderedInput] = createSignal("");
  const [error, setError] = createSignal(props.initialError ?? "");
  const busy = () => rendering.loading();

  const currentInput = () => JSON.stringify([markdown(), templateId(), templateId() === "custom" ? customCss() : ""]);
  const stale = createMemo(() => Boolean(previewUrl() && renderedInput() && renderedInput() !== currentInput()));

  const revokePreview = () => {
    const current = previewUrl();
    if (current?.startsWith("blob:")) URL.revokeObjectURL(current);
    setPreviewUrl(null);
  };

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
      const nextUrl = URL.createObjectURL(blob);
      revokePreview();
      setPdf(blob);
      setPreviewUrl(nextUrl);
      setRenderedInput(snapshot);
    },
    onError: (cause) => setError(cause.message),
  });
  const cancel = () => rendering.abort();
  onCleanup(() => {
    // PDF rendering already stopped on unmount before the mutation migration.
    cancel();
    revokePreview();
  });

  const generate = async () => {
    cancel();
    const validation = validateMarkdownPdfInput(markdown(), templateId(), customCss(), filename(), t());
    if (validation) {
      setError(validation);
      return;
    }
    setError("");
    await rendering.mutate({
      markdown: markdown(),
      templateId: templateId(),
      customCss: customCss(),
      filename: filename(),
      snapshot: currentInput(),
    });
  };

  const download = () => {
    const value = pdf();
    if (value) downloadBlob(value, filename());
  };

  const openPreview = () => {
    const url = previewUrl();
    if (url) window.open(url, "_blank", "noopener,noreferrer");
  };

  const selectTemplate = (value: string | null) => {
    const next = TEMPLATE_IDS.find((id) => id === value);
    if (!next) return;
    setTemplateId(next);
    if (next === "custom" && !customCss().trim()) setCustomCss(MINIMAL_CUSTOM_CSS);
  };

  /** What the preview column says first: making it, it failed, it is out of date, it is made, or none yet. */
  const lead = () =>
    busy()
      ? t().generatingPdf
      : error()
        ? t().generationFailedTitle
        : stale()
          ? t().staleTitle
          : previewUrl()
            ? t().generationComplete
            : t().emptyTitle;
  const template = () => templateOptions(t()).find((option) => option.id === templateId());
  const sizeOf = (bytes: number) =>
    new Intl.NumberFormat(locale(), {
      style: "unit",
      unit: bytes < 1024 * 1024 ? "kilobyte" : "megabyte",
      maximumFractionDigits: 1,
    }).format(bytes < 1024 * 1024 ? Math.max(1, bytes / 1024) : bytes / (1024 * 1024));
  /** The quiet second word of the preview head: the size of the made PDF; before one the empty page says the rest. */
  const leadFact = () => {
    const made = pdf();
    return previewUrl() && made && !busy() ? sizeOf(made.size) : undefined;
  };

  return (
    <ToolsScreen
      tool="markdown-pdf"
      // k2b-ui gap: the phone primary is an Action and cannot bind a mutation; it shares the disabled state and inline error.
      primary={{ label: t().generatePdf, icon: "file-type-pdf", onClick: () => void generate(), disabled: busy() }}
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
          <Button variant="primary" floats icon="file-type-pdf" mutation={rendering} failed={false} action={() => void generate()}>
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
          <Canvas label={t().markdownLabel} height={560}>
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
                <Show
                  when={busy()}
                  fallback={
                    <Show when={previewUrl()}>
                      {/* words without symbols: a head below 600 px keeps only the symbol of a button that has one */}
                      <Button variant="ghost" onClick={openPreview}>
                        {t().open}
                      </Button>
                      <Button disabled={!pdf()} onClick={download}>
                        {t().downloadPdf}
                      </Button>
                    </Show>
                  }
                >
                  <Button variant="ghost" icon="x" onClick={cancel}>
                    {t().cancel}
                  </Button>
                </Show>
              }
            />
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
          <Show when={stale()}>
            <Notice tone="warn" title={t().staleTitle} actions={[{ label: t().generatePdf, onClick: () => void generate() }]}>
              {t().staleBody}
            </Notice>
          </Show>
          <Show
            when={previewUrl()}
            fallback={
              <Canvas label={t().previewTitle} height={760}>
                <Show
                  when={busy()}
                  fallback={
                    // the head's "PDF erstellen" makes it; the empty column only says where it will stand
                    <Empty icon="file-type-pdf" text={t().previewEmpty} />
                  }
                >
                  <Loading />
                </Show>
              </Canvas>
            }
          >
            {(url) => (
              // k2b-ui gap: no document viewer in v2; the browser's own PDF view stands in a Canvas.
              <Canvas label={t().iframeTitle} height={760}>
                <iframe src={url()} title={t().iframeTitle} style={{ border: 0, width: "100%", height: "100%", background: "#fff" }} />
              </Canvas>
            )}
          </Show>
        </Pane>
      </Pane.Split>
    </ToolsScreen>
  );
}

export default function MarkdownPdf() {
  return <MarkdownPdfView />;
}
