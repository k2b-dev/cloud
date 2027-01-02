import { saveFiles, saveFilesLabel } from "@k2b/cloud/browser/files";
import { type DateContext, dates, fileIcons } from "@k2b/stdlib";
import { fileKindLabel, formatFileViewSize, personColor, useLocale } from "@k2b/ui";
import { Button, Canvas, Failed, Menu, type MenuEntry, Popover, VirtualList, type VirtualPaging } from "@k2b/ui/v2";
import { createEffect, createSignal, For, Index, Match, on, onCleanup, onMount, Show, Switch } from "solid-js";
import type { NotebookActivityActor } from "../../../../lib/activity-actions";
import type { PresentationMode } from "../../../../lib/presentation-mode";
import type { Backlink } from "../../../../service/links";
import { describeNoteActivityEntry } from "../../../activity-messages";
import { attachmentPreviewKind, type PreviewAttachment } from "../../../lib/attachment-preview-kind";
import { buildAttachmentContentUrl, confirmAndDownload } from "../../../lib/editor/attachment-url";
import { dayAndTime, shortWhen } from "../../../lib/short-when";
import { buildNoteUrl, buildVersionsUrl } from "../../../params";
import { notebookWorkspaceMessages } from "../../messages";
import { takeHeadPresses } from "../editor/early-input";
import { NoteSymbolGlyph } from "../look/NoteLook";
import type { NoteHeadStore } from "./head-store";
import type { HeadPart } from "./note-head";

/** Activity rows before "n more": enough to see what happened lately. */
const NEWEST_ACTIVITY = 4;
/** Words read per minute for the reading time. */
const WORDS_PER_MINUTE = 200;
const WIDTHS: Record<HeadPart, number> = { change: 340, links: 340, files: 340, tasks: 360 };

type Props = {
  head: NoteHeadStore;
  /** Where the line stands: the note's surface, whose text is drawn anew while the page lives. */
  surface: () => HTMLElement | undefined;
  currentUserId: string;
  dateConfig: DateContext;
  /** Offers the version history, which the server opens for no one else. */
  canWrite: boolean;
  /** Book's links lead to the next note in Book; elsewhere a note opens as its notebook does. */
  presentationMode?: PresentationMode;
};

const Face = (props: { actor: Pick<NotebookActivityActor, "kind" | "id" | "displayName" | "avatarHash"> | null; name: string }) => (
  <Show
    when={props.actor?.kind === "user" && props.actor.id && props.actor.avatarHash ? props.actor : undefined}
    fallback={
      <span class="nb-title-face" aria-hidden="true" style={{ background: personColor(props.name) }}>
        {Array.from(props.name)[0]?.toUpperCase()}
      </span>
    }
  >
    {(actor) => (
      <img
        class="nb-title-face"
        alt=""
        src={`/api/accounts/users/${encodeURIComponent(actor().id!)}/avatar?rev=${encodeURIComponent(actor().avatarHash!)}`}
      />
    )}
  </Show>
);

