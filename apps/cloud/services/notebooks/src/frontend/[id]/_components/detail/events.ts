/**
 * Shared window event names for the detail-panel ↔ editor bridge.
 *
 * Kept in a plain `.ts` module so every consumer (server components, islands,
 * editor logic) can import constants without crossing island boundaries via
 * JSX.
 */
import type { Placeholder } from "../../../../lib/placeholders";

export const DETAIL_PANEL_TOGGLE_EVENT = "notebooks.detail-panel.toggle";
/** Panel → toolbar: current open/closed state after every flip (and on mount). */
export const DETAIL_PANEL_STATE_EVENT = "notebooks.detail-panel.stateChanged";
export const TOGGLE_RICH_MODE_EVENT = "notebooks.editor.toggleRich";
/** Settings → editor: the personal Tab key preference changed; the editor rereads it. */
export const TAB_KEY_PREFERENCE_EVENT = "notebooks.editor.tabKeyPreference";
/** Editor → panel: current rich/raw mode after every flip (and on mount). */
export const RICH_MODE_CHANGED_EVENT = "notebooks.editor.richModeChanged";
export const TOC_SCROLL_EVENT = "notebooks.editor.scrollToHeading";
/** The note's detail panel (`AppWorkspace.Detail` id), for controls that open it. */
export const NOTEBOOK_DETAIL_ID = "notebook-detail";
/** Workspace socket → panel: participants of the opened note, including readers. */
export const PRESENCE_EVENT = "notebooks.presence.changed";
/**
 * Workspace socket → panel: whether the people here are known. `connecting` until the first list arrives, `live`
 * while it follows, `down` after a connection failed and is waiting to retry.
 */
export const PRESENCE_STATUS_EVENT = "notebooks.presence.status";
export type PresenceStatusEventDetail = { status: "connecting" | "live" | "down" };
/** Panel → workspace socket: reconnect now instead of waiting for the next retry. */
export const PRESENCE_RETRY_EVENT = "notebooks.presence.retry";
/** Panel → sidebar: open the notebook settings on one tab, such as `access`. */
export const OPEN_NOTEBOOK_SETTINGS_EVENT = "notebooks.settings.open";
export type OpenNotebookSettingsEventDetail = { tab: string };

/**
 * Dispatched by the panel's "Copy content" / "Download as .md" actions when
 * the editor is mounted (edit mode) so the action operates on the editor's
 * current `ytext` rather than the SSR-time `contentMd` snapshot. The
 * editor takes the request with `preventDefault`; a request nobody takes
 * (the editor still loads, or could not load) is answered by the panel.
 */
export const EDITOR_COPY_EVENT = "notebooks.editor.copy";
export const EDITOR_DOWNLOAD_EVENT = "notebooks.editor.download";
export const EDITOR_PDF_EVENT = "notebooks.editor.pdf";

/**
 * The bar's "⋯" → panel: copy the note's text or export it. The panel holds the note's current text and asks
 * the editor where one runs, so the bar and the panel's own menu do the same. It answers while the tap still runs,
 * because a phone's clipboard and a download take the request only then.
 */
export const NOTE_ACTION_EVENT = "notebooks.note.action";
export type NoteActionEventDetail = { action: "copy" | "markdown" | "pdf" };

export type EditorPdfEventDetail = {
  open: (markdown: string) => void;
};

/**
 * Picker-modal → editor: insert an attachment reference at the cursor.
 * Detail = `AttachmentRef` ({id, kind, filename}). Decouples the modal
 * (which has no editor-view ref) from the insertion site.
 */
export const EDITOR_INSERT_ATTACHMENT_EVENT = "notebooks.editor.insertAttachment";

/** Panel → editor: start a tag at the note's end and open the list of tags there. */
export const EDITOR_ADD_TAG_EVENT = "notebooks.editor.addTag";

/** Editor → panel: the tags in the note's current text, lowercased. Detail = `string[]`. */
export const TAGS_UPDATE_EVENT = "notebooks.tags.updated";
/** Editor → panel: current `@name` block handles in the note. */
export const NAMED_BLOCKS_UPDATE_EVENT = "notebooks.namedBlocks.updated";
/** Panel → editor/readonly view: scroll to a named `@ref` block handle. */
export const NAMED_BLOCK_SCROLL_EVENT = "notebooks.namedBlocks.scrollTo";

