import type { LinkNavigateEvent } from "@k2b/ssr/nav";
import { text } from "@k2b/stdlib";
import { mutation } from "@k2b/stdlib/solid";
import { fileKindLabel, lightboxRenderers, useLocale } from "@k2b/ui";
import {
  Avatar,
  Button,
  Canvas,
  Dialog,
  Empty,
  Field,
  Illustration,
  Inline,
  Input,
  Lightbox,
  List,
  Menu,
  type MenuEntry,
  Pane,
  RecordHead,
  Row,
  Section,
  Text,
  useToast,
} from "@k2b/ui/v2";
import { createSignal, For, type JSX, onCleanup, Show } from "solid-js";
import { apiClient } from "../../api/client";
import type { BaseSummary, EditorInfo, FileEntry, FileVersion } from "../../contracts";
import { isMarkdown } from "../../document-assets";
import { editableExtension } from "../../documents";
import { useBrowserMessages } from "../browser-messages";
import { fileLightboxItem } from "../file-lightbox";
import { apiFailure } from "../file-preview";
import { useFilesMessages } from "../messages";
import { NewsRow } from "../start/news-row.port";
import { useStartMessages } from "../start/start-messages";
import { activityUrl, editorUrl } from "../urls";
import { entrySign, pictureOf } from "../v2/entry-sign";
import { DetailPreview } from "./detail-preview.port";
import { useFolderActionMessages } from "./folder-action-messages";
import type { FolderActions } from "./folder-actions";
import type { FilesFolderProps } from "./folder-model";

type OpenFile = Extract<NonNullable<FilesFolderProps["file"]>, { gone: false }>;

/** Versions a file's detail lists; "Alle" shows the rest in place. */
const VERSIONS_SHOWN = 3;

/**
 * A file open beside its folder (cloud-dev/files-v2-mockup v4, image 02): its sign, name and facts, "Öffnen" as the one
 * filled deed (its editor for a Markdown or office document, else the large view), Teilen and Herunterladen; under it
 * the preview, its versions and what happened to it lately. On the phone it is a page of its own with the way back to
 * its folder. The row's menu ("…") holds the rest of its deeds.
 */
