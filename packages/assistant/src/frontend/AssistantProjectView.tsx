import type { AiConversation, AiConversationPage, AiProject, AiProjectKnowledge } from "@k2b/cloud/ai";
import { chooseFiles, SAVE_FILES_ICON, saveFilesLabel } from "@k2b/cloud/browser/files";
import { openCloudResourcePicker } from "@k2b/cloud/browser/resource-picker";
import { openGlobalSearch } from "@k2b/cloud/browser/search";
import { coreClient } from "@k2b/cloud/clients/core";
import { Link, type LinkNavigateEvent } from "@k2b/ssr/nav";
import { type InfiniteQueryResult, query as solidQuery } from "@k2b/stdlib/solid";
import {
  Button,
  type DropdownItem,
  FileDropTarget,
  Format,
  IconButton,
  InlineGuidance,
  Lightbox,
  type LightboxItem,
  Placeholder,
  prompts,
  ScrollArea,
  toast,
  useLocale,
} from "@k2b/ui";
import { createMemo, createSignal, For, type JSX, onCleanup, onMount, Show } from "solid-js";
import { assistantApi } from "../api/client";
import type { AssistantProjectContextSnapshot } from "../project-context";
import {
  AssistantContextEmpty,
  type AssistantContextFile,
  AssistantContextRow,
  AssistantContextRows,
  AssistantContextSection,
  AssistantContextViewAll,
  assistantContextCountTitle,
  assistantFileLightboxItem,
  assistantProjectFileSource,
  downloadAssistantContextFile,
  isAssistantContextImage,
  openAssistantCloudReference,
  openAssistantContextFiles,
  openAssistantKnowledgeSearch,
  openAssistantMarkdown,
  saveAssistantContextFile,
} from "./AssistantContextContent";
import { AssistantProjectSkills } from "./AssistantProjectSkills";
import { type AssistantLiveInvalidation, matchesAssistantInvalidation, useAssistantLive } from "./assistant-live";
import { assistantConversationHref } from "./assistant-navigation";
import { assistantProjectSearchOptions } from "./assistant-search";
import { lazyAction } from "./lazy-action";
import { useAssistantCopy, useAssistantText } from "./ui-copy";

type Props = {
  project: AiProject;
  initialPage: AiConversationPage;
  initialContext?: AssistantProjectContextSnapshot | null;
  composer: JSX.Element;
  onOpenConversation: (conversationId: string) => Promise<boolean>;
  /** Opens a chat's settings from its row, as the sidebar's "…" does: a save or an archive there takes effect alike. */
  editChat: (chat: AiConversation) => void;
  /** v2's page draws the Project as its own panes from the view's parts (`v2/AssistantProjectV2`). */
  v2?: (parts: ProjectParts) => JSX.Element;
};

const CONTEXT_PREVIEW_LIMIT = 3;

/** What v2's Project panes read and do: the same state and deeds as v1's view. */
export type ProjectParts = {
  props: Props;
  text: (value: string) => string;
  copy: ReturnType<typeof useAssistantCopy>;
  chatTotal: () => number;
  context: { data: () => AssistantProjectContextSnapshot | undefined };
  contextFiles: () => AssistantContextFile[];
  /** The Project's chats as their query reads them; the v2 list pages on with it before its end. */
  chats: Pick<InfiniteQueryResult<AiConversationPage>, "error" | "loading" | "loadingMore" | "hasMore" | "refresh" | "loadMore">;
  chatItems: () => AiConversation[];
  /** Opens a chat's settings (name, Project) from its row. */
  editChat: (chat: AiConversation) => void;
  searchChats: () => unknown;
  openConversation: (conversationId: string, nav: LinkNavigateEvent) => Promise<void>;
  settings: () => void;
  setContextPanel: (element: HTMLElement) => void;
  contextPanel: () => HTMLElement | undefined;
  uploadFiles: (files: File[]) => Promise<unknown>;
  /** "Add" in Files: from this device or a Cloud app, as the context column's + does. */
  addFiles: () => Promise<void>;
  contextSections: () => JSX.Element;
  lightboxView: () => JSX.Element;
};

