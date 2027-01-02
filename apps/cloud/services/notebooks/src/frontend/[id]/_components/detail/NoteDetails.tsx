import { cloudAvatarSource } from "@k2b/cloud/account/ui";
import { useCloudIdCopy } from "@k2b/cloud/browser/cloud-id";
import { registerContextAwareCommand } from "@k2b/cloud/browser/commands";
import type { NotebookPresenceParticipant } from "@k2b/cloud/contracts";
import type { NamedBlockSummary } from "@k2b/editor/markdown";
import { swapPage } from "@k2b/ssr/nav";
import { type DateContext, dates } from "@k2b/stdlib";
import { clipboard, files } from "@k2b/stdlib/browser";
import { mutation as mutations } from "@k2b/stdlib/solid";
import { type DetailPresencePerson, type DetailPresenceState, formatFileViewSize, useLocale } from "@k2b/ui";
import { Button, Canvas, type Fact, Facts, Menu, type MenuEntry, Pane, phoneQuery, Row, Section, useToast } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, Index, onCleanup, onMount, Show } from "solid-js";
import { notebookCommandMessages } from "../../../../commands";
import type { NoteLook } from "../../../../lib/note-appearance";
import type { PresentationMode } from "../../../../lib/presentation-mode";
import { buildGraphUrl, buildNoteUrl, buildTagPageUrl, buildVersionsUrl } from "../../../params";
import { notebookWorkspaceMessages } from "../../messages";
import type { Attachment } from "../editor/attachments-client";
import { CONNECT_SETTLE_MS } from "../editor/sync-state";
import { NoteSymbolGlyph } from "../look/NoteLook";
import { NOTE_LOOK_EVENT } from "../look/note-look";
import { useCopyNoteLink } from "../note-link";
import { setDetailPanelOpen } from "../settings/NotebookSettingsStore";
import { WORKSPACE_EVENT, type WorkspaceEventDetail } from "../sidebar/workspace-events";
import { type Face, FaceMark } from "./details-map";
import { useDuplicateNote } from "./duplicate-note";
import {
  DETAIL_PANEL_STATE_EVENT,
  DETAIL_PANEL_TOGGLE_EVENT,
  DUPLICATE_NOTE_EVENT,
  EDITOR_ADD_TAG_EVENT,
  EDITOR_COPY_EVENT,
  EDITOR_DOWNLOAD_EVENT,
  EDITOR_PDF_EVENT,
  type EditorPdfEventDetail,
  JUMP_TO_PARTICIPANT_EVENT,
  NAMED_BLOCK_SCROLL_EVENT,
  NAMED_BLOCKS_UPDATE_EVENT,
  NOTE_ACTION_EVENT,
  NOTE_SOFT_NAVIGATED_EVENT,
  NOTE_TITLE_CHANGED_EVENT,
  type NoteActionEventDetail,
  PRESENCE_EVENT,
  PRESENCE_LOCATIONS_EVENT,
  PRESENCE_RETRY_EVENT,
  PRESENCE_STATUS_EVENT,
  type PresenceLocationsEventDetail,
  type PresenceStatusEventDetail,
  RECONNECT_EVENT,
  RICH_MODE_CHANGED_EVENT,
  SYNC_STATE_EVENT,
  SYNC_STATE_REQUEST_EVENT,
  type SyncStateEventDetail,
  TAGS_UPDATE_EVENT,
  TOGGLE_RICH_MODE_EVENT,
} from "./events";
import { openNotePdfDialog } from "./NotePdfDialog";
import { launchNotebookNoteAssistant } from "./notebook-assistant-launch";
import { useSaveAsTemplate } from "./save-as-template";
export type NoteDetailsProps = {
  presentationMode?: PresentationMode;
  mode: "edit" | "read";
  initiallyOpen: boolean;
  /** The files of the text now (head/head-store.ts), for the note's size. */
  attachments: readonly Attachment[];
  tags: string[];
  notebookId: string;
  noteId: string;
  noteTitle: string;
  /** The note's symbol, shown in the head's sign. */
  noteIcon?: string | null;
  contentMd: string | null;
  lockedAt: string | null;
  historyIncomplete: boolean;
  isLocked: boolean;
  canWrite: boolean;
  /** The note is a template: it stands in no graph, and the assistant and a copy take notes only. */
  template?: boolean;
  currentUserId: string;
  dateConfig: DateContext;
  namedBlocks: NamedBlockSummary[];
};