/**
 * Editor-side progressive enhancement: same-notebook note navigation updated
 * the URL + current note without a full SSR roundtrip. Detail = the new note
 * metadata plus SSR-equivalent sidebar/detail data, and `href`, the path and
 * query the note opens at. The event comes before the browser history shows
 * that address, so read the address from `href`, not from `window.location`.
 */
export const NOTE_SOFT_NAVIGATED_EVENT = "notebooks.note.softNavigated";
/** Sidebar → editor: the filter replaced the shown note's address in place, so a cancelled Back restores this one. */
export const SIDEBAR_FILTER_CHANGED_EVENT = "notebooks.sidebar.filterChanged";
/** Editor → local workspace surfaces while the persisted projection catches up. */
export const NOTE_TITLE_CHANGED_EVENT = "notebooks.note.titleChanged";

/** Editor → panel: connection (after a 1 s offline grace) and latest confirmed save. */
export const SYNC_STATE_EVENT = "notebooks.editor.syncState";
/** `ended`: the session stopped for good (access or storage); the editor's recovery bar owns what comes next. */
export type SyncStateEventDetail = { connected: boolean; lastSavedAt: string | null; ended?: boolean };
/** Panel and bar → editor and workspace bridge: request sync, text mode, heading, participants and cursor locations on mount. */
export const SYNC_STATE_REQUEST_EVENT = "notebooks.editor.syncStateRequest";
export type SyncStateRequestEventDetail = undefined;
/** Panel → editor: retry a dropped connection; terminal sync-ended states stay stopped. */
export const RECONNECT_EVENT = "notebooks.editor.reconnect";
export type ReconnectEventDetail = undefined;
/** Editor → line and contents: section containing the top of the reading area. */
export const ACTIVE_HEADING_EVENT = "notebooks.toc.activeHeading";
export type ActiveHeadingEventDetail = { id: string | null };
/** Editor → panel: remote users' cursor locations, keyed by user id. */
export const PRESENCE_LOCATIONS_EVENT = "notebooks.presence.locations";
export type PresenceLocationsEventDetail = Record<string, { writing: boolean; headingId: string | null; headingText: string | null }>;
/** Panel → editor: center a remote cursor without moving the local selection. */
export const JUMP_TO_PARTICIPANT_EVENT = "notebooks.editor.jumpToParticipant";
export type JumpToParticipantEventDetail = { userId: string };
/** Page → editor: store the last words now. Each editor passes a promise that says whether they are stored. */
export const NOTE_SEND_EVENT = "notebooks.note.send";
export type NoteSendEventDetail = { cover: (sent: Promise<boolean>) => void };
/** Whether the server has every word of the open note, also those typed a moment ago. A copy of the note starts from there. */
export const noteIsSent = async (): Promise<boolean> => {
  const waits: Promise<boolean>[] = [];
  window.dispatchEvent(
    new CustomEvent<NoteSendEventDetail>(NOTE_SEND_EVENT, {
      detail: {
        cover: (sent) => {
          waits.push(sent);
        },
      },
    }),
  );
  return (await Promise.all(waits)).every(Boolean);
};
/** Strip of a template → editor: put a placeholder where the caret stood last. The editor takes it with `preventDefault`. */
export const INSERT_PLACEHOLDER_EVENT = "notebooks.editor.insertPlaceholder";
export type InsertPlaceholderEventDetail = Placeholder;
/** Whether an editor took the placeholder. */
export const insertsPlaceholder = (placeholder: Placeholder): boolean =>
  !window.dispatchEvent(new CustomEvent<InsertPlaceholderEventDetail>(INSERT_PLACEHOLDER_EVENT, { detail: placeholder, cancelable: true }));
/** Panel → note tree: duplicate this note with the same dialog as the tree's menu. */
export const DUPLICATE_NOTE_EVENT = "notebooks.note.duplicate";
export type DuplicateNoteEventDetail = { noteId: string };
