import { refreshCurrentPath, swapPage } from "@k2b/ssr/nav";
import { dates } from "@k2b/stdlib";
import { type Action, Empty, Illustration, Notice, useLocale } from "@k2b/ui/v2";
import type { ComponentProps } from "solid-js";
import { createSignal, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import { apiClient } from "../../api/client";
import type { MailContactDirectory } from "../../contact-directory";
import { mailPageMessages } from "../pages-messages";
import { readApiError } from "./api-response";
import type MailComposer from "./MailComposer";
import type { MailComposerHost } from "./MailComposer";
import { MailDraftPanelComposer } from "./MailDraftPanelComposer";
import { mailComposeWindowMessages } from "./mail-compose-window-messages";
import { MailContactDirectoryProvider } from "./mail-contact-directory-context";
import { MailComposeFrameV2, MailComposeSendV2 } from "./v2/MailComposeFrameV2";
import { mailV2Messages } from "./v2/mail-v2-messages";

/**
 * The draft's send as the server set it: `undoUntil` ends the Undo window, `scheduledAt` is the planned time of a
 * scheduled send, and `waiting` says the send can still be called back.
 */
export type MailDraftPanelDelivery = {
  submissionId: string | null;
  scheduledAt: string | null;
  undoUntil: string | null;
  waiting: boolean;
};

export type MailDraftPanelProps = Omit<ComponentProps<typeof MailComposer>, "host" | "initialSeed" | "popout"> & {
  contactDirectory: MailContactDirectory;
  editable: boolean;
  /** The draft's send when the page loaded, so a reload shows the same state as the panel did before it. */
  delivery: MailDraftPanelDelivery | null;
  /** The server's clock at render time: the first render counts from it and the panel keeps the server's time after. */
  now: number;
};

/** setTimeout holds at most this many milliseconds; a planned send further out wakes the panel more than once. */
const LONGEST_TIMER = 2_147_483_647;

/**
 * Mail owns the complete editor and its normal review/send/undo path; its host owns no draft actions. The frame and
 * its states are UI v2; the composer inside is Mail's shared composer, as in the v2 mailbox's compose windows.
 *
 * After a send the panel's own state is the one confirmation, in place of Mail's delivery toast: the frame is a narrow
 * place where a toast would lie over the state and repeat its words. While the send can be undone the state counts
 * down to the server's deadline and offers Undo (Change for a planned send); once the deadline passes, it says the
 * message is on its way. The time left always comes from the deadline and the server's clock, never from counted
 * timer calls or the browser's own time, so neither a late timer nor a wrong clock keeps Undo past it.
 */
export default function MailDraftPanel(props: MailDraftPanelProps) {
  const locale = useLocale();
  const t = () => mailPageMessages.resolve([locale()]).t;
  const windowText = () => mailComposeWindowMessages.resolve([locale()]).t;
  const v2Text = () => mailV2Messages.resolve([locale()]).t;
  const [outcome, setOutcome] = createSignal<"closed" | "discarded" | "sent" | "moved" | null>(null);
  const [delivery, setDelivery] = createSignal(props.delivery);
  // Deadlines are the server's times, and the browser's clock may be off by any amount: time here is the server's
  // clock at render plus how far the browser's clock has moved since the panel started.
  const offset = props.now - Date.now();
  const serverNow = () => Date.now() + offset;
  const [now, setNow] = createSignal(props.now);
  const [fullscreen, setFullscreen] = createSignal(false);
  const [reopenError, setReopenError] = createSignal<string | null>(null);
  const [reopening, setReopening] = createSignal(false);
  /** When the send stops being callable back here: the planned time, else the end of the Undo window. */
  const deadline = () => {
    const current = delivery();
    if (!current?.waiting || !current.submissionId) return null;
    const value = Date.parse(current.scheduledAt ?? current.undoUntil ?? "");
    return Number.isFinite(value) ? value : null;
  };
  const callable = () => {
    const end = deadline();
    return end !== null && now() < end;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  /**
   * Reads the clock and wakes again when the shown state changes: each whole second of a countdown, or the planned time.
   * While Undo's request runs, the server's answer decides, so the state holds until it comes.
   */
  const tick = () => {
    clearTimeout(timer);
    if (reopening()) return;
    const current = serverNow();
    setNow(current);
    const end = deadline();
    if (end === null || current >= end) return;
    const left = end - current;
    timer = setTimeout(tick, Math.min(delivery()?.scheduledAt ? left : left % 1000 || 1000, LONGEST_TIMER));
  };
  onMount(() => {
    tick();
    // A hidden tab's timers run late; the clock is read again as soon as the panel shows.
    document.addEventListener("visibilitychange", tick);
    onCleanup(() => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
    });
  });
  const openDraft = (id: string) => {
    const href = `/app/mail/${encodeURIComponent(props.mailboxId)}/compose/${encodeURIComponent(id)}/panel`;
    // Undo restores this same draft: refresh its server state without adding a duplicate history entry or
    // starting a cross-document navigation animation. A recovery copy has a different identity and navigates.
    if (new URL(href, location.origin).href === location.href) void refreshCurrentPath();
    else void swapPage(href);
  };
  /** Calls the send back into this draft. A failure keeps its band, with Retry waiting, until the next answer. */
  const reopen = async () => {
    const id = delivery()?.submissionId;
    if (!id || reopening()) return;
    tick();
    if (!callable()) {
      setReopenError(null);
      return;
    }
    setReopening(true);
    try {
      const response = await apiClient.mailboxes[":mailboxId"]["scheduled-sends"][":scheduledSendId"].cancel.$post({
        param: { mailboxId: props.mailboxId, scheduledSendId: id },
        json: { disposition: "draft" },
      });
      if (!response.ok) throw new Error(await readApiError(response, windowText().reopenFailed));
      openDraft((await response.json()).draftId);
    } catch (error) {
      setReopenError(error instanceof Error ? error.message : windowText().reopenFailed);
      setReopening(false);
      tick();
    }
  };
  const host: MailComposerHost = {
    leave: setOutcome,
    openDraft,
    fresh: false,
    fullscreen,
    toggleFullscreen: () => setFullscreen((value) => !value),
    register: () => {},
    messageSource: () => null,
    // The draft in the compose mockup's frame ("Neue Nachricht"), as a new message's window draws it.
    frame: {
      render: (parts) => <MailComposeFrameV2 parts={parts} text={v2Text()} />,
      send: (send) => <MailComposeSendV2 send={send} />,
    },
    delivered: (current) => {
      setDelivery({ submissionId: current.submissionId, scheduledAt: current.scheduledAt, undoUntil: current.undoUntil, waiting: true });
      tick();
    },
  };
  /** What happens to the message now, or that this draft is not edited here: a title and, for a send, what comes next. */
  const place = (): { title: string; next?: string } => {
    const current = delivery();
    if (!current) return { title: windowText().draftNotEditableTitle };
    if (current.scheduledAt && callable()) {
      return {
        title: windowText().messageScheduledTitle,
        next: windowText().scheduledFor({ value: dates.formatDateTime(current.scheduledAt, props.dateConfig) }),
      };
    }
    const end = deadline();
    if (end === null || !callable()) return { title: windowText().messageSentTitle, next: windowText().sent };
    return {
      title: windowText().messageSendingTitle,
      next: windowText().sendingIn({ seconds: Math.ceil((end - now()) / 1000) }),
    };
  };
  /** Undo while the send waits, Change for a planned send: both bring the draft back here, until the deadline. */
  const takeBack = (): Action | undefined => {
    if (!callable() || reopenError()) return undefined;
    return { label: delivery()?.scheduledAt ? windowText().change : windowText().undo, busy: reopening(), onClick: () => void reopen() };
  };
  /** The sentence under the title; the way to the current draft is part of it while nothing can be taken back. */
  const sentence = () => [place().next, takeBack() ? undefined : windowText().openCurrentDraftSentence].filter(Boolean).join(" ");
  return (
    <MailContactDirectoryProvider value={props.contactDirectory}>
      <Show when={callable() && reopenError()}>
        {(error) => (
          <Notice
            tone="bad"
            title={windowText().reopenFailedTitle}
            actions={[{ label: windowText().retry, busy: reopening(), onClick: () => void reopen() }]}
          >
            {error()}
          </Notice>
        )}
      </Show>
      <Switch fallback={<MailDraftPanelComposer {...props} host={host} />}>
        <Match when={!props.editable || outcome()}>
          <Empty
            fill
            illustration={<Illustration name={delivery()?.scheduledAt ? "calendar" : delivery() ? "inbox" : "preview"} />}
            title={place().title}
            text={sentence()}
            inlineAction={takeBack() ? undefined : { label: windowText().openCurrentDraftInline, href: props.returnHref }}
            action={takeBack()}
            secondary={takeBack() ? { label: t().openCurrentDraft, href: props.returnHref } : undefined}
          />
        </Match>
      </Switch>
    </MailContactDirectoryProvider>
  );
}