type SoftNavigatedDetail = {
  noteId: string;
  noteTitle: string;
  contentMd: string | null;
  lockedAt: string | null;
  historyIncomplete: boolean;
  tags: string[];
  namedBlocks: NamedBlockSummary[];
  look?: NoteLook;
};

const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;
const REFERENCE_ICONS: Partial<Record<NamedBlockSummary["type"], string>> = {
  table: "ti-table",
  list: "ti-list",
  data: "ti-database",
  section: "ti-section",
};

/**
 * The note's actions, the people here, its tags, references and properties. Its last change, links, files, tasks and
 * contents stand under its title (head/).
 *
 * Event flow (all through window CustomEvents, see `events.ts`):
 *  - editor toolbar / readonly footer → DETAIL_PANEL_TOGGLE_EVENT → toggles open
 *  - workspace socket → PRESENCE_EVENT → people here; editor → PRESENCE_LOCATIONS_EVENT → where they are
 *  - editor → SYNC_STATE_EVENT → offline state; panel → RECONNECT_EVENT retries
 *  - panel → JUMP_TO_PARTICIPANT_EVENT → editor scrolls
 *  - panel → TOGGLE_RICH_MODE_EVENT → editor flips its `richMode` signal
 *  - panel → EDITOR_COPY_EVENT / EDITOR_DOWNLOAD_EVENT / EDITOR_PDF_EVENT → editor uses its
 *    current `ytext` rather than the SSR-time `contentMd` snapshot
 *  - readonly rendering, and an editor that is not there, fall back to `contentMd`
 */