/** Who changed the note last: its newest versions and activity, when it was created, its length and its size. */
const ChangePanel = (props: Props) => {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const [all, setAll] = createSignal(false);
  const activity = props.head.activity;
  const name = (actor: NotebookActivityActor | null) =>
    !actor || actor.kind === "system"
      ? t().automatic
      : actor.kind === "user" && actor.id === props.currentUserId
        ? t().you
        : actor.displayName;
  const rows = () => (all() ? activity.items() : activity.items().slice(0, NEWEST_ACTIVITY));
  const hidden = () => activity.items().length - rows().length;
  const nothing = () => activity.loaded() && !activity.failed() && !activity.hasMore() && rows().length === 0;
  const minutes = () => Math.max(1, Math.round(props.head.words() / WORDS_PER_MINUTE));
  const versions = () => (props.canWrite ? props.head.versions.shown() : null);
  return (
    <>
      <Show when={versions()?.items.length ? versions() : null}>
        {(shown) => (
          <section aria-labelledby="nb-panel-versions">
            <h3 id="nb-panel-versions">
              {t().versions}
              <span>{t().versionCount({ count: shown().total })}</span>
            </h3>
            <ul>
              {/* The panel reads them anew when it opens, with the focus on the first: a row stays the same element, or the
                  focus would fall out of the panel. */}
              <Index each={shown().items}>
                {(version) => {
                  const by = () => version().contributors[0] ?? null;
                  const names = () =>
                    version()
                      .contributors.map((person) => name(person))
                      .join(", ") || t().automatic;
                  return (
                    <li>
                      <a class="nb-event" href={buildVersionsUrl(props.head.notebookId, props.head.noteId(), version().id)}>
                        <Face actor={by()} name={by()?.displayName ?? names()} />
                        <span class="nb-nm">{names()}</span>
                        <time dateTime={version().createdAt}>{dayAndTime(version().createdAt, props.dateConfig)}</time>
                      </a>
                    </li>
                  );
                }}
              </Index>
            </ul>
          </section>
        )}
      </Show>
      <Show when={props.canWrite}>
        <a class="nb-panel-all" href={buildVersionsUrl(props.head.notebookId, props.head.noteId())}>
          <i class="ti ti-history" aria-hidden="true" />
          {t().allVersions}
        </a>
      </Show>
      <Show when={!nothing()}>
        <section aria-labelledby="nb-panel-activity" aria-busy={activity.loading()}>
          <h3 id="nb-panel-activity">{t().activity}</h3>
          <Show when={activity.failed() && !activity.loading() && rows().length === 0}>
            <Failed text={t().activityNotLoaded} onRetry={activity.retry} />
          </Show>
          <Show when={rows().length > 0}>
            {/* Opened, the list loads its older pages at its end. */}
            <VirtualList
              items={rows()}
              rowKey={(item) => item.id}
              label={t().activity}
              rowHeight={32}
              paging={all() ? activity : undefined}
              row={(item) => (
                <div class="nb-event">
                  <Face actor={item().actor} name={item().actor.displayName} />
                  <span class="nb-nm">
                    <b>{name(item().actor)}</b>
                    <span>
                      {" · "}
                      {describeNoteActivityEntry(item().action, locale())}
                      {item().occurrenceCount > 1 ? ` ${t().times({ count: item().occurrenceCount })}` : ""}
                    </span>
                  </span>
                  <time dateTime={item().lastOccurredAt}>{shortWhen(item().lastOccurredAt, props.dateConfig)}</time>
                </div>
              )}
            />
          </Show>
          <Show when={activity.failed() && activity.read() === "fresh" && !activity.loading() && rows().length > 0}>
            <p class="nb-panel-failed" role="alert">
              {t().activityLoadShort}
              <Button variant="text" icon="refresh" onClick={activity.retry}>
                {t().reload}
              </Button>
            </p>
          </Show>
          <Show when={all() || hidden() > 0 || (activity.loaded() && activity.hasMore())}>
            <button type="button" class="nb-panel-more" onClick={() => setAll((before) => !before)}>
              {all() ? t().showLess : hidden() > 0 ? t().showMore({ count: hidden() }) : t().showOlder}
            </button>
          </Show>
        </section>
      </Show>
      <p class="nb-panel-foot">
        <span>
          {t().createdOn({
            date: dates.formatDate(props.head.data().createdAt, props.dateConfig),
            name: props.head.data().noteAuthors.createdBy ? name(props.head.data().noteAuthors.createdBy) : null,
          })}
        </span>
        <span>{`${t().words({ count: props.head.words() })} · ${t().readingMinutes({ count: minutes() })}`}</span>
        <span>
          {t().sizeWithAttachments({
            text: formatFileViewSize(props.head.textBytes(), locale()),
            count: props.head.files.shown().length,
            attachments: formatFileViewSize(
              props.head.files.shown().reduce((sum, file) => sum + file.sizeBytes, 0),
              locale(),
            ),
          })}
        </span>
      </p>
    </>
  );
};

