import type { DateContext } from "@k2b/stdlib";
import { mutation as mutations, query } from "@k2b/stdlib/solid";
import { Button, Canvas, Menu, type MenuEntry, type OnNavigate, Pane, useLocale, useToast } from "@k2b/ui/v2";
import { createSignal, onCleanup, Show } from "solid-js";
import { apiClient } from "../../../api/client";
import { documentAllowsPublicLinks } from "../../../document-sharing";
import { recordDisplayTitle } from "../records/record-display";
import { openDocumentDetailsDialog } from "./DocumentDetailsDialog";
import { openDocumentLinkDialog } from "./DocumentLinkDialog";
import { DocumentState, DrawnPage } from "./document-drawing";
import { documentAmount, documentDueDay, documentStateOf, documentTypeColor, documentWhen } from "./document-row";
import { documentFileIcon, documentFormatLabel } from "./document-workspace-utils";
import { documentMessages } from "./messages";
import type { PublicDocument } from "./public-document-types";

export type DocumentDetailProps = {
  document: PublicDocument;
  /** The template's or the workflow's name, where the document came from. */
  originName?: string;
  workflowOrigin?: { name: string; href: string | null };
  /** Who made it, when the page knows the name. */
  person?: string;
  canWrite: boolean;
  dateConfig?: DateContext;
  /** "Now" as the server rendered the page: a due date reads the same on both sides. */
  now: string;
  /** The list's address without this document: the way back on the phone and the close ×. */
  back: { label: string; href: string; onNavigate: OnNavigate };
  onDownload: (document: PublicDocument) => Promise<void>;
  onGenerateAgain?: (document: PublicDocument) => void;
};

/**
 * The open document beside the list (mockup `cloud-dev/w4-grids-rest` v3, `p-docs`): a tinted head with its sign, the
 * number, one line where it came from and who made it, the deeds of a document (download, share, the rest behind
 * "…"), four facts and its first page. On the phone it is the page, and Back returns to the list where it was.
 */