export function FileDetail(props: {
  base: BaseSummary;
  file: OpenFile;
  editor: EditorInfo | null;
  /** The folder's address, where Close and the way back lead. */
  folderHref: string;
  /** The files of the folder the large view steps through. */
  siblings: readonly FileEntry[];
  /** Who the storage belongs to, in the words of the folder's side. */
  holder: string;
  time: (iso: string) => string;
  newsTime: (iso: string) => string;
  menu: MenuEntry[];
  actions: FolderActions;
  onFavorite: (entry: FileEntry, favorite: boolean) => Promise<boolean>;
  /** Something changed the file (a version came back): the page reads it again. */
  onChanged: () => void;
}) {
  const a = useFolderActionMessages();
  const b = useBrowserMessages();
  const s = useStartMessages();
  const locale = useLocale();
  const entry = () => props.file.entry;
  const bytes = (value: number) => text.pprintBytes(value, { mode: "si", locale: locale() });
  const sign = () => entrySign(entry());
  const editable = () => isMarkdown(entry().name) || (Boolean(props.editor) && Boolean(editableExtension(entry().name)));
  const readOnly = () => entry().actions?.write === false;
  const [favorite, setFavorite] = createSignal(props.file.favorite);
  const [viewing, setViewing] = createSignal<number | null>(null);
  const picture = () => pictureOf(props.base.id, entry(), "large");

  // the large view steps through the folder's files from this one
  const files = () => {
    const all = props.siblings.filter((item) => !item.directory);
    return all.some((item) => item.path === entry().path) ? all : [entry()];
  };
  const lightboxItems = () =>
    files().map((item) =>
      fileLightboxItem(
        props.base.id,
        item,
        {
          onDownload: (file) => void props.actions.download([file]),
          onShare: item.actions?.share === false ? undefined : (file) => props.actions.share([file]),
        },
        {
          open: b().open,
          openReadOnly: b().openReadOnly,
          openInTab: b().openInTab,
          copyText: b().copyText,
          copied: b().copiedText,
          share: b().shareSelection,
          failed: b().previewFailed,
        },
        locale(),
      ),
    );
  const enlarge = () =>
    setViewing(
      Math.max(
        0,
        files().findIndex((item) => item.path === entry().path),
      ),
    );
  /** The editor lives on another page with another shell: its link loads the document instead of swapping. */
  const fallback = (event: LinkNavigateEvent) => event.fallback();

  const facts = () => {
    const author = entry().facts?.author;
    const links = entry().facts?.links ?? 0;
    return [
      {
        label: a().changed,
        value: (
          <Inline>
            <Show when={author}>{(person) => <Avatar name={person().name} />}</Show>
            {props.time(entry().modified)}
          </Inline>
        ),
      },
      { label: a().sharing, value: links > 0 ? `${props.holder} + ${a().linkCount(links)}` : props.holder },
    ];
  };

  return (
    <Pane
      detail
      headScrolls
      label={entry().name}
      back={{ label: a().backToFolder, href: props.folderHref }}
      head={
        <RecordHead
          name={entry().name}
          mark={{ icon: sign().icon, color: sign().color, image: pictureOf(props.base.id, entry(), "small") }}
          meta={[fileKindLabel({ name: entry().name }, locale()), bytes(entry().size), readOnly() ? a().readOnly : ""]
            .filter(Boolean)
            .join(" · ")}
          facts={facts()}
          deeds={
            <>
              <Show
                when={editable()}
                fallback={
                  <Button variant="primary" icon="eye" onClick={enlarge}>
                    {a().openIt}
                  </Button>
                }
              >
                <Button variant="primary" icon="eye" href={editorUrl(props.base.id, entry().path)} onNavigate={fallback}>
                  {readOnly() ? a().openReadOnly : a().openIt}
                </Button>
              </Show>
              <Show when={entry().actions?.share !== false}>
                <Button icon="share" onClick={() => props.actions.share([entry()])}>
                  {a().share}
                </Button>
              </Show>
              <Button icon="download" onClick={() => void props.actions.download([entry()])}>
                {a().download}
              </Button>
            </>
          }
          actions={
            <>
              <Button
                variant="ghost"
                icon={favorite() ? "star-filled" : "star"}
                label={favorite() ? a().unfavorite : a().favorite}
                pressed={favorite()}
                onClick={() => {
                  const next = !favorite();
                  setFavorite(next);
                  void props.onFavorite(entry(), next).then((done) => done || setFavorite(!next));
                }}
              />
              <Menu variant="ghost" label={a().more} items={props.menu} />
              <Button variant="ghost" icon="x" label={a().close} href={props.folderHref} closes />
            </>
          }
        />
      }
    >
      <Section title={a().preview} level={3}>
        <Show when={picture()} fallback={<Text muted>{a().previewFailed}</Text>}>
          {(src) => (
            <Canvas label={a().enlarge}>
              <DetailPreview src={src()} label={a().enlarge} onOpen={enlarge} />
            </Canvas>
          )}
        </Show>
      </Section>
      <Versions base={props.base} entry={entry()} versions={props.file.versions} time={props.time} onChanged={props.onChanged} />
      <Section
        title={a().history}
        level={3}
        actions={[
          {
            label: a().historyAll,
            href: activityUrl({ baseId: props.base.id, path: entry().path, scope: "item" }),
            onNavigate: fallback,
          },
        ]}
      >
        <Show when={props.file.history} fallback={<Text muted>{a().historyFailed}</Text>}>
          {(history) => (
            <Show when={history().length > 0} fallback={<Text muted>{a().noHistory}</Text>}>
              {/* the lines of what happened are the start page's own markup (a port), drawn as there */}
              <Canvas label={a().history}>
                <ul class="fz-feed">
                  <For each={history()}>{(item) => <NewsRow item={item} t={s()} time={props.newsTime(item.time)} />}</For>
                </ul>
              </Canvas>
            </Show>
          )}
        </Show>
      </Section>
      <Show when={viewing() !== null}>
        <Lightbox
          items={lightboxItems()}
          index={viewing()!}
          onIndexChange={setViewing}
          onClose={() => setViewing(null)}
          renderers={lightboxRenderers}
        />
      </Show>
    </Pane>
  );
}

