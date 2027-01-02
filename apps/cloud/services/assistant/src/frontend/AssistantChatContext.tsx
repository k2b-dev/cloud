import type { AiConversationSource } from "@k2b/cloud/ai";
import { conversationFileSource } from "@k2b/cloud/ai/solid";
import { query } from "@k2b/stdlib/solid";
import { Button, DetailPanel, type DetailPanelActionSecondary, Placeholder, prompts, TextInput, toast, useLocale } from "@k2b/ui";
import type { JSX } from "solid-js";
import { createMemo, createSignal, For, lazy, onCleanup, Show, Suspense } from "solid-js";
import { assistantApi } from "../api/client";
import type { AssistantChatContextSnapshot } from "../chat-context";
import {
  AssistantChatSidebarTab,
  ChatContextDetails,
  type ChatSidebarActions,
  type ChatSidebarJump,
  createChatSourcePages,
} from "./AssistantChatSidebar";
import {
  type AssistantContextFile,
  AssistantContextRow,
  AssistantContextRows,
  AssistantContextSection,
  AssistantContextViewAll,
  assistantContextCountTitle,
  assistantFileLightboxItem,
  confirmOpenAssistantLink,
  isAssistantContextImage,
  openAssistantCloudReference,
  openAssistantContextFiles,
} from "./AssistantContextContent";
import { AssistantFileGallery, AssistantFilePreview, type AssistantGallery } from "./AssistantFilePreview";
import {
  assistantChatContextFor,
  assistantReferenceTitle,
  assistantResourceTypeLabel,
  splitAssistantConversationSources,
  visibleAssistantReferences,
} from "./assistant-context";
import { type AssistantLiveHub, type AssistantLiveInvalidation, matchesAssistantInvalidation, useAssistantLive } from "./assistant-live";
import { chatSidebarMessages } from "./chat-sidebar-messages";
import { formatDictationTimestamp, withRecordings } from "./dictation-files";
import { assistantBrowserCopy, useAssistantCopy, useAssistantText } from "./ui-copy";

/** The v2 page's context tab loads its v2 rows on demand, so v1's panel never carries @k2b/ui/v2. */
const ChatContextDetailsV2 = lazy(() => import("./v2/ChatContextDetailsV2"));

export { splitAssistantConversationSources } from "./assistant-context";

const CONTEXT_PREVIEW_LIMIT = 3;
/** The primary control of a focusable context row. */
const CONTEXT_ROW_ACTION = ":is(a, button).k2b-detail-panel__action";
export type ContextCategory = "files" | "sources" | "context";
export type ContextView = {
  context?: { conversationId: string; category: ContextCategory };
  file?: { conversationId: string; path: string };
  key: string;
  title: string;
  render: () => JSX.Element;
};
type ContextNavigation = {
  /** Opens a web page of the chat in the reading view; without it, links open in the person's own browser. */
  onOpenWebPage?: (url: string, title: string) => void;
  onOpenView?: (view: ContextView) => void;
  /** Called after a chat file was deleted, so the host can close its open views. */
  onFileDeleted?: (file: { conversationId: string; path: string }) => void;
  category?: ContextCategory;
};

const openSourceSearch = async (title: string, sources: readonly AiConversationSource[]) => {
  const selected = await prompts.search<AiConversationSource>(
    ({ query }) => {
      const normalized = query.trim().toLocaleLowerCase();
      return sources
        .filter((source) => !normalized || `${source.title} ${source.preview ?? ""}`.toLocaleLowerCase().includes(normalized))
        .map((source) => ({ id: source.key, value: source, label: source.title, desc: source.preview ?? undefined, icon: source.icon }));
    },
    { title, icon: "ti ti-search", placeholder: assistantBrowserCopy().searchNamed({ name: title }), minQueryLength: 0, size: "small" },
  );
  if (selected?.value?.href) await confirmOpenAssistantLink(selected.value.title, selected.value.href);
};

type AssistantChatContextQueryProps = {
  chatId: string;
  initial?: AssistantChatContextSnapshot | null;
};