export default function DocumentDetail(props: DocumentDetailProps) {
  const locale = useLocale();
  const t = () => documentMessages.resolve([locale()]).t;
  const toast = useToast();
  const document = () => props.document;
  const primary = () => document().artifacts.find((artifact) => artifact.key === document().primaryArtifactKey);
  const format = () => documentFormatLabel(primary()?.mimeType);
  const dateConfig = () => ({ ...props.dateConfig, locale: locale() });
  const canShare = () => props.canWrite && documentAllowsPublicLinks(document());
  // the detail is made anew for each document (keyed), so its picture is asked for once
  const page = firstPagePicture(
    props.document.id,
    pictured(props.document.artifacts.find((each) => each.key === props.document.primaryArtifactKey)?.mimeType),
  );

  // the source record's title, as the details dialog reads it: the record and its table's fields, only for the open one
  const record = query.create({
    source: () => (document().recordId && document().tableId ? { tableId: document().tableId!, recordId: document().recordId! } : null),
    load: async (source, { abortSignal }) => {
      if (!source) return null;
      const [res, fields] = await Promise.all([
        apiClient.records[":tableId"][":recordId"].$get(
          { param: { tableId: source.tableId, recordId: source.recordId }, query: {} },
          { init: { signal: abortSignal } },
        ),
        apiClient.fields["by-table"][":tableId"].$get({ param: { tableId: source.tableId } }, { init: { signal: abortSignal } }),
      ]);
      if (!res.ok || !fields.ok) return null;
      return recordDisplayTitle({ record: await res.json(), fields: await fields.json(), dateConfig: dateConfig() });
    },
  });
  const recordHref = () => {
    const { baseId, tableId, recordId } = document();
    return tableId && recordId
      ? `/app/grids/${encodeURIComponent(baseId)}/table/${encodeURIComponent(tableId)}?record=${encodeURIComponent(recordId)}`
      : null;
  };

  const download = mutations.create<void, void>({
    mutation: () => props.onDownload(document()),
    onError: (error) => toast(error.message),
  });
  const details = () =>
    void openDocumentDetailsDialog({
      document: document(),
      templateName: document().templateId ? props.originName : undefined,
      workflowOrigin: props.workflowOrigin,
      canWrite: props.canWrite,
      dateConfig: props.dateConfig,
      onDownload: props.onDownload,
      onGenerateAgain: props.onGenerateAgain,
    });
  const more = (): MenuEntry[] => [
    ...(props.canWrite && props.onGenerateAgain && document().recordId
      ? [{ label: t().generateAgain, icon: "file-plus", onClick: () => props.onGenerateAgain?.(document()) }]
      : []),
    { label: t().allDetails, icon: "info-circle", onClick: details },
  ];

  const invoice = () => document().invoice;
  const fileFacts = () => `${format()} · ${sizeOf(primary()?.sizeBytes ?? 0, locale())}`;
  // one line under the number: the template (or workflow), whom an e-invoice is for (else the record's title), who
  // made it; an e-invoice's facts are its amount and due date, so its file's format and size join this line
  const meta = () =>
    [
      props.originName ?? props.workflowOrigin?.name,
      invoice()?.buyer ?? record.data() ?? undefined,
      props.person ? t().byPerson({ name: props.person }) : undefined,
      invoice() ? fileFacts() : undefined,
    ]
      .filter(Boolean)
      .join(" · ");
  const issued = () => documentWhen(document().createdAt, dateConfig());
  const amount = () => documentAmount(invoice(), locale());

  return (
    <Pane detail label={document().number} back={props.back} scrollKey={`grids-document-${document().id}`}>
      <Canvas label={t().documentPreview} height="fill">
        <div class="gd-docs gd-doc">
          <div class="gd-dhead">
            <div class="gd-top">
              <span class="gd-mark gd-m40" style={{ "--c": documentTypeColor(document()) }} aria-hidden="true">
                <i class={documentFileIcon(document())} />
              </span>
              <div class="gd-title">
                <h1>
                  <span class="gd-mono">{document().number}</span>
                </h1>
                <Show when={meta()}>
                  <p class="gd-ometa" title={meta()}>
                    {meta()}
                  </p>
                </Show>
              </div>
              <div class="gd-acts">
                <Button icon="download" busy={download.loading()} onClick={() => void download.mutate(undefined)}>
                  {t().download}
                </Button>
                {/* the mockup's "Erneut senden": a document is sent on as a link of its own (k2b-ui has no mail send) */}
                <Show when={canShare()}>
                  <Button icon="send" onClick={() => void openDocumentLinkDialog({ document: document(), onCreated: () => undefined })}>
                    {t().share}
                  </Button>
                </Show>
                <Menu label={t().moreActions} items={more()} />
                {/* the page's Back closes it on the phone: the × stands from 768 px */}
                <span data-desk="">
                  <Button variant="ghost" icon="x" label={t().closeDocument} href={props.back.href} onNavigate={props.back.onNavigate} />
                </span>
              </div>
            </div>
            <dl class="gd-facts">
              <div>
                <dt>{t().state}</dt>
                <dd>
                  <DocumentState {...documentStateOf(document(), locale(), { now: props.now, timeZone: props.dateConfig?.timeZone })} />
                </dd>
              </div>
              {/* an e-invoice: Zustand, Betrag, Datensatz, Fällig (the mockup's four); any other: when it was issued */}
              <Show
                when={invoice()}
                fallback={
                  <div>
                    <dt>{t().issued}</dt>
                    <dd>{issued()}</dd>
                  </div>
                }
              >
                <div>
                  <dt>{t().amount}</dt>
                  <dd>{amount() ?? "–"}</dd>
                </div>
              </Show>
              <div>
                <dt>{props.workflowOrigin ? t().workflowRun : t().record}</dt>
                <dd>
                  <Show
                    when={props.workflowOrigin}
                    fallback={
                      <Show when={recordHref()} fallback="–">
                        {(link) => <a href={link()}>{record.data() ?? t().openRecord}</a>}
                      </Show>
                    }
                  >
                    {(origin) => (
                      <Show when={origin().href} fallback={origin().name}>
                        {(link) => <a href={link()}>{origin().name}</a>}
                      </Show>
                    )}
                  </Show>
                </dd>
              </div>
              <Show
                when={invoice()}
                fallback={
                  <div>
                    <dt>{t().format}</dt>
                    <dd>{fileFacts()}</dd>
                  </div>
                }
              >
                {(facts) => (
                  <div>
                    <dt>{t().dueDate}</dt>
                    <dd>{facts().dueDate ? documentDueDay(facts().dueDate!, locale(), true) : "–"}</dd>
                  </div>
                )}
              </Show>
            </dl>
          </div>
          {/* the first page on a quiet stage; while its picture is made, and where a format has none, the drawn page
              of the mockup holds its place, so nothing moves when the picture comes */}
          <div class="gd-prev">
            <Show
              when={page.image()}
              fallback={
                <div class="gd-a4" role="img" aria-label={t().firstPage({ name: document().filename })}>
                  <DrawnPage />
                </div>
              }
            >
              {(src) => (
                <div class="gd-a4" data-picture="">
                  <img src={src()} alt={t().firstPage({ name: document().filename })} />
                </div>
              )}
            </Show>
            <span class="gd-pg">{page.gone() && !page.image() ? t().noPicture : t().pageOne}</span>
          </div>
        </div>
      </Canvas>
    </Pane>
  );
}

const PICTURED = ["application/pdf", "image/png", "image/jpeg", "image/webp"];
const pictured = (mimeType: string | undefined) => PICTURED.includes(mimeType ?? "");

const sizeOf = (bytes: number, locale: string) => {
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: unit === 0 ? 0 : 1 }).format(value)} ${units[unit]}`;
};

/** As long as the platform takes at most to make a preview (its generation deadline). */
const PREVIEW_WAIT_MS = 180_000;

/**
 * The picture the platform's preview service makes of the document's first page, asked again while it is being made,
 * until its deadline; `gone` when there is none. (The platform's preview has no page count, so "Seite 1" stands
 * without "von n".)
 */
const firstPagePicture = (documentId: string, isPictured: boolean) => {
  const [image, setImage] = createSignal<string | null>(null);
  const [gone, setGone] = createSignal(!isPictured);
  if (isPictured && typeof window !== "undefined") {
    const stop = new AbortController();
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let url: string | null = null;
    const ask = async () => {
      try {
        const response = await fetch(`/api/grids/documents/${encodeURIComponent(documentId)}/preview`, { signal: stop.signal });
        if (response.status === 202) {
          const wait = Number(response.headers.get("Retry-After") ?? "2") * 1000;
          if (Date.now() - started + wait > PREVIEW_WAIT_MS) return setGone(true);
          timer = setTimeout(() => void ask(), wait);
          return;
        }
        if (!response.ok) return setGone(true);
        url = URL.createObjectURL(await response.blob());
        setImage(url);
      } catch {
        if (!stop.signal.aborted) setGone(true);
      }
    };
    void ask();
    onCleanup(() => {
      stop.abort();
      clearTimeout(timer);
      if (url) URL.revokeObjectURL(url);
    });
  }
  return { image, gone };
};
