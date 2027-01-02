import type { DateContext } from "@k2b/stdlib";
import { FloatingWindow, type FloatingWindowRect, type FloatingWindowState, toast, useLocale } from "@k2b/ui";
import { type Accessor, createEffect, createSignal, For, onCleanup, onMount, type Setter } from "solid-js";
import type { MailDraft, SenderIdentity } from "../../contracts";
import type { MailComposerHost, MailInlineDraftControls } from "./MailComposer";
import MailInlineDraft, { type InlineDraftData } from "./MailInlineDraft";
import { mailComposeWindowMessages } from "./mail-compose-window-messages";
import {
  type DraftTextSelection,
  type DraftWindowOpenOptions,
  readComposeWindows,
  registerDraftWindowHost,
  returnDraftToReplyBox,
  type StoredComposeWindow,
  writeComposeWindows,
} from "./mail-compose-windows";
import { showDeliveryToast } from "./mail-delivery-toast";
import { takeDeliveryBack, watchWriting } from "./mail-delivery-undo";
import type { MailReplyPosition } from "./mail-workspace-preferences";
import { MailComposeFrameV2, MailComposeSendV2 } from "./v2/MailComposeFrameV2";
import { mailV2Messages } from "./v2/mail-v2-messages";

/** Below this width a window is a full-screen sheet (the `FloatingWindow` phone rule); Send then moves into its head. */
const SHEET_QUERY = "(max-width: 639.98px)";
// The mockup's window (cloud-dev/m-mail-v2, "Neue Nachricht"): 640 × 560 px.
const WINDOW_SIZE = { width: 640, height: 560, minWidth: 420, minHeight: 360 };

type ComposeWindow = {
  key: number;
  draftId: string;
  initialDraft?: MailDraft;
  loaded?: InlineDraftData;
  fresh: boolean;
  /** Reopened from this tab's memory: a draft that is gone by now closes without a word. */
  restored: boolean;
  returnFocus: HTMLElement | null;
  /** The reply box this draft came from to be written large; smaller hands it back there. */
  origin?: "reply-box";
  /** The caret the text had where the draft came from. */
  selection?: DraftTextSelection;
  state: Accessor<FloatingWindowState>;
  setState: Setter<FloatingWindowState>;
  rect: Accessor<FloatingWindowRect | undefined>;
  setRect: Setter<FloatingWindowRect | undefined>;
};

export type MailComposeWindowsProps = {
  mailboxId: string;
  /** The Mail app's area: windows stay inside it, dock at its bottom, and maximize over it. */
  area: () => HTMLElement | undefined;
  currentUserId: string;
  currentUserEmail: string | null;
  identities: SenderIdentity[];
  dateConfig: DateContext;
  canAdmin: boolean;
  canCreateMessage?: boolean;
  mailboxRecipientSuggestions: boolean;
  calendarIntegrationAvailable: boolean;
  liveDictation: boolean;
  returnHref: string;
  /** Where the reply box stands in the reader; the large composer's conversation reads in the same order (F4). */
  replyPosition: () => MailReplyPosition;
  /** A draft was sent, discarded, or saved: Drafts, the list, and the outbox show it. */
  onDraftsChanged: () => void;
  /** Whether a minimized bar lies over the bottom of the area, so the list keeps its last row reachable. */
  onDockedChange?: (docked: boolean) => void;
};

/**
 * The mailbox's draft windows: a new message, a draft from Drafts, or a reply someone moved out of its conversation.
 * Several can be open; minimized ones line up at the bottom. Closing never loses anything: the draft waits in Drafts and
 * the notice opens it again. The open windows of this tab come back after a reload.
 */
