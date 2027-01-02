import { saveFiles, saveFilesLabel } from "@k2b/cloud/browser/files";
import { dates, fileIcons } from "@k2b/stdlib";
import { clipboard } from "@k2b/stdlib/browser";
import { mutation, query as queries } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Bar,
  Button,
  Canvas,
  confirm,
  Empty,
  Failed,
  Illustration,
  Input,
  Mark,
  type MarkProps,
  Menu,
  type MenuEntry,
  Pane,
  StatusRow,
  Tabs,
  Text,
  useToast,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
import { apiClient } from "@/api/client";
import type { AttachmentFilter, ListedAttachment } from "../../../service/attachments";
import type { AttachmentFigures } from "../../../service/notebook-figures";
import { openAttachment } from "../../lib/attachment-preview";
import { attachmentMarkdown, buildAttachmentContentUrl, confirmAndDownload, formatBytes } from "../../lib/editor/attachment-url";
import { usePageSwap } from "../../lib/page-swap";
import { buildNoteUrl } from "../../params";
import type { Attachment } from "../_components/editor/attachments-client";
import { LISTING_HEADER, type ListingResponse } from "../_components/sidebar/listing-context";
import type { useNotebookSidebar } from "../_components/sidebar/notebook-sidebar-state";
import type { NotebookContext } from "../_components/sidebar/types";
import { changesNoteSet, WORKSPACE_EVENT, type WorkspaceEventDetail } from "../_components/sidebar/workspace-events";
import { notebookWorkspaceMessages } from "../messages";
import { ATTACHMENTS_PER_PAGE, withoutAttachment } from "./attachment-figures";
import { attachmentsPageMessages } from "./messages";

export type AttachmentsScreenProps = {
  kind: "attachments";
  attachments: (Attachment & Pick<ListedAttachment, "source">)[];
  fileType?: AttachmentFilter;
  total: number;
  /** The notebook's attachment figures, independent of the search: count, bytes, uploads per day. */
  figures: AttachmentFigures;
  search: string;
  page: number;
  /** The list's address without page and search, with the presentation mode it was opened in. */
  baseHref: string;
  graphBack: string;
  now: string;
};

/** What a deletion or a restore changes in the list. */
type FoundAttachments = Pick<AttachmentsScreenProps, "attachments" | "total" | "figures">;

/** The data colour of a kind of file on its mark, the same in every list; text, code and other files stay neutral. */
const KIND_COLORS: Partial<Record<ReturnType<typeof fileIcons.getFileCategory>, string>> = {
  image: "#059669",
  pdf: "#dc2626",
  video: "#7c3aed",
  audio: "#db2777",
  document: "#2563eb",
  archive: "#ca8a04",
};

/**
 * The mark of a file: its kind's symbol on the kind's colour, and its type in letters ("PDF"). The Tabler name comes
 * from the v1 class `fileIcons` returns ("ti-file-text text-zinc-500").
 */
const markOf = (attachment: Attachment): MarkProps => {
  const file = { name: attachment.filename, type: "file" as const, mimeType: attachment.mimeType };
  const extension = attachment.filename.includes(".") ? attachment.filename.split(".").pop()!.toUpperCase() : "";
  return {
    icon: attachment.kind === "image" ? "photo" : (fileIcons.getFileIcon(file).split(" ")[0] ?? "ti-file").replace(/^ti-/, ""),
    color: KIND_COLORS[fileIcons.getFileCategory(file)],
    kind: extension.length >= 2 && extension.length <= 4 ? extension : undefined,
  };
};

/**
 * The notebook's attachments on v2: one tile per file with its kind and size, newest first as the server sends them.
 * A tile opens the preview (or offers the download); its "…" downloads, saves to Cloud, copies the Markdown or deletes.
 */