/** Live changes within this window load one snapshot: an agent writing many files must not reload it per file. */
const LIVE_COALESCE_MS = 500;

/** The chat's context snapshot, kept current by live invalidations, shared by the sidebar, its sheet, and workspace tabs. */
export const createAssistantChatContextState = (props: AssistantChatContextQueryProps, live: AssistantLiveHub = useAssistantLive()) => {
  const snapshot = query.create<string, AssistantChatContextSnapshot | null, AssistantLiveInvalidation>({
    source: () => props.chatId,
    initial: props.initial ? { source: props.initial.chatId, data: withRecordings(props.initial) } : undefined,
    load: async (chatId, { abortSignal }) => {
      const loaded = chatId ? await assistantApi.loadChatContext(chatId, abortSignal) : null;
      return loaded && withRecordings(loaded);
    },
  });
  /**
   * The changes of one window load one snapshot. Every change in it settles with that load, so the live updates move
   * their cursor only after the snapshot reloaded, and try again when it failed.
   */
  let batch: { invalidation: AssistantLiveInvalidation; done: Promise<void>; settle: (load: Promise<void>) => void } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const unregisterChat = live.register({
    matches: (invalidation) =>
      matchesAssistantInvalidation(["conversation-sources", "conversation-files", "conversation-detail", "recordings"])(invalidation) &&
      (!invalidation.conversationIds || invalidation.conversationIds.has(props.chatId)),
    invalidate: (invalidation) => {
      if (batch) {
        batch.invalidation = invalidation;
        return batch.done;
      }
      let settle!: (load: Promise<void>) => void;
      const done = new Promise<void>((resolve) => {
        settle = resolve;
      });
      batch = { invalidation, done, settle };
      timer = setTimeout(() => {
        const current = batch!;
        batch = null;
        timer = undefined;
        current.settle(snapshot.invalidate(current.invalidation));
      }, LIVE_COALESCE_MS);
      return done;
    },
  });
  onCleanup(() => {
    if (timer) clearTimeout(timer);
    // Nothing is left to reload.
    batch?.settle(Promise.resolve());
    unregisterChat();
  });
  const value = () => assistantChatContextFor(props.chatId, snapshot.data());
  const context = () => {
    const chat = value();
    return chat ? { ...chat, ...splitAssistantConversationSources(chat.sources) } : null;
  };
  return {
    snapshot: value,
    context,
    error: () => snapshot.error(),
    refresh: () => snapshot.refresh(),
  };
};

type AssistantChatContextState = ReturnType<typeof createAssistantChatContextState>;