export default function MailComposeWindows(props: MailComposeWindowsProps) {
  const locale = useLocale();
  const t = () => mailComposeWindowMessages.resolve([locale()]).t;
  const v2Text = () => mailV2Messages.resolve([locale()]).t;
  const [windows, setWindows] = createSignal<ComposeWindow[]>([]);
  const controls = new Map<number, MailInlineDraftControls>();
  /** Windows that close because someone takes the draft back, so no notice follows. */
  const recalled = new Set<number>();
  const [sheet, setSheet] = createSignal(false);
  let nextKey = 1;
  let ready = false;

  const create = (draftId: string, options: DraftWindowOpenOptions & { restored?: StoredComposeWindow }): ComposeWindow => {
    const [state, setState] = createSignal<FloatingWindowState>(options.large ? "maximized" : (options.restored?.state ?? "normal"));
    const [rect, setRect] = createSignal<FloatingWindowRect | undefined>(options.restored?.rect);
    const active = typeof document === "undefined" ? null : document.activeElement;
    return {
      key: nextKey++,
      draftId,
      initialDraft: options.initialDraft?.id === draftId ? options.initialDraft : undefined,
      loaded: options.loaded,
      fresh: options.fresh ?? false,
      restored: Boolean(options.restored),
      returnFocus: options.returnFocus ?? (active instanceof HTMLElement && active !== document.body ? active : null),
      origin: options.origin ?? options.restored?.origin,
      selection: options.selection,
      state,
      setState,
      rect,
      setRect,
    };
  };

  const open = (draftId: string, options: DraftWindowOpenOptions) => {
    const existing = windows().find((entry) => entry.draftId === draftId);
    if (existing) {
      if (options.large) existing.setState("maximized");
      else if (existing.state() === "minimized") existing.setState("normal");
      controls.get(existing.key)?.focusText();
      return;
    }
    setWindows((list) => [...list, create(draftId, options)]);
  };

  const remove = (entry: ComposeWindow, options: { returnFocus: boolean }) => {
    controls.delete(entry.key);
    recalled.delete(entry.key);
    setWindows((list) => list.filter((candidate) => candidate !== entry));
    // The focus goes back to what opened the window, such as New message, when it is still there.
    if (options.returnFocus && entry.returnFocus?.isConnected) entry.returnFocus.focus({ preventScroll: true });
  };

  /**
   * Undo of a send and a change of a scheduled one both bring the draft back, into its window. For a person who has turned
   * to writing meanwhile, the window waits as a bar at the bottom and leaves them the caret.
   */
  const reopenFromDelivery = async (submissionId: string) => {
    try {
      const { draftId, written } = await takeDeliveryBack({
        mailboxId: props.mailboxId,
        submissionId,
        failed: t().reopenFailed,
        unanswered: t().reopenUnanswered,
      });
      if (!written) open(draftId, { fresh: false });
      else if (!windows().some((entry) => entry.draftId === draftId))
        setWindows((list) => [...list, create(draftId, { restored: { draftId, state: "minimized" }, returnFocus: null })]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t().reopenFailed, { title: t().reopenFailedTitle });
    } finally {
      props.onDraftsChanged();
    }
  };

  const delivered: NonNullable<MailComposerHost["delivered"]> = (delivery) =>
    showDeliveryToast(delivery, {
      locale: locale(),
      dateConfig: props.dateConfig,
      reopen: (submissionId) => void reopenFromDelivery(submissionId),
    });

  /**
   * Making a large window smaller: a draft the reply box handed over goes back into that box, with its caret; any
   * other window, one whose box is gone, or one whose composer never loaded (the box could not recall it) does not.
   */
  const shrink = (entry: ComposeWindow): boolean => {
    const own = controls.get(entry.key);
    return entry.origin === "reply-box" && own !== undefined && returnDraftToReplyBox(entry.draftId, own.selection());
  };
  const changeState = (entry: ComposeWindow, next: FloatingWindowState) => {
    if (entry.state() === "maximized" && next === "normal" && shrink(entry)) return;
    entry.setState(next);
  };

  const hostFor = (entry: ComposeWindow, title: Setter<string>, slots: MailComposerHost["window"]): MailComposerHost => ({
    fresh: entry.fresh,
    fullscreen: () => entry.state() === "maximized",
    toggleFullscreen: () => changeState(entry, entry.state() === "maximized" ? "normal" : "maximized"),
    initialSelection: entry.selection,
    replyPosition: props.replyPosition,
    register: (next) => controls.set(entry.key, next),
    messageSource: () => null,
    summary: (value) => title(value.subject),
    window: slots,
    // The v2 mailbox draws its windows as the mockup's "Neue Nachricht": rows for sender, recipients and subject.
    frame: {
      render: (parts) => <MailComposeFrameV2 parts={parts} text={v2Text()} />,
      send: (send) => <MailComposeSendV2 send={send} />,
    },
    delivered,
    leave: (outcome) => {
      const quiet = recalled.has(entry.key);
      remove(entry, { returnFocus: !quiet });
      if (outcome === "moved") return;
      props.onDraftsChanged();
      if (outcome !== "closed" || quiet) return;
      const notice = toast.success(t().draftInDrafts, {
        title: t().draftSavedTitle,
        iconClass: "ti ti-file-text",
        action: {
          label: t().open,
          onClick: () => {
            notice.dismiss();
            open(entry.draftId, { fresh: false });
          },
        },
      });
    },
    // Another draft takes this window's place, such as a saved copy of unsaved input or the rest of a shared draft.
    openDraft: (draftId, written) => {
      const state = written ? "minimized" : entry.state();
      const next = create(draftId, { restored: { draftId, state, rect: entry.rect(), origin: entry.origin } });
      controls.delete(entry.key);
      setWindows((list) => list.map((candidate) => (candidate === entry ? next : candidate)));
    },
  });

  /**
   * Close: the composer saves and releases the draft; a window that never loaded has nothing to keep. On a phone's
   * sheet, a draft the reply box handed over goes back into that box instead.
   */
  const close = (entry: ComposeWindow) => {
    // A phone's sheet has no "Verkleinern": its close is the way back, so a reply written large returns to its box.
    if (sheet() && shrink(entry)) return;
    const own = controls.get(entry.key);
    if (own) void own.collapse();
    else remove(entry, { returnFocus: true });
  };

  const recall = async (draftId: string): Promise<boolean> => {
    const entry = windows().find((candidate) => candidate.draftId === draftId);
    const own = entry && controls.get(entry.key);
    if (!entry || !own) return false;
    recalled.add(entry.key);
    await own.collapse();
    const gone = !windows().includes(entry);
    if (!gone) recalled.delete(entry.key);
    return gone;
  };

  watchWriting();
  onMount(() => {
    const media = window.matchMedia(SHEET_QUERY);
    const updateSheet = () => setSheet(media.matches);
    updateSheet();
    media.addEventListener("change", updateSheet);
    onCleanup(() => media.removeEventListener("change", updateSheet));
    // F5: the windows this tab had open in this mailbox come back in the same state and place.
    const stored = readComposeWindows(window.sessionStorage, props.mailboxId);
    setWindows(stored.map((entry) => create(entry.draftId, { restored: entry, returnFocus: null })));
    ready = true;
    onCleanup(
      registerDraftWindowHost({
        mailboxId: props.mailboxId,
        open,
        isOpen: (draftId) => windows().some((entry) => entry.draftId === draftId),
        recall,
      }),
    );
  });

  createEffect(() => {
    const list = windows().map((entry) => {
      const rect = entry.rect();
      const stored: StoredComposeWindow = { draftId: entry.draftId, state: entry.state() };
      if (rect) stored.rect = rect;
      if (entry.origin) stored.origin = entry.origin;
      return stored;
    });
    if (ready) writeComposeWindows(window.sessionStorage, props.mailboxId, list);
  });
  createEffect(() => props.onDockedChange?.(windows().some((entry) => entry.state() === "minimized")));
  onCleanup(() => props.onDockedChange?.(false));

  return (
    <For each={windows()}>
      {(entry) => {
        const [title, setTitle] = createSignal("");
        // One place each in the window's head, kept across minimize, where the composer shows its status and Send.
        const slot = () => Object.assign(document.createElement("span"), { className: "mail-compose-window-slot" });
        const statusSlot = slot();
        const actionsSlot = slot();
        const slots: MailComposerHost["window"] = { status: () => statusSlot, actions: () => actionsSlot, sheet };
        const host = hostFor(entry, setTitle, slots);
        return (
          <FloatingWindow
            // The subject once there is one, otherwise "Neue Nachricht" as in the mockup; never empty.
            title={title().trim() || t().newMessage}
            icon="ti ti-mail-plus"
            fillOnMaximize
            class="mail-compose-window"
            placement="dock"
            area={props.area}
            state={entry.state()}
            onStateChange={(next) => changeState(entry, next)}
            rect={entry.rect()}
            onRectChange={entry.setRect}
            initialWidth={WINDOW_SIZE.width}
            initialHeight={WINDOW_SIZE.height}
            minWidth={WINDOW_SIZE.minWidth}
            minHeight={WINDOW_SIZE.minHeight}
            status={statusSlot}
            actions={sheet() ? actionsSlot : undefined}
            onClose={() => close(entry)}
          >
            <div class="mail-compose-window-body" data-mail-compose-window={entry.draftId}>
              <MailInlineDraft
                mailboxId={props.mailboxId}
                draftId={entry.draftId}
                initialDraft={entry.initialDraft}
                loaded={entry.loaded}
                currentUserId={props.currentUserId}
                currentUserEmail={props.currentUserEmail}
                identities={props.identities}
                dateConfig={props.dateConfig}
                canAdmin={props.canAdmin}
                canCreateMessage={props.canCreateMessage}
                mailboxRecipientSuggestions={props.mailboxRecipientSuggestions}
                calendarIntegrationAvailable={props.calendarIntegrationAvailable}
                liveDictation={props.liveDictation}
                returnHref={props.returnHref}
                host={host}
                // A remembered window whose draft is gone (sent, deleted, no access) closes without a word.
                onUnavailable={entry.restored ? () => remove(entry, { returnFocus: false }) : undefined}
              />
            </div>
          </FloatingWindow>
        );
      }}
    </For>
  );
}