export default function AttachmentsScreen(
  props: AttachmentsScreenProps & {
    ctx: NotebookContext;
    sidebar: ReturnType<typeof useNotebookSidebar>;
    /** Set while this empty list could not be read again. */
    onRetry?: () => void;
  },
) {
  const locale = useLocale();
  const t = createMemo(() => notebookWorkspaceMessages.resolve([locale()]).t);
  const words = createMemo(() => attachmentsPageMessages.resolve([locale()]).t);
  const toast = useToast();
  const sidebar = props.sidebar;
  const notebookId = () => props.ctx.notebook.id;
  // A file goes to the trash and comes back with the notes that show it, so the page reads its list again then.
  const list = queries.create<string, FoundAttachments>({
    source: () => props.graphBack,
    initial: { source: props.graphBack, data: props },
    load: async (address, { abortSignal }) => {
      const response = await fetch(address, { headers: { [LISTING_HEADER]: "1" }, signal: abortSignal, cache: "no-store" });
      if (!response.ok) throw new Error(t().attachmentsNotLoaded);
      const { listing }: ListingResponse = await response.json();
      if (listing.kind !== "attachments") throw new Error(t().attachmentsNotLoaded);
      // the last file of the last page took that page with it
      if (listing.page !== props.page) void showChanges(listing.graphBack);
      // an unchanged file keeps its tile, with its picture and an open menu
      const shown = new Map(read().attachments.map((entry) => [JSON.stringify(entry), entry]));
      return { ...listing, attachments: listing.attachments.map((entry) => shown.get(JSON.stringify(entry)) ?? entry) };
    },
    subscribe: ({ invalidate }) => {
      const onEvent = (raw: Event) => {
        const { event, cover } = (raw as CustomEvent<WorkspaceEventDetail>).detail;
        if (event.notebookId === notebookId() && changesNoteSet(event)) cover(invalidate());
      };
      window.addEventListener(WORKSPACE_EVENT, onEvent);
      return () => window.removeEventListener(WORKSPACE_EVENT, onEvent);
    },
  });
  const [deleted, setDeleted] = createSignal<ReadonlySet<string>>(new Set());
  const read = (): FoundAttachments => list.data() ?? props;
  // what the address found, less what was deleted here since; the head's figures follow, so nothing waits for a reload
  const items = createMemo(() => read().attachments.filter((entry) => !deleted().has(entry.id)));
  const total = () => read().total - (read().attachments.length - items().length);
  const figures = createMemo(() =>
    read()
      .attachments.filter((entry) => deleted().has(entry.id))
      .reduce((rest, entry) => withoutAttachment(rest, entry, props.now, props.ctx.dateConfig.timeZone ?? "UTC"), read().figures),
  );
  const pages = () => Math.max(1, Math.ceil(total() / ATTACHMENTS_PER_PAGE));
  const { showChanges } = usePageSwap();
  const href = (search: string, page = 1, type: AttachmentFilter | "all" = props.fileType ?? "all") => {
    const url = new URL(props.baseHref, "https://notebooks.invalid");
    if (search) url.searchParams.set("search", search);
    if (type !== "all") url.searchParams.set("type", type);
    if (page > 1) url.searchParams.set("page", String(page));
    return `${url.pathname}${url.search}`;
  };
  const when = (at: string) => dates.formatDateRelative(at, { ...props.ctx.dateConfig, base: props.now });

  const copy = async (attachment: Attachment) => {
    try {
      await clipboard.copy(attachmentMarkdown({ id: attachment.id, kind: attachment.kind, filename: attachment.filename }));
      toast(t().attachmentMarkdownCopied, { status: "ok" });
    } catch {
      toast(t().attachmentMarkdownCopyFailed, { status: "bad" });
    }
  };

  /** Asks first, and names how many notes still show the file; the list drops the row once the server deleted it. */
  const remove = mutation.create({
    onBefore: async (attachment: Attachment, { cancel, signal }) => {
      const usage = await apiClient[":id"].attachments[":attId"].usage.$get(
        { param: { id: notebookId(), attId: attachment.id } },
        { init: { signal } },
      );
      if (!usage.ok) throw new Error(t().attachmentUsageFailed);
      const { count, trashed } = await usage.json();
      const agreed = await confirm({
        title: t().deleteAttachment,
        description:
          count > 0
            ? t().deleteReferencedAttachmentConfirm({ filename: attachment.filename, count, trashed })
            : t().deleteAttachmentConfirm({ filename: attachment.filename }),
        confirm: t().delete,
        danger: true,
      });
      if (!agreed) return cancel();
    },
    mutation: async (attachment: Attachment, { abortSignal }) => {
      const deleted = await apiClient[":id"].attachments[":attId"].$delete(
        { param: { id: notebookId(), attId: attachment.id } },
        { init: { signal: abortSignal } },
      );
      if (!deleted.ok) {
        const body = (await deleted.json().catch(() => null)) as { message?: string } | null;
        // one sentence: the outcome and, when the server gives one, its reason
        throw new Error(body?.message ? t().deleteAttachmentFailedBecause({ reason: body.message }) : t().deleteAttachmentFailed);
      }
      return attachment;
    },
    onSuccess: (attachment) => {
      setDeleted((ids) => new Set([...ids, attachment.id]));
      // the last file of the last page takes that page with it
      if (props.page > pages()) void showChanges(href(props.search, pages()));
      // the sidebar's attachments badge reads the notebook's count again
      void sidebar.refreshSnapshot();
    },
    onError: (error) => toast(error.message, { status: "bad" }),
  });

  const menu = (attachment: Attachment): MenuEntry[] => {
    const url = buildAttachmentContentUrl(notebookId(), attachment.id);
    return [
      { label: t().downloadAttachment, icon: "download", onClick: () => void confirmAndDownload(attachment.filename, url) },
      {
        label: saveFilesLabel(locale(), { name: attachment.filename }),
        icon: "cloud-upload",
        onClick: () =>
          void saveFiles([{ name: attachment.filename, content: url, mediaType: attachment.mimeType, size: attachment.sizeBytes }]),
      },
      { label: t().copyAttachmentMarkdown, icon: "copy", onClick: () => copy(attachment) },
      {
        label: t().deleteAttachment,
        icon: "trash",
        danger: true,
        disabled: remove.status() === "pending" || remove.loading(),
        onClick: () => void remove.mutate(attachment),
      },
    ];
  };

  const search = (text: string) => void showChanges(href(text.trim()));

  return (
    <Pane
      label={t().attachments}
      scrollKey={`notebooks-attachments-${notebookId()}`}
      head={
        <>
          <Bar
            start={
              <Input
                type="search"
                icon="search"
                name="search"
                label={t().searchAttachmentsLabel}
                placeholder={words().search}
                value={props.search}
                send={{
                  action: props.baseHref.split("?")[0]!,
                  params: new URL(href(props.search), "https://notebooks.invalid").searchParams,
                  clearOnEscape: true,
                  onSearch: search,
                }}
              />
            }
          />
          <Bar
            start={
              <Tabs
                label={t().attachments}
                items={(
                  [
                    ["all", words().all],
                    ["image", words().images],
                    ["pdf", "PDF"],
                    ["sheet", words().sheets],
                  ] as const
                ).map(([type, label]) => ({ label, href: href(props.search, 1, type), current: type === (props.fileType ?? "all") }))}
              />
            }
          />
        </>
      }
      status={
        // at none the empty place below says it
        <Show when={total() > 0}>
          {/* one quiet line, no chart (notebooks-v2-mockup): what a search found, or all attachments and their size */}
          <StatusRow
            loading={remove.status() === "pending" || remove.loading()}
            lead={
              props.search || props.fileType
                ? t().attachmentCount({ count: total() })
                : `${t().attachmentCount({ count: figures().count })} · ${formatBytes(figures().bytes, locale())}`
            }
          />
        </Show>
      }
    >
      <Show
        when={items().length > 0}
        fallback={
          props.onRetry || list.error() ? (
            <Failed text={t().attachmentsNotLoaded} onRetry={props.onRetry ?? (() => void list.refresh())} />
          ) : props.search || props.fileType ? (
            <Empty
              illustration={<Illustration name={props.search ? "search" : "filter"} />}
              text={props.search ? t().noHits({ query: props.search }) : words().noKind}
              inlineAction={{
                label: props.search ? t().clearSearch : words().showAll,
                href: href("", 1, "all"),
                onNavigate: () => showChanges(href("", 1, "all")),
              }}
            />
          ) : (
            <Empty
              illustration={<Illustration name="upload" />}
              text={sidebar.canWrite ? t().noAttachmentsDescription : t().attachmentsAppear}
            />
          )
        }
      >
        {/* k2b-ui gap: media Tiles cannot offer a second, independent link to a note and a file menu. */}
        <Canvas label={t().attachments}>
          <Show when={list.error()}>
            <Failed text={t().attachmentsNotLoaded} onRetry={() => void list.refresh()} />
          </Show>
          <ul class="nb-files">
            <For each={items()}>
              {(attachment) => (
                <li>
                  <Menu.Context items={menu(attachment)}>
                    <div class="nb-file">
                      <button
                        type="button"
                        class="nb-preview"
                        title={attachment.filename}
                        onClick={() => openAttachment(notebookId(), attachment, items())}
                      >
                        <span class="nb-thumb">
                          <Mark {...markOf(attachment)} />
                          <Show when={attachment.kind === "image"}>
                            <img
                              alt=""
                              loading="lazy"
                              decoding="async"
                              src={buildAttachmentContentUrl(notebookId(), attachment.id)}
                              onError={(event) => {
                                event.currentTarget.hidden = true;
                              }}
                            />
                          </Show>
                        </span>
                        <span class="nb-filename">{attachment.filename}</span>
                      </button>
                      <div class="nb-file-meta">
                        <Show when={attachment.source} fallback={<span>{words().unlinked}</span>}>
                          {(source) => (
                            <a href={buildNoteUrl(notebookId(), source().id, props.ctx.presentationMode)} title={source().title}>
                              <i class="ti ti-file-text" aria-hidden="true" /> {source().title || t().untitled}
                            </a>
                          )}
                        </Show>
                        <span title={when(attachment.createdAt)}>{formatBytes(attachment.sizeBytes, locale())}</span>
                      </div>
                      <div class="nb-file-menu">
                        <Menu label={t().attachmentActions({ filename: attachment.filename })} items={menu(attachment)} />
                      </div>
                    </div>
                  </Menu.Context>
                </li>
              )}
            </For>
          </ul>
        </Canvas>
      </Show>
      {/* The pages stay reachable also when this page shows none (a deletion, an old link). */}
      <Show when={pages() > 1}>
        <Bar
          start={<Text type="meta">{t().pageOf({ page: props.page, pages: pages() })}</Text>}
          end={
            <>
              <Button icon="chevron-left" href={href(props.search, props.page - 1)} disabled={props.page <= 1}>
                {t().previousPage}
              </Button>
              <Button href={href(props.search, props.page + 1)} disabled={props.page >= pages()} forward>
                {t().nextPage}
              </Button>
            </>
          }
        />
      </Show>
    </Pane>
  );
}
