import type { AiProjectFile } from "@k2b/cloud/ai";
import { type CloudAiPresentedResource, CloudAiPresentedResourceSchema } from "@k2b/cloud/ai/browser";
import { createSmallViewer, SAVE_FILES_ICON, type SaveFileSource, saveFiles, saveFilesLabel } from "@k2b/cloud/browser/files";
import {
  type CapabilityCatalogClientResult,
  type CapabilityClientResult,
  invokeCapability,
  listCapabilityCatalog,
} from "@k2b/cloud/capabilities";
import { type CloudResourceRef, cloudResourceRefAppId, resolveCapabilityResourceReader } from "@k2b/cloud/contracts";
import { downloadFileFromContent } from "@k2b/stdlib/browser";
import {
  DetailPanel,
  type DetailPanelActionSecondary,
  type DropdownItem,
  FileBrowserPanel,
  type FileSource,
  type FileTreeEntry,
  type FileViewContent,
  formatFileViewSize,
  getFileViewPreviewKind,
  MarkdownView,
  Placeholder,
  prompts,
  ScrollArea,
} from "@k2b/ui";
import type { LightboxItem } from "@k2b/ui/v2";
import { For, type JSX, Show } from "solid-js";
import { z } from "zod";
import { assistantBrowserCopy, assistantBrowserText, useAssistantText } from "./ui-copy";

export type AssistantContextScope = "chat" | "project";

export type AssistantContextFile = {
  id: string;
  path: string;
  mediaType: string;
  size: number;
  dictationRecordedAt?: string;
  displayName?: string;
  scope: AssistantContextScope;
  source: FileSource;
};

export const isAssistantContextImage = (file: AssistantContextFile): boolean => file.mediaType.startsWith("image/");

export const assistantContextCountTitle = (count: number, singular: string, plural: string): string =>
  count > 0 ? `${count} ${count === 1 ? singular : plural}` : plural;

export function AssistantContextSection(props: { title: string; identity?: boolean; action?: JSX.Element; children: JSX.Element }) {
  return (
    <section class="flex flex-col gap-2">
      <Show when={props.title}>
        <div class="flex min-h-7 items-center justify-between gap-2">
          <h2
            class={
              props.identity
                ? "min-w-0 flex-1 text-sm font-semibold text-[var(--ui-app-accent-text)]"
                : "min-w-0 flex-1 text-xs font-medium text-secondary"
            }
          >
            {props.title}
          </h2>
          {props.action}
        </div>
      </Show>
      {props.children}
    </section>
  );
}

export function AssistantContextRow(props: {
  icon?: string;
  title: string;
  description?: string;
  scope?: AssistantContextScope;
  showScope?: boolean;
  onClick?: () => void;
  menuItems?: readonly DropdownItem[];
  menuLabel?: string;
  secondaryAction?: DetailPanelActionSecondary;
  trailing?: JSX.Element;
}) {
  const text = useAssistantText();
  const leading = () =>
    props.icon ? (
      <i
        class={props.icon}
        style={{ width: "1rem", height: "1rem", "font-size": "1rem", "line-height": "1rem", "flex-shrink": 0 }}
        aria-hidden="true"
      />
    ) : undefined;
  const trailing = () => (
    <>
      <Show when={props.showScope && props.scope === "project"}>
        <span class="shrink-0 rounded-full bg-[var(--ui-surface)] px-1.5 py-0.5 text-[0.625rem] text-dimmed">{text("Project")}</span>
      </Show>
      {props.trailing}
    </>
  );
  return props.onClick && props.menuItems?.length ? (
    <DetailPanel.Action
      class="assistant-context-action"
      title={props.title}
      description={props.description}
      leading={leading()}
      trailing={trailing()}
      onClick={props.onClick}
      secondaryAction={props.secondaryAction}
      menuItems={props.menuItems}
      menuLabel={props.menuLabel ?? `${text("Actions for")} ${props.title}`}
    />
  ) : props.onClick ? (
    <DetailPanel.Action
      class="assistant-context-action"
      title={props.title}
      description={props.description}
      leading={leading()}
      trailing={trailing()}
      onClick={props.onClick}
      secondaryAction={props.secondaryAction}
    />
  ) : (
    <div class="k2b-detail-panel__action assistant-context-action min-w-0">
      <span class="k2b-button__label">
        <Show when={leading()}>{(value) => <span class="k2b-detail-panel__action-leading">{value()}</span>}</Show>
        <span class="k2b-detail-panel__action-copy">
          <span class="k2b-detail-panel__action-title">{props.title}</span>
          <Show when={props.description}>
            <span class="k2b-detail-panel__action-description">{props.description}</span>
          </Show>
        </span>
        <span class="k2b-detail-panel__action-trailing">{trailing()}</span>
      </span>
    </div>
  );
}