/** The notes that link here with the words around the link, then the notes this one links to. */
const LinksPanel = (props: Props) => {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const links = props.head.links;
  const Rows = (rows: { label: string; items: Backlink[]; paging?: VirtualPaging }) => (
    <Show when={rows.items.length > 0}>
      <section aria-label={rows.label}>
        <h4>{rows.label}</h4>
        <VirtualList
          items={rows.items}
          rowKey={(link) => link.noteId}
          label={rows.label}
          rowHeight="auto"
          paging={rows.paging}
          row={(link) => (
            <a class="nb-link" href={buildNoteUrl(link().notebookId, link().noteId, props.presentationMode)}>
              <span class="nb-mark" aria-hidden="true">
                <NoteSymbolGlyph icon={link().icon ?? null} fallback="ti ti-file-text" />
              </span>
              <span class="nb-lines">
                <span class="nb-nm">{link().title || t().untitled}</span>
                <Show when={link().sentence}>
                  <small>{link().sentence}</small>
                </Show>
                <Show when={link().notebookId !== props.head.notebookId}>
                  <small>{link().notebookName}</small>
                </Show>
              </span>
            </a>
          )}
        />
      </section>
    </Show>
  );
  return (
    <>
      <Rows label={t().linkedBy} items={links.here()} paging={links.pages} />
      <Rows label={t().linksTo} items={links.out()} />
      <Show when={links.outError()}>
        <Failed text={t().backlinksLoadShort} onRetry={links.retryOut} />
      </Show>
    </>
  );
};