export default function AssistantProjectView(props: Props) {
  const text = useAssistantText();
  const locale = useLocale();
  const copy = useAssistantCopy();
  const chats = solidQuery.createInfinite<string, AiConversationPage, number, AssistantLiveInvalidation>({
    source: () => props.project.id,
    initial: { source: props.project.id, pages: [props.initialPage] },
    loadPage: (projectId, { cursor, abortSignal }) =>
      assistantApi.listConversationsPage({
        projectId,
        page: cursor ?? 1,
        perPage: 20,
        signal: abortSignal,
      }),
    getNextCursor: (page) => (page.hasNext ? page.page + 1 : null),
  });
  const context = solidQuery.create<string, AssistantProjectContextSnapshot, AssistantLiveInvalidation>({
    source: () => props.project.id,
    initial: props.initialContext ? { source: props.initialContext.projectId, data: props.initialContext } : undefined,
    load: (projectId, { abortSignal }) => assistantApi.loadProjectContext(projectId, abortSignal),
  });
  const live = useAssistantLive();
  const projectSettings = lazyAction(() => import("./AssistantProjectSettingsDialog"));
  const unregisterChats = live.register({
    matches: matchesAssistantInvalidation(["conversation-list"], { projectId: props.project.id }),
    invalidate: (invalidation) => chats.invalidate(invalidation),
  });
  const unregisterContext = live.register({
    matches: matchesAssistantInvalidation(["project-detail", "project-context"], { projectId: props.project.id }),
    invalidate: (invalidation) => context.invalidate(invalidation),
  });
  onCleanup(() => {
    unregisterChats();
    unregisterContext();
  });
  const chatItems = createMemo(() => chats.pages().flatMap((page) => page.items));
  let chatListViewport: HTMLDivElement | undefined;
  let loadMoreSentinel: HTMLDivElement | undefined;
  const [contextAction, setContextAction] = createSignal<string | null>(null);
  const [contextPanel, setContextPanel] = createSignal<HTMLElement>();
  const [lightbox, setLightbox] = createSignal<{ items: LightboxItem[]; index: number } | null>(null);
  const projectFileSource = assistantProjectFileSource(props.project.id, () => context.data()?.files ?? []);
  const contextFiles = (): AssistantContextFile[] =>
    (context.data()?.files ?? []).map((file) => ({
      id: file.id,
      path: file.path,
      mediaType: file.mediaType,
      size: file.size,
      scope: "project",
      source: projectFileSource,
    }));
  const imageFiles = () => contextFiles().filter(isAssistantContextImage);
  const regularFiles = () => contextFiles().filter((file) => !isAssistantContextImage(file));
  const canWrite = () => props.project.permission !== "read";
  // Each image reads itself when the Lightbox shows it, which also says when one cannot be loaded.
  const openImages = (selected?: AssistantContextFile) => {
    const images = imageFiles();
    setLightbox({
      items: images.map((file) => assistantFileLightboxItem(file)),
      index: Math.max(
        0,
        images.findIndex((file) => file.id === selected?.id),
      ),
    });
  };

  const readError = async (response: Pick<Response, "json">, fallback: string) => {
    const payload = (await response.json().catch(() => null)) as { message?: unknown } | null;
    return typeof payload?.message === "string" && payload.message.trim() ? payload.message : fallback;
  };

  const runContextAction = async (key: string, success: string, action: () => Promise<Pick<Response, "json" | "ok">>) => {
    if (contextAction()) return;
    setContextAction(key);
    try {
      const response = await action();
      if (!response.ok) throw new Error(await readError(response, text("Project context could not be updated.")));
      await context.refresh();
      toast.success(success);
    } catch (error) {
      void prompts.error(error instanceof Error ? error.message : text("Project context could not be updated."), {
        title: text("Could not update Project context"),
      });
    } finally {
      setContextAction(null);
    }
  };

  const editKnowledge = async (item?: AiProjectKnowledge) => {
    const values = await prompts.form({
      title: text(item ? "Edit knowledge" : "Add knowledge"),
      icon: "ti ti-bulb",
      confirmText: text(item ? "Save knowledge" : "Add knowledge"),
      size: "large",
      fields: {
        title: { type: "text", label: text("Title"), default: item?.title ?? "", required: true, maxLength: 200 },
        content: {
          type: "text",
          label: text("Content"),
          default: item?.content ?? "",
          required: true,
          multiline: true,
          markdown: true,
          lines: 10,
          description: text("Reference material for future turns in this Project."),
        },
      },
    });
    if (!values) return;
    await runContextAction(item ? `knowledge:${item.id}` : "knowledge:new", item ? "Knowledge updated" : "Knowledge added", () =>
      item
        ? coreClient.ai.projects[":projectId"].knowledge[":knowledgeId"].$patch({
            param: { projectId: props.project.id, knowledgeId: item.id },
            json: { title: values.title, content: values.content },
          })
        : coreClient.ai.projects[":projectId"].knowledge.$post({
            param: { projectId: props.project.id },
            json: { title: values.title, content: values.content },
          }),
    );
  };

  const deleteKnowledge = async (item: AiProjectKnowledge) => {
    if (!(await prompts.confirm(copy().removeFromProject({ name: item.title }), { title: text("Delete knowledge"), variant: "danger" })))
      return;
    await runContextAction(`knowledge:${item.id}`, "Knowledge deleted", () =>
      coreClient.ai.projects[":projectId"].knowledge[":knowledgeId"].$delete({
        param: { projectId: props.project.id, knowledgeId: item.id },
      }),
    );
  };

  const fileContent = (file: File) =>
    new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error ?? new Error(text("File could not be read.")));
      reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
      reader.readAsDataURL(file);
    });

  const uploadFiles = async (files: File[]) => {
    for (const file of files) {
      await runContextAction(`file:${file.name}`, `${file.name} uploaded`, async () =>
        coreClient.ai.projects[":projectId"].files.$post({
          param: { projectId: props.project.id },
          json: {
            path: file.name,
            mediaType: file.type || "application/octet-stream",
            content: await fileContent(file),
            encoding: "base64",
          },
        }),
      );
    }
  };

  /**
   * From this device or from a Cloud app, straight from the + button; files dropped on the Project context take the
   * same path. No `maxBytes`: a Project has no file count and its size limit is per file, so there is no total to pass.
   */
  const addFiles = async (imagesOnly = false) => {
    const files = await chooseFiles({ multiple: true, accept: imagesOnly ? "image/*" : undefined });
    if (files.length > 0) await uploadFiles(files);
  };

  const deleteFile = async (file: Pick<AssistantContextFile, "id" | "path">) => {
    if (!(await prompts.confirm(copy().removeFromProject({ name: file.path }), { title: text("Delete file"), variant: "danger" }))) return;
    await runContextAction(`file:${file.id}`, "File deleted", () =>
      coreClient.ai.projects[":projectId"].files[":fileId"].$delete({ param: { projectId: props.project.id, fileId: file.id } }),
    );
  };

  const addReference = async () => {
    const current = context.data();
    const selected = await openCloudResourcePicker({
      title: text("Add Cloud reference"),
      excludeRefs: current?.references.map((reference) => reference.ref),
      requireReader: true,
    });
    if (!selected) return;
    await runContextAction("reference:new", "Cloud reference added", () =>
      coreClient.ai.projects[":projectId"].references.$post({
        param: { projectId: props.project.id },
        json: { ref: selected.ref, label: selected.title },
      }),
    );
  };

  const deleteReference = async (reference: NonNullable<AssistantProjectContextSnapshot["references"]>[number]) => {
    const label = reference.label || `${reference.ref.type} · ${reference.ref.id}`;
    if (!(await prompts.confirm(copy().removeFromProject({ name: label }), { title: text("Remove Cloud reference"), variant: "danger" })))
      return;
    await runContextAction(`reference:${reference.id}`, "Cloud reference removed", () =>
      coreClient.ai.projects[":projectId"].references[":referenceId"].$delete({
        param: { projectId: props.project.id, referenceId: reference.id },
      }),
    );
  };

  // Only reading a file without a download route can fail here; the save dialog explains its own failures.
  const saveFile = (file: AssistantContextFile) =>
    saveAssistantContextFile(file).catch((error: unknown) => toast.error(error instanceof Error ? error.message : String(error)));

  const downloadFile = async (file: AssistantContextFile) => {
    try {
      await downloadAssistantContextFile(file);
    } catch (error) {
      void prompts.error(error instanceof Error ? error.message : text("File could not be downloaded."), {
        title: text("Could not download file"),
      });
    }
  };

  const knowledgeMenu = (item: AiProjectKnowledge): DropdownItem[] =>
    canWrite()
      ? [
          { icon: "ti ti-pencil", label: text("Edit"), action: () => void editKnowledge(item), disabled: Boolean(contextAction()) },
          {
            icon: "ti ti-trash",
            label: text("Delete"),
            variant: "danger",
            action: () => void deleteKnowledge(item),
            disabled: Boolean(contextAction()),
          },
        ]
      : [];

  const fileMenu = (file: AssistantContextFile): DropdownItem[] => [
    { icon: "ti ti-download", label: text("Download"), action: () => void downloadFile(file) },
    { icon: SAVE_FILES_ICON, label: saveFilesLabel(locale()), action: () => void saveFile(file) },
    ...(canWrite()
      ? ([
          {
            icon: "ti ti-trash",
            label: text("Delete"),
            variant: "danger",
            action: () => void deleteFile(file),
            disabled: Boolean(contextAction()),
          },
        ] satisfies DropdownItem[])
      : []),
  ];

  const referenceMenu = (reference: NonNullable<AssistantProjectContextSnapshot["references"]>[number]): DropdownItem[] =>
    canWrite()
      ? [
          {
            icon: "ti ti-trash",
            label: text("Remove from Project"),
            variant: "danger",
            action: () => void deleteReference(reference),
            disabled: Boolean(contextAction()),
          },
        ]
      : [];

  const openReferences = async (references: NonNullable<AssistantProjectContextSnapshot["references"]>) => {
    const selected = await prompts.search<(typeof references)[number]>(
      ({ query }) => {
        const normalized = query.trim().toLocaleLowerCase();
        return references
          .map((reference) => ({ reference, title: reference.label || `${reference.ref.type} · ${reference.ref.id}` }))
          .filter(({ title }) => !normalized || title.toLocaleLowerCase().includes(normalized))
          .map(({ reference, title }) => ({
            id: `${reference.ref.type}:${reference.ref.id}`,
            value: reference,
            label: title,
            icon: "ti ti-link",
          }));
      },
      { title: text("References"), icon: "ti ti-link", placeholder: text("Search references…"), minQueryLength: 0, size: "small" },
    );
    if (!selected?.value) return;
    await openAssistantCloudReference(selected.value.label || `${selected.value.ref.type} · ${selected.value.ref.id}`, selected.value.ref);
  };

  const loadMore = async () => {
    if (!chats.loadingMore() && chats.hasMore()) await chats.loadMore();
  };
  const openConversation = async (conversationId: string, nav: LinkNavigateEvent) => {
    try {
      if (await props.onOpenConversation(conversationId)) nav.push(undefined, { scroll: "manual" });
    } catch {
      nav.fallback();
    }
  };
  const searchChats = () => openGlobalSearch(assistantProjectSearchOptions(props.project));

  onMount(() => {
    if (!chatListViewport || !loadMoreSentinel || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void loadMore();
      },
      { root: chatListViewport, rootMargin: "240px" },
    );
    observer.observe(loadMoreSentinel);
    onCleanup(() => observer.disconnect());
  });

  /** The Project's context: its instructions, skills, knowledge, images, files and references (v1's aside, v2's side pane). */
  const contextSections = () => (
    <div class="flex flex-col gap-5">
      {/* On v2 the head names the Project and holds its settings; the column says each fact once. */}
      <AssistantContextSection
        title={props.v2 ? text("Project instructions") : props.project.name}
        identity={!props.v2}
        action={
          <Show when={!props.v2 && props.project.permission === "admin"}>
            <IconButton
              size="xs"
              label={text("Project settings")}
              onClick={() => {
                const project = props.project;
                void projectSettings(locale(), ({ openAssistantProjectSettingsDialog }) =>
                  openAssistantProjectSettingsDialog(project, live),
                );
              }}
            >
              <i class="ti ti-settings" aria-hidden="true" />
            </IconButton>
          </Show>
        }
      >
        <AssistantContextRow
          icon="ti ti-eye"
          title={text("View project")}
          onClick={() =>
            void openAssistantMarkdown(
              text("Project instructions"),
              props.project.instructions || text("No Project instructions yet."),
              "ti ti-adjustments-horizontal",
            )
          }
        />
      </AssistantContextSection>

      <Show
        when={context.data()}
        fallback={
          <Placeholder
            state={context.error() ? "error" : "loading"}
            title={text(context.error() ? "Could not load Project context" : "Loading Project context")}
            action={
              context.error() ? (
                <Button size="sm" variant="secondary" onClick={() => void context.refresh()}>
                  {text("Retry")}
                </Button>
              ) : undefined
            }
          />
        }
      >
        {(value) => (
          <>
            <AssistantProjectSkills project={props.project} initialPage={value().skills} />
            <AssistantContextSection
              title={text("Project knowledge")}
              action={
                <Show when={props.project.permission !== "read"}>
                  <IconButton size="xs" label={text("Add Project knowledge")} onClick={() => void editKnowledge()}>
                    <i class="ti ti-plus" aria-hidden="true" />
                  </IconButton>
                </Show>
              }
            >
              <Show
                when={value().knowledge.length > 0}
                fallback={<AssistantContextEmpty>{text("No Project knowledge yet.")}</AssistantContextEmpty>}
              >
                <AssistantContextRows>
                  <For each={value().knowledge.slice(0, CONTEXT_PREVIEW_LIMIT)}>
                    {(item) => (
                      <AssistantContextRow
                        icon="ti ti-bulb"
                        title={item.title}
                        onClick={() => void openAssistantMarkdown(item.title, item.content, "ti ti-bulb")}
                        menuItems={knowledgeMenu(item)}
                        menuLabel={`${text("Actions for")} ${item.title}`}
                      />
                    )}
                  </For>
                  <Show when={value().knowledge.length > CONTEXT_PREVIEW_LIMIT}>
                    <AssistantContextViewAll onClick={() => void openAssistantKnowledgeSearch(value().knowledge)} />
                  </Show>
                </AssistantContextRows>
              </Show>
            </AssistantContextSection>

            <AssistantContextSection
              title={assistantContextCountTitle(imageFiles().length, text("Image"), text("Images"))}
              action={
                <Show when={props.project.permission !== "read"}>
                  <IconButton size="xs" label={text("Add images")} onClick={() => void addFiles(true)}>
                    <i class="ti ti-plus" aria-hidden="true" />
                  </IconButton>
                </Show>
              }
            >
              <Show when={imageFiles()[0]} fallback={<AssistantContextEmpty>{text("No Project images yet.")}</AssistantContextEmpty>}>
                {(file) => (
                  <AssistantContextRows>
                    <AssistantContextRow
                      icon="ti ti-photo"
                      title={file().path.replace(/^.*\//u, "")}
                      onClick={() => void openImages(file())}
                      menuItems={fileMenu(file())}
                      menuLabel={`${text("Actions for")} ${file().path.replace(/^.*\//u, "")}`}
                    />
                    <Show when={imageFiles().length > 1}>
                      <AssistantContextViewAll onClick={() => void openImages()} />
                    </Show>
                  </AssistantContextRows>
                )}
              </Show>
            </AssistantContextSection>

            <AssistantContextSection
              title={assistantContextCountTitle(regularFiles().length, text("File"), text("Files"))}
              action={
                <Show when={props.project.permission !== "read"}>
                  <IconButton size="xs" label={text("Add files")} onClick={() => void addFiles()}>
                    <i class="ti ti-plus" aria-hidden="true" />
                  </IconButton>
                </Show>
              }
            >
              <Show
                when={regularFiles().length > 0}
                fallback={<AssistantContextEmpty>{text("No Project files yet.")}</AssistantContextEmpty>}
              >
                <AssistantContextRows>
                  <For each={regularFiles().slice(0, CONTEXT_PREVIEW_LIMIT)}>
                    {(file) => (
                      <AssistantContextRow
                        icon="ti ti-file"
                        title={file.path.replace(/^.*\//u, "")}
                        onClick={() => void openAssistantContextFiles(regularFiles(), file)}
                        menuItems={fileMenu(file)}
                        menuLabel={`${text("Actions for")} ${file.path.replace(/^.*\//u, "")}`}
                      />
                    )}
                  </For>
                  <Show when={regularFiles().length > CONTEXT_PREVIEW_LIMIT}>
                    <AssistantContextViewAll onClick={() => void openAssistantContextFiles(regularFiles())} />
                  </Show>
                </AssistantContextRows>
              </Show>
            </AssistantContextSection>

            <AssistantContextSection
              title={assistantContextCountTitle(value().references.length, text("Reference"), text("References"))}
              action={
                <Show when={props.project.permission !== "read"}>
                  <IconButton size="xs" label={text("Add reference")} onClick={() => void addReference()}>
                    <i class="ti ti-plus" aria-hidden="true" />
                  </IconButton>
                </Show>
              }
            >
              <Show
                when={value().references.length > 0}
                fallback={<AssistantContextEmpty>{text("No Project references yet.")}</AssistantContextEmpty>}
              >
                <AssistantContextRows>
                  <For each={value().references.slice(0, CONTEXT_PREVIEW_LIMIT)}>
                    {(reference) => {
                      const label = () => reference.label || `${reference.ref.type} · ${reference.ref.id}`;
                      return (
                        <AssistantContextRow
                          icon="ti ti-link"
                          title={label()}
                          onClick={() => void openAssistantCloudReference(label(), reference.ref)}
                          menuItems={referenceMenu(reference)}
                          menuLabel={`${text("Actions for")} ${label()}`}
                        />
                      );
                    }}
                  </For>
                  <Show when={value().references.length > CONTEXT_PREVIEW_LIMIT}>
                    <AssistantContextViewAll onClick={() => void openReferences(value().references)} />
                  </Show>
                </AssistantContextRows>
              </Show>
            </AssistantContextSection>
          </>
        )}
      </Show>
    </div>
  );

  const lightboxView = () => (
    <Show when={lightbox()}>
      {(state) => (
        <Lightbox
          items={state().items}
          index={state().index}
          onIndexChange={(index) => setLightbox({ ...state(), index })}
          onClose={() => setLightbox(null)}
        />
      )}
    </Show>
  );
  const chatTotal = () => chats.pages()[0]?.total ?? chatItems().length;
  const settings = () => {
    const project = props.project;
    void projectSettings(locale(), ({ openAssistantProjectSettingsDialog }) => openAssistantProjectSettingsDialog(project, live));
  };
  // A chat of the Project opens its settings from its row, in v1's form of the view (the side panel) and in v2's.
  const editChat = (chat: AiConversation) => props.editChat(chat);
  const parts = {
    props,
    editChat,
    text,
    copy,
    chatTotal,
    context,
    contextFiles,
    chats,
    chatItems,
    searchChats,
    openConversation,
    settings,
    setContextPanel,
    contextPanel,
    uploadFiles,
    addFiles: () => addFiles(),
    contextSections,
    lightboxView,
  };
  if (props.v2) return props.v2(parts);

  return (
    <ScrollArea class="min-h-0 flex-1 p-[var(--ui-space-section)]">
      <div class="mx-auto grid min-h-full w-full max-w-[88rem] gap-8 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
        <main class="flex min-h-[36rem] min-w-0 flex-col">
          <header class="flex min-w-0 items-start gap-4">
            <div class="min-w-0">
              <p class="text-xs text-dimmed">{text("Project")}</p>
              <h1 class="truncate text-xl font-semibold text-primary">{props.project.name}</h1>
              <Show when={props.project.description}>
                <p class="mt-1 line-clamp-2 text-sm text-secondary">{props.project.description}</p>
              </Show>
            </div>
          </header>

          <div class="mx-auto mt-auto flex w-full max-w-4xl flex-col gap-3 pt-16">
            <section class="assistant-project-chats flex min-h-0 flex-col gap-2" aria-labelledby="project-chats-heading">
              <header class="flex min-h-8 items-center justify-between gap-3 px-1">
                <div class="flex min-w-0 items-baseline gap-2">
                  <h2 id="project-chats-heading" class="text-xs font-medium text-dimmed">
                    {text("Recent chats")}
                  </h2>
                  <span class="text-xs tabular-nums text-dimmed">{chats.pages()[0]?.total ?? chatItems().length}</span>
                </div>
                <IconButton
                  size="xs"
                  variant="subtle"
                  label={copy().searchChatsIn({ project: props.project.name })}
                  onClick={() => void searchChats()}
                >
                  <i class="ti ti-search" aria-hidden="true" />
                </IconButton>
              </header>
              <Show when={chats.error()}>
                {(error) => (
                  <InlineGuidance class="px-2" tone="danger" icon="ti ti-alert-circle" role="alert">
                    {error().message}
                  </InlineGuidance>
                )}
              </Show>
              <ScrollArea
                ref={chatListViewport}
                class="assistant-project-chats-scroll max-h-40"
                aria-busy={chats.loading() || chats.refreshing() || chats.loadingMore()}
                scrollPreserveKey="assistant-project-chats"
              >
                <div class="flex flex-col gap-0.5">
                  <For each={chatItems()}>
                    {(chat: AiConversation) => (
                      <div class="k2b-progressive-row flex min-w-0 items-center gap-1 rounded-lg transition-colors hover:bg-[var(--ui-surface-subtle)] focus-within:bg-[var(--ui-surface-subtle)]">
                        <Link
                          href={assistantConversationHref("/app/assistant", chat.id)}
                          class="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 focus-visible:outline focus-visible:outline-2"
                          scroll="manual"
                          onNavigate={(nav) => openConversation(chat.id, nav)}
                        >
                          <i class="ti ti-message-circle shrink-0 text-dimmed" aria-hidden="true" />
                          <span class="min-w-0 flex-1 truncate text-sm text-primary">{chat.title}</span>
                          <Format.RelativeTime class="shrink-0 text-xs text-dimmed" value={chat.updatedAt} />
                        </Link>
                        <IconButton
                          class="k2b-progressive-action mr-1"
                          size="xs"
                          variant="subtle"
                          label={copy().editNamed({ name: chat.title })}
                          onClick={() => editChat(chat)}
                        >
                          <i class="ti ti-settings" aria-hidden="true" />
                        </IconButton>
                      </div>
                    )}
                  </For>
                </div>
                <Show when={!chats.error() && chatItems().length === 0}>
                  <p class="px-2 py-3 text-sm text-dimmed">{text("No Project chats yet.")}</p>
                </Show>
                <div ref={loadMoreSentinel} class="flex min-h-4 items-center justify-center">
                  <Show when={chats.loading() || chats.refreshing() || chats.loadingMore()}>
                    <InlineGuidance loading>{text("Loading chats…")}</InlineGuidance>
                  </Show>
                </div>
              </ScrollArea>
            </section>

            <div class="mx-auto w-full max-w-3xl shrink-0">{props.composer}</div>
          </div>
        </main>

        <aside
          ref={setContextPanel}
          class="min-h-0 rounded-[var(--ui-radius-surface)] bg-[var(--ui-surface-subtle)] p-4 lg:sticky lg:top-[var(--ui-space-section)]"
          aria-label={text("Project context")}
        >
          <Show when={props.project.permission !== "read"}>
            {/* Files dropped on the Project context become Project files; elsewhere on the page they attach to the message. */}
            <FileDropTarget for={contextPanel()} label={text("Drop to add to the Project")} onDrop={(files) => void uploadFiles(files)} />
          </Show>
          {contextSections()}
        </aside>
      </div>
      {lightboxView()}
    </ScrollArea>
  );
}