const normalizedMarkdownTitle = (value: string) => value.trim().replace(/\s+/gu, " ").toLocaleLowerCase();

export const assistantMarkdownBody = (title: string, markdown: string): string => {
  const lines = markdown.split(/\r?\n/u);
  const headingIndex = lines.findIndex((line) => line.trim().length > 0);
  if (headingIndex < 0) return markdown;
  const heading = lines[headingIndex]?.match(/^\s*#\s+(.+?)\s*$/u);
  if (!heading) return markdown;
  const headingTitle = heading[1]?.replace(/\s+#+\s*$/u, "") ?? "";
  if (normalizedMarkdownTitle(headingTitle) !== normalizedMarkdownTitle(title)) return markdown;
  return lines
    .slice(headingIndex + 1)
    .join("\n")
    .replace(/^(?:\s*\n)+/u, "");
};

// The scroll area reaches into the dialog's inset by a table's bleed, so a
// Markdown table neither scrolls sideways nor loses its outer line ends.
export const openAssistantMarkdown = (title: string, markdown: string, icon = "ti ti-file-description") =>
  prompts.dialog<void>(
    () => (
      <ScrollArea class="-mx-2 max-h-[70vh] px-2">
        <MarkdownView markdown={assistantMarkdownBody(title, markdown)} headingScale="compact" />
      </ScrollArea>
    ),
    { title, icon, size: "large" },
  );

export const openAssistantKnowledgeSearch = async (items: readonly { id: string; title: string; content: string }[]) => {
  const text = assistantBrowserText;
  const selected = await prompts.search<{ title: string; content: string }>(
    ({ query }) => {
      const normalized = query.trim().toLocaleLowerCase();
      return items
        .filter(
          (item) =>
            !normalized || item.title.toLocaleLowerCase().includes(normalized) || item.content.toLocaleLowerCase().includes(normalized),
        )
        .map((item) => ({ id: item.id, value: { title: item.title, content: item.content }, label: item.title, icon: "ti ti-bulb" }));
    },
    {
      title: text("Project knowledge"),
      icon: "ti ti-bulb",
      placeholder: text("Search Project knowledge…"),
      minQueryLength: 0,
      noResultsText: text("No matching knowledge."),
      size: "small",
    },
  );
  if (selected?.value) await openAssistantMarkdown(selected.value.title, selected.value.content, "ti ti-bulb");
};

export const confirmOpenAssistantLink = async (title: string, href: string) => {
  const text = assistantBrowserText;
  let destination: URL;
  try {
    destination = new URL(href, window.location.href);
  } catch {
    return;
  }
  const confirmed = await prompts.confirm(assistantBrowserCopy().openExternalLink({ title, host: destination.host || "Cloud" }), {
    title: text("Open link"),
    confirmText: text("Open in new tab"),
  });
  if (confirmed) window.open(destination.href, "_blank", "noopener,noreferrer");
};

export type ResolvedAssistantCloudResource = {
  ref: CloudResourceRef;
  /** The resource type's title, such as "Mailbox". */
  title: string;
  icon: string;
  href?: string;
  /** The resource's own name from its reader view, such as "info@example.test", when the reader returns one. */
  name?: string;
  /** Its type is declared as a possible Code owner by its app. */
  canOwnCode?: boolean;
  presentation?: CloudAiPresentedResource;
};

const ReaderViewTitleSchema = z.object({ view: z.object({ title: z.string().min(1) }) });

type AssistantCloudResourceDependencies = {
  listCatalog(input: { cursor?: string; limit?: number; signal?: AbortSignal }): Promise<CapabilityCatalogClientResult>;
  invoke(input: {
    appId: string;
    capabilityId: string;
    kind: "query";
    input: { id: string };
    signal?: AbortSignal;
  }): Promise<CapabilityClientResult<unknown>>;
};

const assistantCloudResourceDependencies: AssistantCloudResourceDependencies = {
  listCatalog: listCapabilityCatalog,
  invoke: invokeCapability,
};

export const resolveAssistantCloudResource = async (
  ref: CloudResourceRef,
  dependencies: AssistantCloudResourceDependencies = assistantCloudResourceDependencies,
  signal?: AbortSignal,
): Promise<ResolvedAssistantCloudResource> => {
  const appId = cloudResourceRefAppId(ref);
  let cursor: string | undefined;
  do {
    signal?.throwIfAborted();
    const catalog = await dependencies.listCatalog({ cursor, limit: 25, ...(signal ? { signal } : {}) });
    if (!catalog.ok) throw new Error(catalog.error.message);
    const app = catalog.data.apps.find((candidate) => candidate.appId === appId);
    if (app) {
      const reader = resolveCapabilityResourceReader(app.manifest, ref);
      if (!reader) throw new Error(assistantBrowserText("This Cloud resource has no reader."));
      const result = await dependencies.invoke({
        appId,
        capabilityId: reader.localId,
        kind: "query",
        input: { id: ref.id },
        ...(signal ? { signal } : {}),
      });
      if (!result.ok) throw new Error(result.error.message);
      const localType = ref.type.slice(appId.length + 1);
      const resourceType = app.manifest.types.find((candidate) => candidate.localId === localType);
      const own = result.data.refs?.find((entry) => entry.type === ref.type && entry.id === ref.id);
      const presentation = CloudAiPresentedResourceSchema.safeParse({
        ...own,
        href: result.data.links?.find((link) => link.rel === "open")?.href,
        frameHref: result.data.links?.find((link) => link.rel === "frame")?.href,
      });
      return {
        ref,
        ...(presentation.success ? { presentation: presentation.data } : {}),
        title: resourceType?.title ?? app.appName,
        icon: resourceType?.icon ?? app.appIcon,
        href: result.data.links?.find((link) => link.rel === "open")?.href,
        name: ReaderViewTitleSchema.safeParse(result.data.data).data?.view.title,
        canOwnCode: app.manifest.code?.owners.includes(localType) ?? false,
      };
    }
    cursor = catalog.data.page.hasMore ? catalog.data.page.nextCursor : undefined;
  } while (cursor);
  throw new Error(assistantBrowserText("The application for this reference is unavailable."));
};

export const openAssistantCloudReference = async (title: string, ref: CloudResourceRef) => {
  try {
    const resource = await resolveAssistantCloudResource(ref);
    return resource.href
      ? confirmOpenAssistantLink(title, resource.href)
      : void prompts.error(assistantBrowserText("This Cloud resource has no open link."), {
          title: assistantBrowserText("Could not open reference"),
        });
  } catch (error) {
    return void prompts.error(error instanceof Error ? error.message : assistantBrowserText("The Cloud resource could not be resolved."), {
      title: assistantBrowserText("Could not open reference"),
    });
  }
};

const virtualPath = (file: AssistantContextFile): string =>
  `/${assistantBrowserText(file.dictationRecordedAt ? "Voice inputs" : file.scope === "project" ? "Project" : "Chat")}/${file.path.replace(/^\/+/, "")}`;

export const assistantContextFileSource = (files: readonly AssistantContextFile[]): FileSource => ({
  previewPreferencesKey: "assistant.csv-preview",
  async list(): Promise<FileTreeEntry[]> {
    return files.map((file) => ({
      path: virtualPath(file),
      mediaType: file.mediaType,
      size: file.size,
      badge: file.dictationRecordedAt ? undefined : file.scope,
      displayName: file.displayName,
      icon: file.dictationRecordedAt ? "ti-microphone" : undefined,
    }));
  },
  async read(path: string): Promise<FileViewContent> {
    const file = files.find((candidate) => virtualPath(candidate) === path);
    if (!file) throw new Error(assistantBrowserText("File is no longer available."));
    return file.source.read(file.path);
  },
  downloadHref(path) {
    const file = files.find((candidate) => virtualPath(candidate) === path);
    return file ? (file.source.downloadHref?.(file.path) ?? null) : null;
  },
  isReadOnly: () => true,
});

export const assistantProjectFileSource = (projectId: string, files: () => readonly AiProjectFile[]): FileSource => ({
  async list() {
    return files().map((file) => ({ path: file.path, mediaType: file.mediaType, size: file.size, updatedAt: file.updatedAt }));
  },
  async read(path) {
    const file = files().find((candidate) => candidate.path === path);
    if (!file) throw new Error(assistantBrowserText("Project file is no longer available."));
    const response = await fetch(`/api/ai/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(file.id)}`);
    if (!response.ok) throw new Error(assistantBrowserText("Project file could not be loaded."));
    const payload = (await response.json()) as { content: string; encoding: "base64"; file: { mediaType: string } };
    return { content: payload.content, encoding: payload.encoding, mediaType: payload.file.mediaType };
  },
  isReadOnly: () => true,
});

/**
 * What "Save to Files" reads: the download route when the source has one, otherwise the file's content, which `loaded`
 * passes when the page already holds it.
 */
const contextSaveSource = async (file: AssistantContextFile, loaded?: FileViewContent): Promise<SaveFileSource> => {
  const name = file.path.replace(/^.*\//u, "") || "download";
  const href = file.source.downloadHref?.(file.path);
  if (href) return { name, content: href, mediaType: file.mediaType, size: file.size };
  const content = loaded ?? (await file.source.read(file.path));
  const bytes =
    content.encoding === "utf8"
      ? new TextEncoder().encode(content.content)
      : Uint8Array.from(atob(content.content), (character) => character.charCodeAt(0));
  return { name, content: new Blob([bytes], { type: content.mediaType || file.mediaType }) };
};

/** Saves a copy of a chat or project file into an app that stores files, such as Files. */
export const saveAssistantContextFile = async (file: AssistantContextFile, loaded?: FileViewContent): Promise<void> => {
  await saveFiles([await contextSaveSource(file, loaded)]);
};

export const downloadAssistantContextFile = async (file: AssistantContextFile): Promise<void> => {
  const name = file.path.replace(/^.*\//u, "") || "download";
  const href = file.source.downloadHref?.(file.path);
  if (href) {
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = name;
    anchor.click();
    return;
  }
  const content = await file.source.read(file.path);
  const bytes =
    content.encoding === "utf8"
      ? new TextEncoder().encode(content.content)
      : Uint8Array.from(atob(content.content), (character) => character.charCodeAt(0));
  downloadFileFromContent(bytes, name, content.mediaType || file.mediaType || "application/octet-stream");
};

export const openAssistantContextFiles = (files: readonly AssistantContextFile[], selected?: AssistantContextFile) =>
  prompts.dialog<void>(
    () => (
      <div class="dialog-fixed-frame min-h-0 overflow-hidden">
        <FileBrowserPanel
          source={assistantContextFileSource(files)}
          preview={(entry) => {
            const file = files.find((candidate) => virtualPath(candidate) === entry.path);
            if (!file) return null;
            const item = assistantFileLightboxItem(file);
            const viewer = createSmallViewer(() => item);
            return (
              <div class="flex min-h-0 min-w-0 flex-col">
                <div class="flex items-center justify-between gap-2 px-3 py-1">
                  <span class="truncate">{item.name}</span>
                  <viewer.Expand />
                </div>
                <div class="min-h-0 flex-1">
                  <viewer.Preview />
                </div>
              </div>
            );
          }}
          readOnly
          initialPath={selected ? virtualPath(selected) : undefined}
          class="h-full min-h-0"
        />
      </div>
    ),
    { title: assistantBrowserText("Files"), icon: "ti ti-files", size: "wide" },
  );

/**
 * A chat or project file in the Lightbox. It reads the file only when it is shown: a picture as a data address, video
 * and audio from the download route, PDFs and text through the source. Save to Files and Download follow it, and
 * `open` adds the Open button where the Assistant can open the file in its workspace.
 */
export const assistantFileLightboxItem = (file: AssistantContextFile, options: { name?: string; open?: () => void } = {}): LightboxItem => {
  const href = file.source.downloadHref?.(file.path) ?? undefined;
  const kind = getFileViewPreviewKind({ path: file.path, mediaType: file.mediaType, size: file.size });
  // A file already shown is saved from what the page holds, so saving never reads it again.
  let loaded: FileViewContent | undefined;
  const read = async () => {
    loaded = await file.source.read(file.path);
    return loaded;
  };
  const dataUrl = async () => {
    const content = await read();
    return content.encoding === "base64"
      ? `data:${content.mediaType};base64,${content.content}`
      : `data:${content.mediaType};charset=utf-8,${encodeURIComponent(content.content)}`;
  };
  const media = kind === "video" || kind === "audio";
  // Tables need the original bytes for workbook parsing and character set detection.
  const table = kind === "delimited-text" || /\.xlsx$/i.test(file.path);
  return {
    name: options.name ?? file.displayName ?? file.path.replace(/^.*\//u, ""),
    meta: formatFileViewSize(file.size),
    file: { path: file.path, mediaType: file.mediaType, size: file.size },
    src: kind === "image" || (media && !href) ? dataUrl : media || table ? href : undefined,
    load: (kind && kind !== "image" && !media) || table ? read : undefined,
    downloadUrl: href,
    onDownload: href ? undefined : () => void downloadAssistantContextFile(file),
    open: options.open ? { onOpen: options.open } : undefined,
    // the server hands out a chat file only as a download, so a tab would save it instead of playing it
    newTab: media ? false : undefined,
    actions: [
      {
        label: saveFilesLabel(document.documentElement.lang || "en"),
        icon: SAVE_FILES_ICON,
        onClick: () => void saveAssistantContextFile(file, loaded),
      },
    ],
  };
};

export function AssistantContextRows(props: { children: JSX.Element }) {
  return <div class="flex flex-col gap-1">{props.children}</div>;
}

export function AssistantContextViewAll(props: { onClick: () => void; count?: number }) {
  const text = useAssistantText();
  return (
    <AssistantContextRow
      icon="ti ti-eye"
      title={props.count === undefined ? text("View all") : `${text("View all")} · ${props.count}`}
      onClick={props.onClick}
    />
  );
}

export function AssistantContextEmpty(props: { text: string }) {
  return <Placeholder variant="inline" description={props.text} />;
}

export function AssistantKnowledgeRows(props: {
  items: readonly { id: string; title: string; content: string }[];
  limit?: number;
  trailing?: (item: { id: string; title: string; content: string }) => JSX.Element;
}) {
  return (
    <AssistantContextRows>
      <For each={props.items.slice(0, props.limit ?? 3)}>
        {(item) => (
          <AssistantContextRow
            icon="ti ti-bulb"
            title={item.title}
            onClick={() => void openAssistantMarkdown(item.title, item.content, "ti ti-bulb")}
            trailing={props.trailing?.(item)}
          />
        )}
      </For>
    </AssistantContextRows>
  );
}