/** A file the address names that is not there (moved, renamed, deleted) or may not be read: its history knows more. */
export function FileGone(props: { base: BaseSummary; path: string; folderHref: string }) {
  const a = useFolderActionMessages();
  const name = () => props.path.split("/").at(-1) ?? props.path;
  return (
    <Pane detail label={name()} back={{ label: a().backToFolder, href: props.folderHref }}>
      <Empty
        illustration={<Illustration name="search" />}
        title={a().fileGone}
        text={a().fileGoneText}
        action={{
          label: a().inHistory,
          icon: "history",
          href: activityUrl({ baseId: props.base.id, q: name() }),
          onNavigate: (event: LinkNavigateEvent) => event.fallback(),
        }}
        secondary={{ label: a().backToFolder, href: props.folderHref }}
      />
    </Pane>
  );
}

/**
 * A file's versions, newest first, the current one marked: each downloads, comes back in place or as a copy, or takes a
 * comment; where the storage keeps none, it says so.
 */
function Versions(props: {
  base: BaseSummary;
  entry: FileEntry;
  versions: OpenFile["versions"];
  time: (iso: string) => string;
  onChanged: () => void;
}) {
  const a = useFolderActionMessages();
  const b = useBrowserMessages();
  const t = useFilesMessages();
  const toast = useToast();
  const locale = useLocale();
  const [all, setAll] = createSignal(false);
  const [asking, setAsking] = createSignal<{ version: FileVersion; kind: "comment" | "copy" } | null>(null);
  const bytes = (value: number) => text.pprintBytes(value, { mode: "si", locale: locale() });
  const list = () => (Array.isArray(props.versions) ? props.versions : []);
  const shown = () => (all() ? list() : list().slice(0, VERSIONS_SHOWN));
  const param = () => ({ baseId: props.base.id });

  const run = async (work: () => Promise<void>, done: string) => {
    try {
      await work();
      toast(done, { status: "ok" });
      props.onChanged();
    } catch (error) {
      toast(error instanceof Error && error.message ? error.message : t().unavailable, { status: "bad" });
    }
  };
  const download = (version: FileVersion) =>
    run(async () => {
      const response = await apiClient.bases[":baseId"].versions.download.$post({
        param: param(),
        json: { path: props.entry.path, id: version.id },
      });
      if (!response.ok) await apiFailure(response, t().downloadFailed);
      const lease = await response.json();
      const link = document.createElement("a");
      link.href = lease.url;
      link.download = props.entry.name;
      link.rel = "noreferrer";
      document.body.append(link);
      link.click();
      link.remove();
    }, b().downloadVersion);
  const restore = (version: FileVersion) =>
    run(async () => {
      // an in-place restore needs the revision the person saw; a storage without revisions restores as a copy
      if (!props.entry.revision) throw new Error(a().versionsFailed);
      const response = await apiClient.bases[":baseId"].versions.restore.$post({
        param: param(),
        json: { path: props.entry.path, id: version.id, expectedRevision: props.entry.revision },
      });
      if (!response.ok) await apiFailure(response, t().unavailable);
    }, b().versionRestored);
  const menu = (version: FileVersion): MenuEntry[] => [
    { label: b().downloadVersion, icon: "download", onClick: () => void download(version) },
    ...(props.entry.actions?.write !== false
      ? [
          ...(props.entry.revision ? [{ label: b().restoreVersion, icon: "restore", onClick: () => void restore(version) }] : []),
          { label: b().restoreVersionAs, icon: "copy", onClick: () => setAsking({ version, kind: "copy" }) },
          { label: b().commentVersion, icon: "message", onClick: () => setAsking({ version, kind: "comment" }) },
        ]
      : []),
  ];

  return (
    <Section
      title={a().versions}
      level={3}
      count={Array.isArray(props.versions) ? props.versions.length + 1 : undefined}
      actions={list().length > VERSIONS_SHOWN && !all() ? [{ label: a().versionsAll, onClick: () => setAll(true) }] : undefined}
    >
      <Show
        when={Array.isArray(props.versions)}
        fallback={<Text muted>{props.versions === "off" ? a().versionsOff : a().versionsFailed}</Text>}
      >
        <List label={a().versions}>
          <Row
            avatar={props.entry.facts?.author ? { name: props.entry.facts.author.name } : undefined}
            icon={props.entry.facts?.author ? undefined : "file"}
            lines={[props.time(props.entry.modified)]}
            meta={a().current}
            end={<Text muted>{bytes(props.entry.size)}</Text>}
          />
          <For each={shown()}>
            {(version) => (
              <Row
                icon="history"
                lines={[version.comment ? `${props.time(version.created)} · „${version.comment}“` : props.time(version.created)]}
                end={
                  <Inline>
                    <Text muted>{bytes(version.size)}</Text>
                    <Menu variant="ghost" label={b().versionLabel(props.time(version.created))} items={menu(version)} />
                  </Inline>
                }
              />
            )}
          </For>
        </List>
        <Show when={list().length === 0}>
          <Text muted type="meta">
            {a().noVersions}
          </Text>
        </Show>
      </Show>
      <Show when={asking()}>
        {(asked) => (
          <VersionDialog
            base={props.base}
            entry={props.entry}
            version={asked().version}
            kind={asked().kind}
            onClose={(changed) => {
              setAsking(null);
              if (changed) props.onChanged();
            }}
          />
        )}
      </Show>
    </Section>
  );
}