export default function NoteDetails(props: NoteDetailsProps) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const toast = useToast();
  const copyNoteLink = useCopyNoteLink();
  const duplicateNote = useDuplicateNote(props.notebookId);
  const saveAsTemplate = useSaveAsTemplate(props.notebookId);
  const [open, setOpen] = createSignal(props.initiallyOpen);
  const [noteId, setNoteId] = createSignal(props.noteId);
  const [noteTitle, setNoteTitle] = createSignal(props.noteTitle);
  const [noteIcon, setNoteIcon] = createSignal(props.noteIcon ?? null);
  const [contentMd, setContentMd] = createSignal(props.contentMd);
  const [historyIncomplete, setHistoryIncomplete] = createSignal(props.historyIncomplete);
  /** The tags of the note's text: the server's first, then the editor's after each pause, also after an undo. */
  const [tags, setTags] = createSignal(props.tags);
  const [lockedAt, setLockedAt] = createSignal(props.lockedAt);
  const [namedBlocks, setNamedBlocks] = createSignal<NamedBlockSummary[]>(props.namedBlocks);
  // Online until the editor says otherwise: the server rendered a connected page, and Read has no live connection.
  const [sync, setSync] = createSignal<SyncStateEventDetail>({ connected: true, lastSavedAt: null });
  const offline = () => props.mode === "edit" && !sync().connected;
  const [reconnecting, setReconnecting] = createSignal(false);
  const [propertiesOpen, setPropertiesOpen] = createSignal(false);
  const [participants, setParticipants] = createSignal<NotebookPresenceParticipant[]>([]);
  const [locations, setLocations] = createSignal<PresenceLocationsEventDetail>({});
  // Unknown until the workspace socket reports, so the server render and the first client render both show loading.
  const [presenceStatus, setPresenceStatus] = createSignal<PresenceStatusEventDetail["status"]>("connecting");
  /** The people last seen live and when, shown pale while offline. */
  const [lastLive, setLastLive] = createSignal<{ participants: NotebookPresenceParticipant[]; at: string | null }>({
    participants: [],
    at: null,
  });
  // Mirrors the editor's richMode signal — kept in sync via window events.
  // Default `true` matches the editor's initial state, so SSR and the first
  // client render agree even if the editor's broadcast hasn't arrived yet.
  const [_isRich, setIsRich] = createSignal(true);
  const editWithAi = mutations.create<void, void>({
    mutation: async () => {
      const launch = await launchNotebookNoteAssistant({
        notebookId: props.notebookId,
        noteId: noteId(),
        noteTitle: noteTitle(),
      });
      void swapPage(launch.href);
    },
    // one sentence: the outcome and, when the server gives one, its reason
    onError: (error) =>
      void toast(error.message ? t().assistantLaunchFailedBecause({ reason: error.message }) : t().assistantLaunchFailed, {
        status: "bad",
      }),
  });

  const downloadFilename = () => `${(noteTitle() || "note").trim() || "note"}.md`;

  const toggleOpen = () => {
    const next = !open();
    setOpen(next);
    setDetailPanelOpen(next);
  };

  const closePanel = () => {
    setOpen(false);
    setDetailPanelOpen(false);
  };

  // Broadcast open state so the editor toolbar's toggle button can flip its
  // expand/collapse icon. Fires once on hydration with the initial value, then
  // on every toggle.
  createEffect(() => {
    window.dispatchEvent(new CustomEvent(DETAIL_PANEL_STATE_EVENT, { detail: { isOpen: open() } }));
  });

  const _toggleRichMode = () => {
    window.dispatchEvent(new CustomEvent(TOGGLE_RICH_MODE_EVENT));
  };

  const exportContent = () =>
    historyIncomplete()
      ? `> **${t().historyIncompleteTitle}** ${t().historyIncompleteDetail}\n\n${contentMd() ?? ""}`
      : (contentMd() ?? "");

  /**
   * In Bearbeiten the running editor takes the request with the text as it stands. While it still loads, or could not
   * load, nobody does, and the saved text serves.
   */
  const editorTakes = (name: string, detail?: EditorPdfEventDetail) =>
    props.mode === "edit" && !window.dispatchEvent(new CustomEvent(name, { cancelable: true, detail }));

  const copyContent = () => {
    if (editorTakes(EDITOR_COPY_EVENT)) return;
    void clipboard.copy(exportContent()).then(
      () => void toast(t().contentCopied, { status: "ok" }),
      () => void toast(t().contentCopyFailed, { status: "bad" }),
    );
  };

  const downloadContent = () => {
    if (editorTakes(EDITOR_DOWNLOAD_EVENT)) return;
    files.downloadFileFromContent(exportContent(), downloadFilename(), "text/markdown");
  };

  const openPdf = (markdown: string) => {
    void openNotePdfDialog({
      notebookId: props.notebookId,
      noteId: noteId(),
      noteTitle: noteTitle(),
      markdown,
    });
  };

  const downloadPdf = () => {
    if (!editorTakes(EDITOR_PDF_EVENT, { open: openPdf })) openPdf(exportContent());
  };

  const canEditText = () => props.mode === "edit" && props.canWrite && !lockedAt();
  /** The server opens versions only for those who may write, so a reader gets no link to them. */
  const versionsHref = () => (props.canWrite ? buildVersionsUrl(props.notebookId, noteId()) : undefined);

  createEffect(() => {
    const id = noteId();
    if (!id) return;
    const title = noteTitle() || t().untitled;
    const copy = notebookCommandMessages.resolve([locale()]).t;
    onCleanup(
      registerContextAwareCommand({
        scope: "selection",
        id: `notebooks.${id}.markdown`,
        title: t().downloadNoteMarkdown,
        description: copy.markdownDescription({ title }),
        icon: "ti ti-markdown",
        action: downloadContent,
      }),
    );
    onCleanup(
      registerContextAwareCommand({
        scope: "selection",
        id: `notebooks.${id}.pdf`,
        title: t().downloadNotePdf,
        description: copy.pdfDescription({ title }),
        icon: "ti ti-file-type-pdf",
        action: downloadPdf,
      }),
    );
    if (canEditText() && !props.template && !offline() && !editWithAi.loading())
      onCleanup(
        registerContextAwareCommand({
          scope: "selection",
          id: `notebooks.${id}.ai`,
          title: t().editWithAi,
          description: copy.aiDescription({ title }),
          icon: "ti ti-sparkles",
          action: async () => {
            await editWithAi.mutate();
          },
        }),
      );
  });

  const scrollToNamedBlock = (block: NamedBlockSummary) => {
    window.dispatchEvent(new CustomEvent(NAMED_BLOCK_SCROLL_EVENT, { detail: block }));
  };

  // A manual attempt shows its progress until the connection is back or the attempt had time to fail, so the
  // button never stays busy after a failed try.
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  const reconnect = () => {
    setReconnecting(true);
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => setReconnecting(false), CONNECT_SETTLE_MS);
    window.dispatchEvent(new CustomEvent(RECONNECT_EVENT));
  };
  createEffect(() => {
    if (sync().connected) {
      clearTimeout(reconnectTimer);
      setReconnecting(false);
    }
  });
  onCleanup(() => clearTimeout(reconnectTimer));

  onMount(() => {
    const onDuplicate = (event: Event) => {
      const detail = (event as CustomEvent<{ noteId: string }>).detail;
      if (props.canWrite && detail?.noteId === noteId()) void duplicateNote.duplicate(detail.noteId);
    };
    window.addEventListener(DUPLICATE_NOTE_EVENT, onDuplicate);
    onCleanup(() => window.removeEventListener(DUPLICATE_NOTE_EVENT, onDuplicate));
    const onPresenceUpdate = (event: Event) => {
      const detail = (event as CustomEvent<NotebookPresenceParticipant[]>).detail;
      if (!Array.isArray(detail)) return;
      setParticipants(detail);
      if (presenceStatus() === "live") setLastLive({ participants: detail, at: new Date().toISOString() });
    };
    const onPresenceStatus = (event: Event) => {
      const status = (event as CustomEvent<PresenceStatusEventDetail>).detail?.status;
      if (status === "connecting" || status === "live" || status === "down") setPresenceStatus(status);
    };
    const onLocations = (event: Event) => {
      const detail = (event as CustomEvent<PresenceLocationsEventDetail>).detail;
      if (detail && typeof detail === "object") setLocations(detail);
    };
    const onSyncState = (event: Event) => {
      const detail = (event as CustomEvent<SyncStateEventDetail>).detail;
      if (detail && typeof detail.connected === "boolean") setSync(detail);
    };
    const onToggle = () => toggleOpen();
    // the bar's "⋯" does what this panel's menu does, during the same tap
    const onNoteAction = (event: Event) => {
      const action = (event as CustomEvent<NoteActionEventDetail>).detail?.action;
      if (action === "copy") copyContent();
      else if (action === "markdown") downloadContent();
      else if (action === "pdf") downloadPdf();
    };
    const onRichChange = (event: Event) => {
      const detail = (event as CustomEvent<{ isRich: boolean }>).detail;
      if (typeof detail?.isRich === "boolean") setIsRich(detail.isRich);
    };

    const onNamedBlocksUpdate = (event: Event) => {
      const detail = (event as CustomEvent<NamedBlockSummary[]>).detail;
      if (Array.isArray(detail)) setNamedBlocks(detail);
    };
    const onTagsUpdate = (event: Event) => {
      const detail = (event as CustomEvent<string[]>).detail;
      if (Array.isArray(detail)) setTags(detail);
    };
    const onSoftNavigated = (event: Event) => {
      const detail = (event as CustomEvent<SoftNavigatedDetail>).detail;
      if (!detail?.noteId) return;
      // The people of the previous note are not here; the new note's connection reports its own.
      if (detail.noteId !== noteId()) {
        setParticipants([]);
        setLocations({});
        setLastLive({ participants: [], at: null });
      }
      setNoteId(detail.noteId);
      setNoteTitle(detail.noteTitle);
      setNoteIcon(detail.look?.icon ?? null);
      setContentMd(detail.contentMd);
      setHistoryIncomplete(detail.historyIncomplete);
      setLockedAt(detail.lockedAt);
      setTags(detail.tags);
      setPropertiesOpen(false);
      setNamedBlocks(detail.namedBlocks);
    };
    const onTitleChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ noteId?: string; title?: string }>).detail;
      if (detail?.noteId === noteId() && detail.title) setNoteTitle(detail.title);
    };
    const onLook = (event: Event) => {
      const detail = (event as CustomEvent<{ noteId?: string; look?: NoteLook }>).detail;
      if (detail?.noteId === noteId() && detail.look) setNoteIcon(detail.look.icon);
    };
    window.addEventListener(NOTE_LOOK_EVENT, onLook);
    onCleanup(() => window.removeEventListener(NOTE_LOOK_EVENT, onLook));
    const onWorkspaceEvent = (event: Event) => {
      const detail = (event as CustomEvent<WorkspaceEventDetail>).detail?.event;
      if (detail?.type === "note.updated" && detail.note.id === noteId() && detail.note.historyIncomplete === true) {
        setHistoryIncomplete(true);
      }
    };

    window.addEventListener(TAGS_UPDATE_EVENT, onTagsUpdate);
    window.addEventListener(NAMED_BLOCKS_UPDATE_EVENT, onNamedBlocksUpdate);
    window.addEventListener(PRESENCE_EVENT, onPresenceUpdate);
    window.addEventListener(PRESENCE_STATUS_EVENT, onPresenceStatus);
    window.addEventListener(PRESENCE_LOCATIONS_EVENT, onLocations);
    window.addEventListener(SYNC_STATE_EVENT, onSyncState);
    window.addEventListener(DETAIL_PANEL_TOGGLE_EVENT, onToggle);
    window.addEventListener(NOTE_ACTION_EVENT, onNoteAction);
    window.addEventListener(RICH_MODE_CHANGED_EVENT, onRichChange);
    window.addEventListener(NOTE_SOFT_NAVIGATED_EVENT, onSoftNavigated);
    window.addEventListener(NOTE_TITLE_CHANGED_EVENT, onTitleChanged);
    window.addEventListener(WORKSPACE_EVENT, onWorkspaceEvent);
    // The editor may have mounted first; ask it for the current state.
    window.dispatchEvent(new CustomEvent(SYNC_STATE_REQUEST_EVENT));

    onCleanup(() => {
      window.removeEventListener(TAGS_UPDATE_EVENT, onTagsUpdate);
      window.removeEventListener(NAMED_BLOCKS_UPDATE_EVENT, onNamedBlocksUpdate);
      window.removeEventListener(PRESENCE_EVENT, onPresenceUpdate);
      window.removeEventListener(PRESENCE_STATUS_EVENT, onPresenceStatus);
      window.removeEventListener(PRESENCE_LOCATIONS_EVENT, onLocations);
      window.removeEventListener(SYNC_STATE_EVENT, onSyncState);
      window.removeEventListener(DETAIL_PANEL_TOGGLE_EVENT, onToggle);
      window.removeEventListener(NOTE_ACTION_EVENT, onNoteAction);
      window.removeEventListener(RICH_MODE_CHANGED_EVENT, onRichChange);
      window.removeEventListener(NOTE_SOFT_NAVIGATED_EVENT, onSoftNavigated);
      window.removeEventListener(NOTE_TITLE_CHANGED_EVENT, onTitleChanged);
      window.removeEventListener(WORKSPACE_EVENT, onWorkspaceEvent);
    });
  });

  // ── Derived view state ────────────────────────────────────────────────

  const presenceState = (): DetailPresenceState => {
    if (offline()) return "offline";
    const status = presenceStatus();
    return status === "live" ? "live" : status === "down" ? "unavailable" : "loading";
  };
  const shownParticipants = () => (presenceState() === "offline" ? lastLive().participants : participants());
  const presencePeople = createMemo<DetailPresencePerson[]>(() =>
    shownParticipants().map((participant) => {
      const self = participant.userId === props.currentUserId;
      const location = locations()[participant.userId];
      const writing = !self && location?.writing === true;
      return {
        id: participant.userId,
        name: participant.displayName,
        shortName: firstName(participant.displayName),
        src: cloudAvatarSource(participant.userId, participant.avatarHash),
        color: participant.color,
        activity: writing ? "writing" : "reading",
        place: location?.headingText ?? undefined,
        self,
        trailing: participant.peerCount > 1 ? t().tabs({ count: participant.peerCount }) : undefined,
        onSelect: writing
          ? () => window.dispatchEvent(new CustomEvent(JUMP_TO_PARTICIPANT_EVENT, { detail: { userId: participant.userId } }))
          : undefined,
      };
    }),
  );
  const cloudId = useCloudIdCopy();
  // ── Drawing (v2) ──────────────────────────────────────────────────────

  /** The head's one meta line: locked, read only or offline, the last in its colour. Nothing to say, no line. */
  const metaText = (): string => {
    if (offline()) {
      const savedAt = sync().lastSavedAt;
      return savedAt ? `${t().offline} · ${t().lastSaved} ${dates.formatTime(savedAt, props.dateConfig)}` : t().offline;
    }
    if (lockedAt()) return t().locked;
    return props.canWrite ? "" : t().readOnlyShort;
  };
  const moreMenu = (): MenuEntry[] => {
    const main = [
      // The head keeps two actions (mockup B); editing with AI leads the menu, where it waits for a connection.
      ...(canEditText() && !props.template
        ? [
            {
              label: t().editWithAi,
              icon: "sparkles",
              disabled: offline() || editWithAi.loading(),
              onClick: () => void editWithAi.mutate(),
            },
          ]
        : []),
      // Immediate: on a phone the clipboard and a download accept the request only during the tap.
      { label: t().copyContent, icon: "copy", onClick: copyContent },
      { label: t().downloadAsMarkdown, icon: "download", onClick: downloadContent },
      { label: t().exportAsPdf, icon: "file-type-pdf", onClick: downloadPdf },
      ...cloudId.items({ type: "notebooks.note", id: noteId() }).map((item) => ({ label: item.label, icon: "id", onClick: item.action })),
    ];
    const view = [
      ...(versionsHref() ? [{ label: t().versionHistory, icon: "history", href: versionsHref() }] : []),
      ...(props.template
        ? []
        : [{ label: t().showInGraph, icon: "affiliate", href: buildGraphUrl(props.notebookId, noteId(), props.presentationMode) }]),
    ];
    const manage =
      props.canWrite && !props.template
        ? [
            {
              label: t().duplicate,
              icon: "copy-plus",
              onClick: () => window.dispatchEvent(new CustomEvent(DUPLICATE_NOTE_EVENT, { detail: { noteId: noteId() } })),
            },
            {
              label: t().saveAsTemplate,
              icon: "template",
              disabled: saveAsTemplate.loading(),
              onClick: () => saveAsTemplate.save(noteId()),
            },
          ]
        : [];
    if (main.length + view.length + manage.length <= 7) return [...main, ...view, ...manage];
    return [...main, { title: t().view, items: view }, { title: t().manage, items: manage }];
  };
  const presenceText = () => {
    if (presenceState() === "unavailable") return t().presenceKeepsSaving;
    if (presenceState() === "offline") {
      const at = lastLive().at ?? sync().lastSavedAt;
      return at ? t().presenceOffline({ time: dates.formatTime(at, props.dateConfig) }) : t().offline;
    }
    return t().presenceAlone;
  };
  /** The others here, writers first: their faces stand in the head, at most three. */
  const others = createMemo(() => {
    const people = presencePeople().filter((entry) => !entry.self);
    return [...people.filter((entry) => entry.activity === "writing"), ...people.filter((entry) => entry.activity !== "writing")];
  });
  /**
   * Who is here, in one line beside the faces (mockup B: "Jonas schreibt, Mara liest"): up to two of the others by first
   * name and what they do, more as a count ("7 Personen hier"); alone, offline or without presence, what that means.
   */
  const presenceSentence = () => {
    const state = presenceState();
    if (state === "loading") return t().hereNow;
    if (state !== "live") return presenceText();
    const people = others();
    if (people.length === 0) return t().presenceAlone;
    if (people.length > 2) return t().peopleHere({ count: presencePeople().length });
    return people
      .map((entry) =>
        entry.activity === "writing"
          ? t().presenceWrites({ name: entry.shortName ?? entry.name })
          : t().presenceReads({ name: entry.shortName ?? entry.name }),
      )
      .join(", ");
  };
  const face = (entry: DetailPresencePerson): Face => ({
    id: entry.id,
    name: entry.name,
    color: entry.color ?? undefined,
    src: entry.src ?? undefined,
  });
  // One list for the page's life whose values follow the note: typing never draws its rows anew.
  const propertyFacts: Fact[] = [
    {
      get label() {
        return t().size;
      },
      get value() {
        const textBytes = new TextEncoder().encode(contentMd() ?? "").length;
        return t().sizeWithAttachments({
          text: formatFileViewSize(textBytes, locale()),
          count: props.attachments.length,
          attachments: formatFileViewSize(
            props.attachments.reduce((sum, attachment) => sum + attachment.sizeBytes, 0),
            locale(),
          ),
        });
      },
    },
  ];
  /** Tags are words of the note: the editor writes the `#` at its end and opens its list; the phone's sheet closes first. */
  const addTag = () => {
    const open = () => window.dispatchEvent(new CustomEvent(EDITOR_ADD_TAG_EVENT));
    if (!window.matchMedia(phoneQuery).matches) return open();
    closePanel();
    requestAnimationFrame(open);
  };
  // The details stay mounted while closed, so they follow the note through soft navigation and the toggle.
  return (
    <Show when={open()}>
      <Pane
        detail
        // on the phone a sheet over the note, as the mockup's phone shows it (#4915); every way to close it takes `back`
        phone="sheet"
        label={t().noteDetails}
        width={{ min: 300, default: 360 }}
        // the head below names the note, so the way back says only where it leads, never the same name twice
        back={{
          label: t().note,
          href: buildNoteUrl(props.notebookId, noteId(), props.presentationMode),
          onNavigate: () => closePanel(),
        }}
        scrollKey="notebook-detail"
        // The note's tinted head as in cloud-dev/notebooks-details-v2 v1, direction B (note-details.port.css
        // `.nb-dhead`): its sign, its name as the pane's heading (h2: the note's own title is the page's h1), one meta
        // line, ⋯ and ×, then who is here with "Link kopieren". Offline the meta line says so and offers to reconnect
        // beside it; only a connection that will come back promises to resend, so an ended session leaves this to the
        // editor's own bar. Expanding a list keeps this head and the rest of the pane in place.
        head={
          <Canvas label={t().noteKeyFacts}>
            <div class="nb-dhead">
              <div class="nb-hrow">
                <span class="nb-sign" aria-hidden="true">
                  <NoteSymbolGlyph icon={noteIcon()} fallback="ti ti-file-text" />
                </span>
                <div class="nb-oname">
                  <h2 title={noteTitle() || t().untitled}>{noteTitle() || t().untitled}</h2>
                  <Show when={metaText()}>
                    <p class="nb-ometa" data-tone={offline() ? "bad" : undefined}>
                      {/* a cut line shows its whole words under the pointer */}
                      <span title={metaText()}>{metaText()}</span>
                      <Show when={offline() && !sync().ended}>
                        <Button
                          variant="text"
                          icon="refresh"
                          busy={reconnecting()}
                          disabled={reconnecting()}
                          title={`${t().offlineTitle}. ${t().offlineDetail}`}
                          onClick={reconnect}
                        >
                          {t().reconnect}
                        </Button>
                      </Show>
                    </p>
                  </Show>
                </div>
                <span class="nb-x">
                  <Menu label={t().moreActions} items={moreMenu()} />
                  <Button variant="ghost" icon="x" label={t().closeNoteDetails} closes onClick={closePanel} />
                </span>
              </div>
              {/* Who is here, one row of fixed height whatever happens: faces (a writer's face goes to where they
                    write), one sentence, and the note's link. People coming and going never move what is below. */}
              <div class="nb-pres" role="group" aria-label={t().hereNow}>
                <span class="nb-faces">
                  <For each={presenceState() === "live" || presenceState() === "offline" ? others().slice(0, 3) : []}>
                    {(entry) => (
                      <Show when={entry.onSelect} fallback={<FaceMark face={face(entry)} live={presenceState() === "live"} />}>
                        {(jump) => (
                          <button type="button" class="nb-face" aria-label={t().jumpTo({ name: entry.name })} onClick={() => jump()()}>
                            <FaceMark face={face(entry)} live />
                          </button>
                        )}
                      </Show>
                    )}
                  </For>
                </span>
                <span class="nb-nm" title={presenceSentence()}>
                  {presenceSentence()}
                </span>
                <Show when={presenceState() === "unavailable"}>
                  <Button variant="text" icon="refresh" onClick={() => window.dispatchEvent(new CustomEvent(PRESENCE_RETRY_EVENT))}>
                    {t().retry}
                  </Button>
                </Show>
                <button type="button" class="nb-lnk nb-plink" onClick={() => copyNoteLink(props.notebookId, noteId())}>
                  <i class="ti ti-link" aria-hidden="true" />
                  {t().copyNoteLink}
                </button>
              </div>
            </div>
          </Canvas>
        }
      >
        <Section level={3} title={t().tags}>
          <Canvas label={t().tags}>
            <div class="nb-details">
              <Show
                when={tags().length > 0 || canEditText()}
                fallback={<span class="nb-tags-hint">{props.canWrite ? t().tagsHint : t().noneYet}</span>}
              >
                <span class="nb-chips">
                  <For each={tags()}>
                    {(tag) => (
                      <a class="nb-chip" href={buildTagPageUrl(props.notebookId, tag, props.presentationMode)}>
                        {tag}
                      </a>
                    )}
                  </For>
                  <Show when={canEditText()}>
                    <button type="button" class="nb-chip nb-chip-add" onClick={addTag}>
                      {t().addTag}
                    </button>
                  </Show>
                </span>
              </Show>
            </div>
          </Canvas>
        </Section>
        <Show when={namedBlocks().length > 0}>
          <Section level={3} title={t().references} count={namedBlocks().length}>
            <Index each={namedBlocks()}>
              {(block) => (
                <Row
                  icon={(REFERENCE_ICONS[block().type] ?? "ti-at").replace(/^ti-/, "")}
                  lines={[`@${block().name}`]}
                  meta={t().referenceType({ type: block().type })}
                  onOpen={() => scrollToNamedBlock(block())}
                />
              )}
            </Index>
          </Section>
        </Show>

        <Section level={3} title={t().properties} open={propertiesOpen()} onOpenChange={setPropertiesOpen}>
          <Facts items={propertyFacts} />
        </Section>
      </Pane>
    </Show>
  );
}