/** The note's files: what each is, its preview, and the way to its place in the text. */
const FilesPanel = (props: Props & { close: () => void }) => {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const href = (file: PreviewAttachment) => buildAttachmentContentUrl(props.head.notebookId, file.id);
  // The viewer loads on its first use, so opening a note never waits for it.
  const open = (file: PreviewAttachment) =>
    void import("../../../lib/attachment-preview").then(
      (preview) => preview.openAttachment(props.head.notebookId, file, props.head.files.shown()),
      () => confirmAndDownload(file.filename, href(file)),
    );
  const show = (file: PreviewAttachment) => {
    props.close();
    // The panel gives the focus back first; the place in the text comes after it.
    requestAnimationFrame(() => props.head.showFile(file.id));
  };
  const menu = (file: PreviewAttachment): MenuEntry[] => [
    {
      label: t().downloadNamedAttachment({ filename: file.filename }),
      icon: "download",
      onClick: () => void confirmAndDownload(file.filename, href(file)),
    },
    {
      label: saveFilesLabel(locale(), { name: file.filename }),
      icon: "cloud-upload",
      onClick: () => void saveFiles([{ name: file.filename, content: href(file) }]),
    },
  ];
  return (
    <Show when={!props.head.files.error()} fallback={<Failed text={t().attachmentsNotLoaded} onRetry={props.head.files.retry} />}>
      <ul class="nb-panel-files">
        <For each={props.head.files.shown()}>
          {(file) => (
            <li>
              <button type="button" class="nb-file" onClick={() => open(file)}>
                <span class="nb-thumb" aria-hidden="true">
                  <Show
                    when={attachmentPreviewKind(file) === "image"}
                    fallback={<i class={`ti ${fileIcons.getFileIcon({ name: file.filename, type: "file", mimeType: file.mimeType })}`} />}
                  >
                    <img src={href(file)} alt="" loading="lazy" />
                  </Show>
                </span>
                <span class="nb-lines">
                  <span class="nb-nm">{file.filename}</span>
                  <small>
                    {`${fileKindLabel({ name: file.filename, mediaType: file.mimeType }, locale())} · ${formatFileViewSize(file.sizeBytes, locale())}`}
                  </small>
                </span>
              </button>
              <Button
                variant="ghost"
                icon="focus-centered"
                label={t().showFileInNote({ filename: file.filename })}
                onClick={() => show(file)}
              />
              <Menu label={t().attachmentActions({ filename: file.filename })} items={menu(file)} />
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
};

/** The note's tasks: a press here is a press in the text. */
const TasksPanel = (props: Props) => {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  return (
    <ul class="nb-panel-tasks">
      {/* A task keeps its row while words change, so the focus stays on it. */}
      <Index each={props.head.tasks()}>
        {(task, index) => (
          <li data-done={task().done ? "" : undefined}>
            <label>
              <input
                type="checkbox"
                checked={task().done}
                disabled={!props.head.writable()}
                onChange={(event) => {
                  props.head.toggleTask(index);
                  // The text decides: the box shows what it says now.
                  event.currentTarget.checked = task().done;
                }}
              />
              <span>{task().text || t().untitledTask}</span>
            </label>
          </li>
        )}
      </Index>
    </ul>
  );
};

/**
 * What the buttons under the title open. The buttons are markup of the text (`noteHeadHtml`): the server, the editor
 * and Book draw them, so a press is taken here, at the note's surface, whoever drew the button.
 */
export function HeadPanels(props: Props) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const [button, setButton] = createSignal<{ part: HeadPart; element: HTMLElement }>();
  const [open, setOpen] = createSignal(false);
  const partOf = (element: HTMLElement) => element.dataset.nbPart as HeadPart;
  // Another note is open now, such as after a press on one of the links.
  createEffect(on(props.head.noteId, () => setOpen(false), { defer: true }));

  onMount(() => {
    const surface = props.surface();
    if (!surface) return;
    const contents: Record<string, (value: string) => void> = {
      "data-nb-contents": props.head.toggleContents,
      "data-nb-more": props.head.toggleMore,
      "data-nb-compare": props.head.compareAgain,
      "data-nb-heading": props.head.openHeading,
      "data-nb-add-tag": props.head.addTag,
    };
    const onClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>(".nb-head button") : null;
      if (!target) return;
      // Known before the press reaches the button, so its own popover answers this very press.
      if (target.hasAttribute("data-nb-part") && button()?.element !== target) setButton({ part: partOf(target), element: target });
      for (const [name, answer] of Object.entries(contents)) if (target.hasAttribute(name)) answer(target.getAttribute(name)!);
    };
    surface.addEventListener("click", onClick, true);
    onCleanup(() => surface.removeEventListener("click", onClick, true));
    onCleanup(
      takeHeadPresses(props.head.noteId, ({ name, value }) => {
        const pressed = surface.querySelector<HTMLElement>(`[${name}="${CSS.escape(value)}"]`);
        pressed?.removeAttribute("aria-busy");
        if (!contents[name]) return pressed?.click();
        // As a press beside the panel does.
        setOpen(false);
        contents[name](value);
      }),
    );
    // The text is drawn anew around a panel that is open or about to open, such as when the editor takes over: the new
    // button takes it.
    const redrawn = new MutationObserver(() => {
      const now = button();
      if (!now || now.element.isConnected) return;
      const element = surface.querySelector<HTMLElement>(`[data-nb-part="${now.part}"]`);
      if (element) setButton({ part: now.part, element });
    });
    redrawn.observe(surface, { childList: true, subtree: true });
    onCleanup(() => redrawn.disconnect());
  });

  const label = (part: HeadPart) => ({ change: t().lastChange, links: t().noteLinks, files: t().attachmentFiles, tasks: t().tasks })[part];

  return (
    <Show when={button()}>
      {(shown) => (
        <Popover
          trigger={shown().element}
          label={label(shown().part)}
          width={WIDTHS[shown().part]}
          open={open()}
          onOpenChange={(next) => {
            setOpen(next);
            if (next && shown().part === "change") props.head.versions.refresh();
          }}
          content={
            <Canvas label={label(shown().part)}>
              <div class="nb-panel" data-part={shown().part}>
                <Switch>
                  <Match when={shown().part === "change"}>
                    <ChangePanel {...props} />
                  </Match>
                  <Match when={shown().part === "links"}>
                    <LinksPanel {...props} />
                  </Match>
                  <Match when={shown().part === "files"}>
                    <FilesPanel {...props} close={() => setOpen(false)} />
                  </Match>
                  <Match when={shown().part === "tasks"}>
                    <TasksPanel {...props} />
                  </Match>
                </Switch>
              </div>
            </Canvas>
          }
        />
      )}
    </Show>
  );
}