/** A version's comment, or the name of the copy it comes back as; a failure stays in the dialog. */
function VersionDialog(props: {
  base: BaseSummary;
  entry: FileEntry;
  version: FileVersion;
  kind: "comment" | "copy";
  onClose: (changed: boolean) => void;
}): JSX.Element {
  const a = useFolderActionMessages();
  const b = useBrowserMessages();
  const t = useFilesMessages();
  const toast = useToast();
  const suggested = () => {
    const dot = props.entry.name.lastIndexOf(".");
    const word = b().versions.toLowerCase();
    return dot > 0 ? `${props.entry.name.slice(0, dot)} (${word})${props.entry.name.slice(dot)}` : `${props.entry.name} (${word})`;
  };
  const [value, setValue] = createSignal(props.kind === "comment" ? (props.version.comment ?? "") : suggested());
  const saving = mutation.create({
    mutation: async (chosen: string) => {
      const param = { baseId: props.base.id };
      const response =
        props.kind === "comment"
          ? await apiClient.bases[":baseId"].versions.comment.$post({
              param,
              json: { path: props.entry.path, id: props.version.id, comment: chosen },
            })
          : await apiClient.bases[":baseId"].versions["restore-as"].$post({
              param,
              json: { path: props.entry.path, id: props.version.id, name: chosen },
            });
      if (!response.ok) await apiFailure(response, t().unavailable);
    },
  });
  onCleanup(saving.abort);
  const submit = async () => {
    const chosen = value().trim();
    if ((props.kind === "copy" && !chosen) || saving.loading()) return;
    if ((await saving.mutate(chosen)) !== "success") return;
    toast(props.kind === "comment" ? b().versionCommented : b().versionRestored, { status: "ok" });
    props.onClose(true);
  };
  return (
    <Dialog
      title={props.kind === "comment" ? b().commentVersion : b().restoreVersionAs}
      mark={{ icon: props.kind === "comment" ? "message" : "copy" }}
      meta={props.entry.name}
      open
      onOpenChange={(open) => !open && !saving.loading() && props.onClose(false)}
      dismissible={!saving.loading()}
      foot={
        <>
          <Button disabled={saving.loading()} onClick={() => props.onClose(false)}>
            {b().cancel}
          </Button>
          <Button
            variant="primary"
            mutation={saving}
            failed={false}
            disabled={props.kind === "copy" && !value().trim()}
            action={() => void submit()}
          >
            {props.kind === "comment" ? a().save : b().restoreVersionAs}
          </Button>
        </>
      }
    >
      <Field
        name="value"
        label={props.kind === "comment" ? b().versionComment : b().restoreAsName}
        error={saving.error()?.message || undefined}
      >
        <Input
          value={value()}
          onInput={setValue}
          autofocus
          autocomplete="off"
          multiline={props.kind === "comment"}
          rows={props.kind === "comment" ? 3 : undefined}
          maxLength={props.kind === "comment" ? 2000 : 255}
        />
      </Field>
    </Dialog>
  );
}