function AssistantChatContextView(
  props: ContextNavigation & { state: AssistantChatContextState; onOpenApp?: (id: string, title: string, start?: boolean) => void },
) {
  const locale = useLocale();
  const text = useAssistantText();
  const copy = useAssistantCopy();
  const [search, setSearch] = createSignal("");
  /** The search field: it has the focus again after "clear the search", which leaves with its state. */
  let searchField: HTMLInputElement | undefined;
  const includes = (title: string) => !props.category || title.toLocaleLowerCase().includes(search().trim().toLocaleLowerCase());
  const section = (category: ContextCategory) => !props.category || props.category === category;
  const limit = () => (props.category ? Infinity : CONTEXT_PREVIEW_LIMIT);
  const emptyCategory = () =>
    props.category === "files"
      ? text("Files you attach and files Gustav creates appear here.")
      : text("Sources Gustav uses for its answers appear here.");
  const openFiles = (files: readonly AssistantContextFile[], selected?: AssistantContextFile) => {
    if (!props.onOpenView) return openAssistantContextFiles(files, selected);
    if (!selected) return overview("files", text("Files"));
    const file = selected;
    props.onOpenView({
      file: { conversationId: props.state.context()!.chatId, path: file.path },
      key: `${props.state.context()!.chatId}:${file.id}`,
      title: file.displayName ?? file.path.split("/").pop()!,
      render: () => <AssistantFilePreview item={assistantFileLightboxItem(file)} />,
    });
  };
  let root: HTMLDivElement | undefined;
  const rowActions = () => Array.from(root?.querySelectorAll<HTMLElement>(CONTEXT_ROW_ACTION) ?? []);
  const fileName = (file: AssistantContextFile) => file.displayName ?? file.path.replace(/^.*\//u, "");
  const deleting = new Set<string>();
  const deleteChatFile = async (file: AssistantContextFile) => {
    const chatId = props.state.context()?.chatId;
    if (!chatId || !file.source.remove || deleting.has(file.id)) return;
    // The refresh renders every row anew, so remember where keyboard focus was to hand it on afterwards.
    const focusedRow = root?.ownerDocument.activeElement
      ?.closest(".k2b-detail-panel__action-row")
      ?.querySelector<HTMLElement>(CONTEXT_ROW_ACTION);
    const focusIndex = focusedRow ? rowActions().indexOf(focusedRow) : -1;
    const confirmed = await prompts.confirm(copy().deleteChatFile({ name: fileName(file) }), {
      title: text("Delete file"),
      confirmText: text("Delete"),
      variant: "danger",
    });
    if (!confirmed) return;
    const deleted = { conversationId: chatId, path: file.path };
    let failure: string | null = null;
    deleting.add(file.id);
    try {
      await file.source.remove(file.path);
    } catch (error) {
      failure = error instanceof Error ? error.message : text("File could not be deleted.");
    } finally {
      deleting.delete(file.id);
    }
    if (failure === null) props.onFileDeleted?.(deleted);
    // Reload the canonical list either way; a file deleted elsewhere disappears too.
    await props.state.refresh();
    if (failure !== null) {
      // A file that is already gone, for example deleted from the CLI, ends up where the user wanted it.
      const chat = props.state.context();
      if (chat && !chat.files.some((entry) => entry.path === file.path)) props.onFileDeleted?.(deleted);
      else toast.error(failure, { title: text("Could not delete file") });
    }
    // Hand lost focus to the row that took this row's place, the new last row, or the search field of an emptied list.
    const active = root?.ownerDocument.activeElement;
    if (focusIndex >= 0 && (!active || active === root?.ownerDocument.body || !active.isConnected)) {
      const actions = rowActions();
      (actions[focusIndex] ?? actions.at(-1) ?? root?.querySelector<HTMLElement>("input"))?.focus();
    }
  };
  const deleteAction = (file: AssistantContextFile): DetailPanelActionSecondary | undefined =>
    file.source.remove
      ? {
          icon: "ti ti-trash",
          label: copy().deleteFileNamed({ name: fileName(file) }),
          variant: "danger",
          onClick: () => void deleteChatFile(file),
        }
      : undefined;
  const overview = (category: ContextCategory, title: string) => {
    const context = props.state.context();
    if (!context || !props.onOpenView) return;
    props.onOpenView({
      context: { conversationId: context.chatId, category },
      key: `${context.chatId}:${category}`,
      title,
      render: () => <AssistantChatContextContent chatId={context.chatId} category={category} onOpenView={props.onOpenView} />,
    });
  };
  const [lightbox, setLightbox] = createSignal<AssistantGallery | null>(null);
  // The snapshot carries the newest sources; the Sources overview loads older ones on request.
  const sourcePages = createChatSourcePages(() => props.state.snapshot());
  const olderSources = createMemo(() => splitAssistantConversationSources(sourcePages.extra()));
  const sidebarCopy = () => chatSidebarMessages.resolve([locale()]).t;
  return (
    <Show
      when={props.state.context()}
      fallback={
        <Placeholder
          state={props.state.error() ? "error" : "loading"}
          description={props.state.error() ? text("Could not load context.") : ""}
          inlineAction={props.state.error() ? { label: text("Try again"), onClick: () => void props.state.refresh() } : undefined}
        />
      }
    >
      {(value) => {
        const chatSource = conversationFileSource("/api/ai", value().chatId);
        const files = (): AssistantContextFile[] =>
          value().files.map((file) => ({
            id: `chat:${file.path}`,
            dictationRecordedAt: file.dictationRecordedAt,
            displayName: file.dictationRecordedAt ? formatDictationTimestamp(file.dictationRecordedAt, locale()) : undefined,
            path: file.path,
            mediaType: file.mediaType,
            size: file.size,
            source: chatSource,
          }));
        const images = () => files().filter(isAssistantContextImage);
        const regularFiles = () => files().filter((file) => !file.dictationRecordedAt && !isAssistantContextImage(file));
        const voiceInputs = () => files().filter((file) => file.dictationRecordedAt);
        // Each image reads itself when the Lightbox shows it, which also says when one cannot be loaded.
        const openImages = (selected?: AssistantContextFile) => {
          if (props.onOpenView) {
            openFiles(images(), selected);
            return;
          }
          const shown = images();
          setLightbox({
            items: shown.map((file) => assistantFileLightboxItem(file)),
            index: Math.max(
              0,
              shown.findIndex((file) => file.id === selected?.id),
            ),
          });
        };
        const chatSources = () => [...value().sources, ...olderSources().sources];
        const chatReferences = () => [...value().references, ...olderSources().references];
        const allReferences = () =>
          visibleAssistantReferences(chatReferences(), value().chatId).map((source) => ({
            title: assistantReferenceTitle(source, text),
            description: source.preview || (source.ref ? assistantResourceTypeLabel(source.ref, text) : text("Cloud resource")),
            searchText: source.preview ?? "",
            icon: source.icon,
            source,
          }));
        const references = () =>
          allReferences().filter((item) => !["assistant.artifact", "assistant.app"].includes(item.source.ref?.type ?? ""));
        const openReferences = async () => {
          const items = references();
          const selected = await prompts.search<(typeof items)[number]>(
            ({ query }) => {
              const normalized = query.trim().toLocaleLowerCase();
              return items
                .filter(
                  (reference) =>
                    !normalized ||
                    `${reference.title} ${reference.description ?? ""} ${reference.searchText}`.toLocaleLowerCase().includes(normalized),
                )
                .map((reference) => ({
                  id: `source:${reference.source.key}`,
                  value: reference,
                  label: reference.title,
                  desc: reference.description,
                  icon: reference.icon,
                }));
            },
            { title: text("References"), icon: "ti ti-link", placeholder: text("Search references…"), minQueryLength: 0, size: "small" },
          );
          if (!selected?.value) return;
          if (selected.value.source.href) {
            if (props.onOpenWebPage) props.onOpenWebPage(selected.value.source.href, selected.value.title);
            else await confirmOpenAssistantLink(selected.value.title, selected.value.source.href);
          }
        };
        return (
          <div ref={root} class={props.category ? "flex flex-col gap-4" : "flex flex-col gap-3"}>
            <Show when={props.category}>
              <TextInput
                ref={searchField}
                value={search()}
                onValueChange={setSearch}
                aria-label={text("Search")}
                placeholder={text("Search")}
              />
            </Show>
            <Show
              when={
                props.category &&
                !(props.category === "files"
                  ? files().filter((file) => includes(file.displayName ?? file.path)).length
                  : references().filter((item) => includes(item.title)).length +
                    chatSources().filter((item) => includes(item.title)).length)
              }
            >
              <div role="status">
                <Placeholder
                  state={search().trim() ? "no-results" : "empty"}
                  description={search().trim() ? copy().noMatches({ query: search().trim() }) : emptyCategory()}
                  inlineAction={
                    search().trim()
                      ? {
                          label: text("clear the search"),
                          onClick: () => {
                            setSearch("");
                            searchField?.focus();
                          },
                        }
                      : undefined
                  }
                />
              </div>
            </Show>
            <Show when={section("sources") && chatSources().length > 0}>
              <AssistantContextSection title={props.category === "sources" ? "" : text("Sources")}>
                <AssistantContextRows>
                  <For
                    each={chatSources()
                      .filter((source) => includes(source.title))
                      .slice(0, limit())}
                  >
                    {(source) => (
                      <AssistantContextRow
                        icon={source.icon}
                        title={source.title}
                        description={source.preview ?? undefined}
                        onClick={
                          source.href
                            ? () =>
                                props.onOpenWebPage
                                  ? props.onOpenWebPage(source.href!, source.title)
                                  : void confirmOpenAssistantLink(source.title, source.href!)
                            : undefined
                        }
                      />
                    )}
                  </For>
                  <Show when={!props.category && chatSources().length > CONTEXT_PREVIEW_LIMIT}>
                    <AssistantContextViewAll
                      count={chatSources().length}
                      onClick={() =>
                        props.onOpenView ? overview("sources", text("Sources")) : void openSourceSearch(text("Sources"), chatSources())
                      }
                    />
                  </Show>
                </AssistantContextRows>
              </AssistantContextSection>
            </Show>

            <Show when={section("sources") && references().length > 0}>
              <AssistantContextSection title={assistantContextCountTitle(references().length, text("Reference"), text("References"))}>
                <AssistantContextRows>
                  <For
                    each={references()
                      .filter((item) => includes(item.title))
                      .slice(0, limit())}
                  >
                    {(reference) => (
                      <AssistantContextRow
                        icon={reference.icon}
                        title={reference.title}
                        description={reference.description}
                        onClick={
                          reference.source.href
                            ? () => void confirmOpenAssistantLink(reference.title, reference.source.href!)
                            : reference.source.ref
                              ? () => void openAssistantCloudReference(reference.title, reference.source.ref!)
                              : undefined
                        }
                      />
                    )}
                  </For>
                  <Show when={!props.category && references().length > CONTEXT_PREVIEW_LIMIT}>
                    <AssistantContextViewAll
                      count={references().length}
                      onClick={() => (props.onOpenView ? overview("sources", text("Sources")) : void openReferences())}
                    />
                  </Show>
                </AssistantContextRows>
              </AssistantContextSection>
            </Show>

            <Show when={props.category === "sources" && sourcePages.more()}>
              <Button size="sm" variant="ghost" class="self-start" disabled={sourcePages.loading()} onClick={() => void sourcePages.load()}>
                {sidebarCopy().loadMore}
              </Button>
            </Show>

            <Show when={section("files") && images().length > 0}>
              <AssistantContextSection title={assistantContextCountTitle(images().length, text("Image"), text("Images"))}>
                <AssistantContextRows>
                  <For
                    each={images()
                      .filter((file) => includes(file.displayName ?? file.path))
                      .slice(0, limit())}
                  >
                    {(file) => (
                      <AssistantContextRow
                        icon="ti ti-photo"
                        title={file.path.replace(/^.*\//u, "")}
                        onClick={() => void openImages(file)}
                        secondaryAction={deleteAction(file)}
                      />
                    )}
                  </For>
                  <Show when={!props.category && images().length > CONTEXT_PREVIEW_LIMIT}>
                    <AssistantContextViewAll onClick={() => void openImages()} />
                  </Show>
                </AssistantContextRows>
              </AssistantContextSection>
            </Show>

            <Show when={section("files") && voiceInputs().length > 0}>
              <AssistantContextSection title={text("Voice inputs")}>
                <AssistantContextRows>
                  <For
                    each={voiceInputs()
                      .filter((file) => includes(file.displayName ?? file.path))
                      .slice(0, limit())}
                  >
                    {(file) => (
                      <AssistantContextRow
                        icon="ti ti-microphone"
                        title={file.displayName!}
                        onClick={() => void openFiles(voiceInputs(), file)}
                        secondaryAction={deleteAction(file)}
                      />
                    )}
                  </For>
                  <Show when={!props.category && voiceInputs().length > CONTEXT_PREVIEW_LIMIT}>
                    <AssistantContextViewAll count={voiceInputs().length} onClick={() => void openFiles(voiceInputs())} />
                  </Show>
                </AssistantContextRows>
              </AssistantContextSection>
            </Show>

            <Show when={section("files") && regularFiles().length > 0}>
              <AssistantContextSection title={assistantContextCountTitle(regularFiles().length, text("File"), text("Files"))}>
                <AssistantContextRows>
                  <For
                    each={regularFiles()
                      .filter((file) => includes(file.displayName ?? file.path))
                      .slice(0, limit())}
                  >
                    {(file) => (
                      <AssistantContextRow
                        icon="ti ti-file"
                        title={file.path.replace(/^.*\//u, "")}
                        onClick={() => void openFiles(regularFiles(), file)}
                        secondaryAction={deleteAction(file)}
                      />
                    )}
                  </For>
                  <Show when={!props.category && regularFiles().length > CONTEXT_PREVIEW_LIMIT}>
                    <AssistantContextViewAll count={regularFiles().length} onClick={() => void openFiles(regularFiles())} />
                  </Show>
                </AssistantContextRows>
              </AssistantContextSection>
            </Show>

            <AssistantFileGallery selection={lightbox()} onChange={setLightbox} />
          </div>
        );
      }}
    </Show>
  );
}

/** What the sidebar's rows do in the Assistant workspace: files and overviews open as workspace tabs. */
export const assistantChatSidebarActions = (input: {
  chatId: string;
  onOpenView: (view: ContextView) => void;
  onJump: (target: ChatSidebarJump) => void;
  onOpenSecrets?: () => void;
  onFileDeleted?: (file: { conversationId: string; path: string }) => void;
  onOpenWebPage?: (url: string, title: string) => void;
}): ChatSidebarActions => ({
  onOpenFile: (file) =>
    input.onOpenView({
      file: { conversationId: input.chatId, path: file.path },
      key: `${input.chatId}:chat:${file.path}`,
      title: file.title,
      render: () => null,
    }),
  onJump: input.onJump,
  onOpenSecrets: input.onOpenSecrets,
  onFileDeleted: input.onFileDeleted,
  onOpenWebPage: input.onOpenWebPage,
});

export function AssistantChatContextContent(
  props: ContextNavigation & {
    chatId: string;
    initial?: AssistantChatContextSnapshot | null;
    onOpenApp?: (id: string, title: string, start?: boolean) => void;
    /** Jumps to a message in the chat; the Files tab offers it for results. */
    onJump?: (target: ChatSidebarJump) => void;
    onOpenSecrets?: () => void;
    /** The v2 page: the tab "Kontext" shows its sections in v2's rows instead of v1's details. */
    v2?: boolean;
  },
) {
  const state = createAssistantChatContextState(props);
  const actions = (onOpenView: (view: ContextView) => void) =>
    assistantChatSidebarActions({
      chatId: props.chatId,
      onOpenView,
      onJump: (target) => props.onJump?.(target),
      onOpenSecrets: props.onOpenSecrets,
      onFileDeleted: props.onFileDeleted,
      onOpenWebPage: props.onOpenWebPage,
    });
  // The tab "Context": what the chat works with, open, with its secrets.
  if (props.category === "context" && props.v2)
    return (
      <Show when={state.snapshot()}>
        {(snapshot) => (
          <Suspense>
            <ChatContextDetailsV2 snapshot={snapshot()} actions={actions(props.onOpenView ?? (() => undefined))} />
          </Suspense>
        )}
      </Show>
    );
  if (props.category === "context")
    return (
      <div class="assistant-context-tab">
        <DetailPanel surface="plain">
          <DetailPanel.Body>
            <Show when={state.snapshot()}>
              {(snapshot) => <ChatContextDetails snapshot={snapshot()} actions={actions(props.onOpenView ?? (() => undefined))} />}
            </Show>
          </DetailPanel.Body>
        </DetailPanel>
      </div>
    );
  return (
    <Show
      when={props.category === "files" && props.onOpenView}
      fallback={
        <AssistantChatContextView
          state={state}
          category={props.category}
          onOpenView={props.onOpenView}
          onFileDeleted={props.onFileDeleted}
          onOpenWebPage={props.onOpenWebPage}
        />
      }
    >
      {(onOpenView) => {
        // Built once: a row reads its action on click, where nothing owns what the parent's props would compute.
        const shown = createMemo(() => actions(onOpenView()));
        return <AssistantChatSidebarTab state={state} runCount={state.snapshot()?.runCount} actions={shown()} />;
      }}
    </Show>
  );
}
